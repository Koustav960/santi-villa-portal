# Provides Flask REST endpoints for generating, listing, exporting, and summarizing bills.
# Also exposes WhatsApp text parsing, carry-forward overdue flags, and PG expense tracking.
import csv
from datetime import date, datetime, timedelta, timezone
import io
import math
import re
from flask import Blueprint, Response, g, jsonify, request

try:
    from config import Config
    from models import bill_model, boarder_model, expense_model, payment_model, room_model
    from security import require_admin, require_student_or_admin
    from services import bill_calculator, whatsapp_helper
except ImportError:
    from backend.config import Config
    from backend.models import bill_model, boarder_model, expense_model, payment_model, room_model
    from backend.security import require_admin, require_student_or_admin
    from backend.services import bill_calculator, whatsapp_helper

bills_bp = Blueprint("bills", __name__, url_prefix="/api/bills")

_MONTH_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_IST = timezone(timedelta(hours=5, minutes=30))


def _today_ist() -> date:
    """Return current calendar date in India Standard Time (UTC+05:30)."""
    return datetime.now(_IST).date()


def _previous_completed_month(ref_date: date | None = None) -> str:
    """Return YYYY-MM for the month strictly before ref_date's running month."""
    today = ref_date or _today_ist()
    year = today.year
    month = today.month - 1
    if month == 0:
        month = 12
        year -= 1
    return f"{year:04d}-{month:02d}"


def _validate_month(month: str | None) -> bool:
    """Return True if month matches YYYY-MM."""
    return bool(month and _MONTH_PATTERN.fullmatch(str(month).strip()))


def _is_bill_overdue(billing_month: str, status: str) -> bool:
    """Return True if a PENDING bill is past BILL_DUE_DAY of the following collection month."""
    if str(status).upper() == "PAID" or not _validate_month(billing_month):
        return False
    year, month = map(int, billing_month.split("-"))
    next_year = year + 1 if month == 12 else year
    next_month = 1 if month == 12 else month + 1
    due_day = max(1, min(28, int(Config.BILL_DUE_DAY)))
    due_date = date(next_year, next_month, due_day)
    return _today_ist() > due_date


