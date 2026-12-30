# Calculates monthly PG bills per room by splitting utilities and applying food opt-in rules.
# Contains pure billing math using model lookups, with no Flask routes or direct SQL queries.
from decimal import Decimal, ROUND_HALF_UP

try:
    from config import Config
    from db import get_db_transaction
    from models import audit_model, bill_model, boarder_model, room_model
except ImportError:
    from backend.config import Config
    from backend.db import get_db_transaction
    from backend.models import audit_model, bill_model, boarder_model, room_model


def _to_decimal(value) -> Decimal:
    """Convert numeric input safely into Decimal."""
    return Decimal(str(value if value is not None else 0))


def _round_nearest_rupee(amount: Decimal) -> float:
    """Round a Decimal currency value to the nearest whole rupee."""
    return float(amount.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _round_currency(amount: Decimal) -> float:
    """Round a Decimal currency value to two decimal places."""
    return float(amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _normalize_overrides(custom_overrides: dict | None) -> dict[int, dict]:
    """Normalize override keys to integer boarder IDs."""
    if not custom_overrides:
        return {}
    return {int(boarder_id): values or {} for boarder_id, values in custom_overrides.items()}


def _split_utility_shares(
    boarders: list[dict],
    total_utility: Decimal,
    share_key: str,
    overrides: dict[int, dict],
) -> dict[int, float]:
    """Split a room utility equally among non-overridden boarders, respecting manual overrides."""
    shares: dict[int, float] = {}
    overridden_sum = Decimal("0")
    remaining_boarder_ids: list[int] = []

    for boarder in boarders:
        boarder_id = int(boarder["id"])
        boarder_override = overrides.get(boarder_id, {})
        if share_key in boarder_override and boarder_override[share_key] is not None:
            manual_share = _to_decimal(boarder_override[share_key])
            shares[boarder_id] = _round_nearest_rupee(manual_share)
            overridden_sum += manual_share
        else:
            remaining_boarder_ids.append(boarder_id)

    if remaining_boarder_ids:
        remaining_total = max(Decimal("0"), total_utility - overridden_sum)
        equal_share = _round_nearest_rupee(remaining_total / Decimal(len(remaining_boarder_ids)))
        for boarder_id in remaining_boarder_ids:
            shares[boarder_id] = equal_share

    return shares


def calculate_room_bills(
    room_id: int,
    billing_month: str,
    room_electricity: float,
    room_water: float,
    monthly_food_rate: float,
    custom_overrides: dict | None = None,
) -> list[dict]:
    """Calculate itemized monthly bills for all active boarders in a room."""
    room = room_model.get_room_by_id(room_id)
    if room is None:
        raise ValueError(f"Room with id={room_id} not found.")

    active_boarders = boarder_model.get_active_boarders_by_room(room_id)
    if not active_boarders:
        return []

    overrides = _normalize_overrides(custom_overrides)
    base_rent = _to_decimal(room["base_rent"])
    food_rate = _to_decimal(monthly_food_rate)

    electricity_shares = _split_utility_shares(
        active_boarders,
        _to_decimal(room_electricity),
        "electricity_share",
        overrides,
    )
    water_shares = _split_utility_shares(
        active_boarders,
        _to_decimal(room_water),
        "water_share",
        overrides,
    )

    calculated_bills: list[dict] = []
    for boarder in active_boarders:
        boarder_id = int(boarder["id"])
        boarder_override = overrides.get(boarder_id, {})

        rent_val = (
            _to_decimal(boarder_override["rent"])
            if "rent" in boarder_override and boarder_override["rent"] is not None
            else base_rent
        )
        electricity_val = _to_decimal(electricity_shares[boarder_id])
        water_val = _to_decimal(water_shares[boarder_id])

        if "food_charge" in boarder_override and boarder_override["food_charge"] is not None:
            food_val = _to_decimal(boarder_override["food_charge"])
        else:
            food_val = food_rate if bool(boarder.get("food_opt_in")) else Decimal("0")

        if "previous_due" in boarder_override and boarder_override["previous_due"] is not None:
            prev_due_val = _to_decimal(boarder_override["previous_due"])
        else:
            prev_due_val = _to_decimal(bill_model.get_unpaid_previous_due(boarder_id, billing_month))

        total_val = rent_val + electricity_val + water_val + food_val + prev_due_val

        calculated_bills.append(
            {
                "boarder_id": boarder_id,
                "boarder_name": boarder["name"],
                "phone": boarder["phone"],
                "room_id": int(room["id"]),
                "room_no": str(room["room_no"]),
                "floor": str(room.get("floor") or "Ground Floor"),
                "billing_month": billing_month,
                "food_opt_in": bool(boarder.get("food_opt_in")),
                "rent": _round_currency(rent_val),
                "electricity_share": _round_currency(electricity_val),
                "water_share": _round_currency(water_val),
                "food_charge": _round_currency(food_val),
                "previous_due": _round_currency(prev_due_val),
                "total_amount": _round_currency(total_val),
                "status": "PENDING",
                "payment_mode": Config.DEFAULT_PAYMENT_MODE,
            }
        )

    return calculated_bills


def _bill_audit_snapshot(bill: dict | None) -> dict | None:
    """Build a compact audit snapshot dict for monthly_bills records."""
    if not bill:
        return None
    return {
        "billing_month": bill.get("billing_month"),
        "rent": float(bill.get("rent") or 0),
        "electricity_share": float(bill.get("electricity_share") or 0),
        "water_share": float(bill.get("water_share") or 0),
        "food_charge": float(bill.get("food_charge") or 0),
        "previous_due": float(bill.get("previous_due") or 0),
        "total_amount": float(bill.get("total_amount") or 0),
        "status": str(bill.get("status") or "PENDING"),
    }


def calculate_and_save_room_bills(
    room_id: int,
    billing_month: str,
    room_electricity: float,
    room_water: float,
    monthly_food_rate: float,
    custom_overrides: dict | None = None,
    actor_role: str = "ADMIN",
    actor_id: str = "admin",
) -> list[dict]:
    """Calculate room bills and persist them atomically with FOR UPDATE locking and audit logs."""
    calculated = calculate_room_bills(
        room_id=room_id,
        billing_month=billing_month,
        room_electricity=room_electricity,
        room_water=room_water,
        monthly_food_rate=monthly_food_rate,
        custom_overrides=custom_overrides,
    )
    if not calculated:
        return []

    saved_bills: list[dict] = []
    with get_db_transaction() as cursor:
        for item in calculated:
            existing = bill_model.get_bill_by_boarder_and_month(
                item["boarder_id"],
                item["billing_month"],
                cursor=cursor,
                for_update=True,
            )
            if existing is not None and str(existing.get("status", "")).upper() == "PAID":
                # Never overwrite an already settled PAID bill on room re-calculation.
                existing["_locked_paid"] = True
                saved_bills.append(existing)
                continue

            saved = bill_model.upsert_monthly_bill(
                boarder_id=item["boarder_id"],
                billing_month=item["billing_month"],
                rent=item["rent"],
                electricity_share=item["electricity_share"],
                water_share=item["water_share"],
                food_charge=item["food_charge"],
                previous_due=item["previous_due"],
                total_amount=item["total_amount"],
                status=item["status"],
                payment_mode=item["payment_mode"],
                cursor=cursor,
            )
            audit_model.log_audit_event(
                actor_role=actor_role,
                actor_id=actor_id,
                action="BILL_GENERATED",
                target_table="monthly_bills",
                target_id=int(saved["id"]),
                old_value=_bill_audit_snapshot(existing),
                new_value=_bill_audit_snapshot(saved),
                cursor=cursor,
            )
            saved_bills.append(saved)
    return saved_bills