def _serialize_bill(bill: dict, portal_url: str | None = None, latest_payment: dict | None = None) -> dict:
    """Convert a monthly_bills DB row to JSON-safe types with overdue, UPI UTR, and WhatsApp fields."""
    paid_at = bill.get("paid_at")
    utr_at = bill.get("utr_submitted_at")
    can_undo, undo_seconds_left = bill_model.get_undo_status(bill.get("status"), paid_at)
    room_no = str(bill.get("room_no", ""))
    default_floor = "1st Floor" if room_no.isdigit() and int(room_no) >= 12 else "Ground Floor"
    utr_number = str(bill.get("utr_number") or bill.get("transaction_ref") or "")
    payment_app = str(bill.get("payment_app") or "")
    paid_to_upi_id = str(bill.get("paid_to_upi_id") or "")

    latest_pay_payload = None
    whatsapp_proof_url = ""
    if latest_payment:
        lp_created = latest_payment.get("created_at")
        lp_verified = latest_payment.get("verified_at")
        latest_pay_payload = {
            "id": int(latest_payment["id"]),
            "method": latest_payment.get("method"),
            "status": latest_payment.get("status"),
            "utr_number": latest_payment.get("utr_number") or "",
            "payment_app": latest_payment.get("payment_app") or "",
            "paid_to_upi_id": latest_payment.get("paid_to_upi_id") or "",
            "student_note": latest_payment.get("student_note") or "",
            "admin_note": latest_payment.get("admin_note") or "",
            "verified_by": latest_payment.get("verified_by") or "",
            "has_proof": bool(latest_payment.get("has_proof")),
            "verified_at": lp_verified.isoformat() if hasattr(lp_verified, "isoformat") else lp_verified,
            "created_at": lp_created.isoformat() if hasattr(lp_created, "isoformat") else lp_created,
        }
        if str(bill.get("status", "")).upper() == "PENDING_VERIFICATION" and latest_pay_payload["utr_number"]:
            whatsapp_proof_url = whatsapp_helper.generate_upi_proof_whatsapp_url(
                boarder_name=bill.get("boarder_name") or "Boarder",
                room_no=room_no,
                billing_month=bill["billing_month"],
                amount=float(bill["total_amount"]),
                payment_app=latest_pay_payload["payment_app"] or payment_app or "UPI",
                utr_number=latest_pay_payload["utr_number"],
                paid_to_upi_id=latest_pay_payload["paid_to_upi_id"] or paid_to_upi_id,
            )

    serialized = {
        "id": int(bill["id"]),
        "boarder_id": int(bill["boarder_id"]),
        "boarder_name": bill.get("boarder_name"),
        "boarder_phone": bill.get("boarder_phone"),
        "food_opt_in": bool(bill.get("food_opt_in", float(bill.get("food_charge", 0)) > 0)),
        "room_no": room_no,
        "floor": str(bill.get("floor") or default_floor),
        "billing_month": bill["billing_month"],
        "rent": float(bill["rent"]),
        "electricity_share": float(bill["electricity_share"]),
        "water_share": float(bill["water_share"]),
        "food_charge": float(bill["food_charge"]),
        "previous_due": float(bill.get("previous_due") or 0),
        "total_amount": float(bill["total_amount"]),
        "status": bill["status"],
        "is_overdue": _is_bill_overdue(bill["billing_month"], bill["status"]),
        "can_undo": can_undo,
        "undo_seconds_left": undo_seconds_left,
        "payment_mode": bill["payment_mode"],
        "utr_number": utr_number,
        "payment_app": payment_app,
        "paid_to_upi_id": paid_to_upi_id,
        "transaction_ref": utr_number,
        "utr_submitted_at": utr_at.isoformat() if hasattr(utr_at, "isoformat") else utr_at,
        "paid_at": paid_at.isoformat() if hasattr(paid_at, "isoformat") else paid_at,
        "latest_payment": latest_pay_payload,
        "whatsapp_proof_url": whatsapp_proof_url,
    }
    if portal_url is not None and serialized.get("boarder_phone"):
        serialized["whatsapp_link"] = whatsapp_helper.generate_student_whatsapp_link(
            boarder_name=serialized["boarder_name"] or "Boarder",
            phone=serialized["boarder_phone"],
            billing_month=serialized["billing_month"],
            bill_dict=serialized,
            portal_url=portal_url,
        )
    return serialized


@bills_bp.post("/generate")
@require_admin
def generate_monthly_bills():
    """Generate and persist monthly bills for submitted rooms using bill_calculator."""
    payload = request.get_json(silent=True) or {}
    billing_month = str(payload.get("billing_month") or payload.get("month") or "").strip()
    food_rate_raw = payload.get("monthly_food_rate", payload.get("food_rate"))
    rooms_input = payload.get("rooms")

    if not _validate_month(billing_month):
        return jsonify({"error": "billing_month must be in YYYY-MM format."}), 400
    max_billable_month = _previous_completed_month()
    if billing_month > max_billable_month:
        return (
            jsonify(
                {
                    "error": (
                        f"Bills can only be added for completed previous months (up to {max_billable_month}). "
                        "Running or future month bills cannot be generated yet."
                    )
                }
            ),
            400,
        )
    if food_rate_raw is None:
        return jsonify({"error": "monthly_food_rate is required."}), 400

    try:
        monthly_food_rate = float(food_rate_raw)
        if monthly_food_rate < 0:
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({"error": "monthly_food_rate must be a non-negative number."}), 400

    if isinstance(rooms_input, dict):
        room_entries = [{"room_id": key, **(val or {})} for key, val in rooms_input.items()]
    elif isinstance(rooms_input, list):
        room_entries = rooms_input
    else:
        return jsonify({"error": "rooms must be a non-empty list or mapping of room utility inputs."}), 400

    if not room_entries:
        return jsonify({"error": "At least one room entry is required to generate bills."}), 400

    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    generated_bills: list[dict] = []
    for entry in room_entries:
        room_id = entry.get("room_id")
        if room_id is None and entry.get("room_no") is not None:
            room_obj = room_model.get_room_by_no(str(entry["room_no"]))
            room_id = room_obj["id"] if room_obj else None

        try:
            room_id_int = int(room_id)
            room_electricity = float(entry.get("room_electricity", entry.get("electricity", 0)))
            room_water = float(entry.get("room_water", entry.get("water", 0)))
            if room_electricity < 0 or room_water < 0:
                raise ValueError("Utility charges cannot be negative.")
        except (TypeError, ValueError):
            return jsonify({"error": f"Invalid room utility entry: {entry}"}), 400

        custom_overrides = entry.get("custom_overrides")
        try:
            saved = bill_calculator.calculate_and_save_room_bills(
                room_id=room_id_int,
                billing_month=billing_month,
                room_electricity=room_electricity,
                room_water=room_water,
                monthly_food_rate=monthly_food_rate,
                custom_overrides=custom_overrides,
                actor_role="ADMIN",
                actor_id=actor_id,
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404

        generated_bills.extend(saved)

    portal_url = str(payload.get("portal_url") or Config.PORTAL_URL)
    locked_paid_count = sum(1 for bill in generated_bills if bill.pop("_locked_paid", False))
    updated_count = len(generated_bills) - locked_paid_count
    msg = (
        f"Saved {updated_count} bill(s) for {billing_month} "
        f"(kept {locked_paid_count} paid bill(s) locked)."
        if locked_paid_count > 0
        else f"Generated {len(generated_bills)} monthly bill(s) for {billing_month}."
    )
    return (
        jsonify(
            {
                "message": msg,
                "billing_month": billing_month,
                "generated_count": len(generated_bills),
                "updated_count": updated_count,
                "locked_paid_count": locked_paid_count,
                "bills": [_serialize_bill(bill, portal_url=portal_url) for bill in generated_bills],
            }
        ),
        201,
    )


@bills_bp.post("/parse-whatsapp")
@require_admin
def parse_whatsapp_utilities():
    """Parse pasted WhatsApp Electric and Water lists into room totals and custom splits."""
    payload = request.get_json(silent=True) or {}
    electric_text = str(payload.get("electric_text") or "")
    water_text = str(payload.get("water_text") or "")

    if not electric_text.strip() and not water_text.strip():
        return jsonify({"error": "Paste an Electric or Water WhatsApp message first."}), 400

    rooms = room_model.get_all_rooms()
    active_boarders = boarder_model.get_all_boarders(include_inactive=False)

    electric_parsed = whatsapp_helper.parse_whatsapp_utility_text(electric_text, rooms, active_boarders)
    water_parsed = whatsapp_helper.parse_whatsapp_utility_text(water_text, rooms, active_boarders)

    return (
        jsonify(
            {
                "electricity": electric_parsed,
                "water": water_parsed,
            }
        ),
        200,
    )


def _parse_pagination_args(default_limit: int = 20) -> tuple[int, int]:
    """Parse and clamp ?page and ?limit query parameters."""
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = max(1, min(100, int(request.args.get("limit", default_limit))))
    except (TypeError, ValueError):
        limit = default_limit
    return page, limit


@bills_bp.get("")
@require_admin
def get_monthly_bills():
    """Return KPI summary metrics and server-side paginated ledger rows with search & filters."""
    month = str(request.args.get("month") or "").strip()
    if not _validate_month(month):
        return jsonify({"error": "Query parameter 'month' is required in YYYY-MM format."}), 400

    page, limit = _parse_pagination_args(default_limit=20)
    status_filter = str(request.args.get("status") or "ALL").strip()
    floor_filter = str(request.args.get("floor") or "ALL").strip()
    room_filter = str(request.args.get("room") or "ALL").strip()
    food_filter = str(request.args.get("food") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()

    portal_url = str(request.args.get("portal_url") or Config.PORTAL_URL)
    rows, total, summary_row = bill_model.query_bills_by_month_paginated(
        billing_month=month,
        page=page,
        limit=limit,
        status=status_filter,
        floor=floor_filter,
        room_no=room_filter,
        food=food_filter,
        search=search_filter,
    )
    expenses = expense_model.get_expenses_by_month(month)
    payment_map = payment_model.get_latest_payments_map_for_bills([int(b["id"]) for b in rows])
    serialized = [
        _serialize_bill(bill, portal_url=portal_url, latest_payment=payment_map.get(int(bill["id"])))
        for bill in rows
    ]

    total_due = round(float(summary_row.get("total_due") or 0), 2)
    collected = round(float(summary_row.get("collected") or 0), 2)
    collected_cash = round(float(summary_row.get("collected_cash") or 0), 2)
    collected_upi = round(float(summary_row.get("collected_upi") or 0), 2)
    pending = round(float(summary_row.get("pending") or 0), 2)
    food_opt_in_count = int(summary_row.get("food_opt_in_count") or 0)
    unpaid_count = int(summary_row.get("unpaid_count") or 0)
    pending_verification_count = int(summary_row.get("pending_verification_count") or 0)
    month_is_overdue = _is_bill_overdue(month, "PENDING")
    overdue_count = unpaid_count if month_is_overdue else 0
    total_bills = int(summary_row.get("total_bills") or 0)
    total_expenses = round(sum(float(e["amount"]) for e in expenses), 2)
    net_profit = round(collected - total_expenses, 2)
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    return (
        jsonify(
            {
                "billing_month": month,
                "summary": {
                    "total_due": total_due,
                    "collected": collected,
                    "collected_cash": collected_cash,
                    "collected_upi": collected_upi,
                    "pending": pending,
                    "pending_verification_count": pending_verification_count,
                    "food_opt_in_count": food_opt_in_count,
                    "overdue_count": overdue_count,
                    "total_expenses": total_expenses,
                    "net_profit": net_profit,
                    "total_bills": total_bills,
                },
                "items": serialized,
                "bills": serialized,
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )


def _format_excel_utr_cell(utr_value: str | None) -> str:
    """Format validated 12-digit numeric UTR safely for Excel without scientific notation or formula injection."""
    cleaned = str(utr_value or "").strip()
    if re.fullmatch(r"\d{12}", cleaned):
        return f'="{cleaned}"'
    return cleaned.lstrip("=+-@\t\r")


@bills_bp.get("/export")
@require_admin
def export_monthly_csv():
    """Export full filtered monthly ledger (unpaginated) as Excel-safe UTF-8 BOM CSV."""
    month = str(request.args.get("month") or "").strip()
    if not _validate_month(month):
        return jsonify({"error": "Query parameter 'month' is required in YYYY-MM format."}), 400

    status_filter = str(request.args.get("status") or "ALL").strip()
    floor_filter = str(request.args.get("floor") or "ALL").strip()
    room_filter = str(request.args.get("room") or "ALL").strip()
    food_filter = str(request.args.get("food") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()

    bills = bill_model.get_bills_by_month(
        month,
        status=status_filter,
        floor=floor_filter,
        room_no=room_filter,
        food=food_filter,
        search=search_filter,
    )
    payment_map = payment_model.get_latest_payments_map_for_bills([int(b["id"]) for b in bills])

    output = io.StringIO()
    output.write("\ufeff")
    writer = csv.writer(output)
    writer.writerow(
        [
            "Room",
            "Floor",
            "Boarder",
            "Phone",
            "Food Opt-In",
            "Rent",
            "Electricity",
            "Water",
            "Food Charge",
            "Previous Due",
            "Total Amount",
            "Status",
            "payment_mode",
            "utr_number",
            "payment_app",
            "paid_to_upi_id",
            "verified_at",
            "Paid At",
        ]
    )
    for b in bills:
        paid_at = b.get("paid_at")
        lp = payment_map.get(int(b["id"])) or {}
        utr_val = b.get("utr_number") or lp.get("utr_number") or ""
        app_val = b.get("payment_app") or lp.get("payment_app") or ""
        upi_id_val = b.get("paid_to_upi_id") or lp.get("paid_to_upi_id") or ""
        verified_at = lp.get("verified_at")
        writer.writerow(
            [
                b.get("room_no", ""),
                b.get("floor", ""),
                b.get("boarder_name", ""),
                b.get("boarder_phone", ""),
                "Yes" if b.get("food_opt_in") else "No",
                float(b.get("rent") or 0),
                float(b.get("electricity_share") or 0),
                float(b.get("water_share") or 0),
                float(b.get("food_charge") or 0),
                float(b.get("previous_due") or 0),
                float(b.get("total_amount") or 0),
                b.get("status", "PENDING"),
                b.get("payment_mode", "CASH"),
                _format_excel_utr_cell(utr_val),
                app_val,
                upi_id_val,
                verified_at.isoformat() if hasattr(verified_at, "isoformat") else (verified_at or ""),
                paid_at.isoformat() if hasattr(paid_at, "isoformat") else (paid_at or ""),
            ]
        )

    csv_bytes = output.getvalue().encode("utf-8")
    return Response(
        csv_bytes,
        status=200,
        mimetype="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="santi-villa-bills-{month}.csv"',
            "Cache-Control": "no-store",
        },
    )


@bills_bp.get("/group-summary")
@require_admin
def get_group_summary():
    """Return spacious SANTI VILLA WhatsApp group summary text and wa.me share URL."""
    month = str(request.args.get("month") or "").strip()
    floor_filter = str(request.args.get("floor") or "ALL").strip()
    compact = request.args.get("compact", "false").lower() == "true"
    if not _validate_month(month):
        return jsonify({"error": "Query parameter 'month' is required in YYYY-MM format."}), 400

    bills = bill_model.get_bills_by_month(month)
    all_rooms = room_model.get_all_rooms()
    summary_text = whatsapp_helper.generate_group_summary_text(
        month,
        bills,
        floor_filter=floor_filter,
        all_rooms=all_rooms,
        compact=compact,
    )
    whatsapp_share_url = whatsapp_helper.generate_group_whatsapp_url(summary_text)
    return (
        jsonify(
            {
                "billing_month": month,
                "floor": floor_filter,
                "compact": compact,
                "summary_text": summary_text,
                "whatsapp_share_url": whatsapp_share_url,
            }
        ),
        200,
    )


@bills_bp.get("/expenses")
@require_admin
def list_expenses():
    """List monthly PG operating expenses and total sum."""
    month = str(request.args.get("month") or "").strip()
    if not _validate_month(month):
        return jsonify({"error": "Query parameter 'month' is required in YYYY-MM format."}), 400

    rows = expense_model.get_expenses_by_month(month)
    serialized = [
        {
            "id": int(r["id"]),
            "expense_month": r["expense_month"],
            "category": r["category"],
            "description": r["description"],
            "amount": float(r["amount"]),
            "created_at": r["created_at"].isoformat() if hasattr(r["created_at"], "isoformat") else r["created_at"],
        }
        for r in rows
    ]
    total_expenses = round(sum(item["amount"] for item in serialized), 2)
    return jsonify({"expense_month": month, "total_expenses": total_expenses, "expenses": serialized}), 200


@bills_bp.post("/expenses")
@require_admin
def add_expense():
    """Create a monthly PG expense record."""
    payload = request.get_json(silent=True) or {}
    month = str(payload.get("expense_month") or "").strip()
    category = str(payload.get("category") or "Other").strip()[:60]
    description = str(payload.get("description") or "").strip()[:200]
    amount_raw = payload.get("amount")

    if not _validate_month(month):
        return jsonify({"error": "expense_month must be in YYYY-MM format."}), 400
    if not description:
        return jsonify({"error": "Expense description is required."}), 400
    try:
        amount = float(amount_raw)
        if amount <= 0:
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({"error": "Expense amount must be a positive number."}), 400

    created = expense_model.create_expense(month, category, description, amount)
    return (
        jsonify(
            {
                "message": "Expense added.",
                "expense": {
                    "id": int(created["id"]),
                    "expense_month": created["expense_month"],
                    "category": created["category"],
                    "description": created["description"],
                    "amount": float(created["amount"]),
                },
            }
        ),
        201,
    )


@bills_bp.delete("/expenses/<int:expense_id>")
@require_admin
def remove_expense(expense_id: int):
    """Delete an expense record by ID."""
    if not expense_model.delete_expense(expense_id):
        return jsonify({"error": f"Expense with id={expense_id} not found."}), 404
    return jsonify({"message": "Expense deleted."}), 200


@bills_bp.get("/student/<int:boarder_id>")
@require_student_or_admin
def get_student_bills(boarder_id: int):
    """Return paginated completed previous-month bills and current bill for a boarder."""
    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "admin" and int(claims.get("boarder_id", -1)) != boarder_id:
        return jsonify({"error": "Access denied: you can only view your own bills."}), 403

    boarder = boarder_model.get_boarder_by_id(boarder_id)
    if boarder is None:
        return jsonify({"error": f"Boarder with id={boarder_id} not found."}), 404

    page, limit = _parse_pagination_args(default_limit=20)
    status_filter = str(request.args.get("status") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()

    max_visible_month = _previous_completed_month()
    rows, total, latest_row = bill_model.query_bills_by_boarder_paginated(
        boarder_id=boarder_id,
        max_visible_month=max_visible_month,
        page=page,
        limit=limit,
        status=status_filter,
        search=search_filter,
    )
    bill_ids = [int(r["id"]) for r in rows]
    if latest_row and int(latest_row["id"]) not in bill_ids:
        bill_ids.append(int(latest_row["id"]))
    payment_map = payment_model.get_latest_payments_map_for_bills(bill_ids)

    serialized = [_serialize_bill(bill, latest_payment=payment_map.get(int(bill["id"]))) for bill in rows]
    current_bill = (
        _serialize_bill(latest_row, latest_payment=payment_map.get(int(latest_row["id"])))
        if latest_row
        else None
    )
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    joining_date = boarder.get("join_date") or boarder.get("joining_date")
    moveout_date = boarder.get("moveout_date")

    return (
        jsonify(
            {
                "boarder": {
                    "id": int(boarder["id"]),
                    "name": boarder["name"],
                    "phone": boarder["phone"],
                    "room_id": int(boarder["room_id"]),
                    "room_no": str(boarder["room_no"]),
                    "floor": str(boarder.get("floor") or "Ground Floor"),
                    "food_opt_in": bool(boarder["food_opt_in"]),
                    "guardian_phone": boarder.get("guardian_phone") or "",
                    "joining_date": joining_date.isoformat() if hasattr(joining_date, "isoformat") else joining_date,
                    "join_date": joining_date.isoformat() if hasattr(joining_date, "isoformat") else joining_date,
                    "moveout_date": moveout_date.isoformat() if hasattr(moveout_date, "isoformat") else moveout_date,
                    "moveout_status": str(boarder.get("moveout_status") or "ACTIVE"),
                    "security_deposit": float(boarder.get("security_deposit") or 0),
                    "deposit_refunded": float(boarder.get("deposit_refunded") or 0),
                    "deposit_note": boarder.get("deposit_note") or "",
                    "is_active": bool(boarder["is_active"]),
                },
                "current_bill": current_bill,
                "items": serialized,
                "bills": serialized,
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )
