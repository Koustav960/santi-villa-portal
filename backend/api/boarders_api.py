# Provides Admin/Student REST endpoints for rooms, boarders, deposit updates, and move-out settlement.
# Strips pin_code from responses, enforces bed capacity, and logs sensitive changes to audit_logs.
from datetime import datetime, timedelta, timezone
import re
from flask import Blueprint, g, jsonify, request
import mysql.connector

try:
    from db import get_db_transaction
    from models import audit_model, bill_model, boarder_model, room_model
    from security import hash_pin, require_admin, require_student_or_admin
    from services import settlement_service
except ImportError:
    from backend.db import get_db_transaction
    from backend.models import audit_model, bill_model, boarder_model, room_model
    from backend.security import hash_pin, require_admin, require_student_or_admin
    from backend.services import settlement_service

boarders_bp = Blueprint("boarders", __name__, url_prefix="/api")
_IST = timezone(timedelta(hours=5, minutes=30))


def _normalize_title_name(raw_name: str) -> str:
    """Normalize boarder names cleanly to Title Case (e.g., 'RAJA' or 'chotu' -> 'Raja' / 'Chotu')."""
    cleaned = " ".join(str(raw_name or "").strip().split())
    return " ".join(word[:1].upper() + word[1:].lower() if word else "" for word in cleaned.split(" "))


def _normalize_phone(phone: str) -> str:
    """Extract digits and strip optional leading 91 country code."""
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    return digits


def _serialize_boarder(boarder: dict) -> dict:
    """Convert boarder DB row types into JSON-safe values without exposing pin_code."""
    created_at = boarder.get("created_at")
    joining_date = boarder.get("join_date") or boarder.get("joining_date")
    moveout_date = boarder.get("moveout_date")
    return {
        "id": int(boarder["id"]),
        "name": boarder["name"],
        "phone": boarder["phone"],
        "room_id": int(boarder["room_id"]),
        "room_no": str(boarder["room_no"]),
        "floor": str(boarder.get("floor") or "Ground Floor"),
        "max_beds": int(boarder.get("max_beds") or 3),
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
        "created_at": created_at.isoformat() if hasattr(created_at, "isoformat") else created_at,
    }


@boarders_bp.get("/rooms")
@require_admin
def list_rooms():
    """List all rooms along with floor, bed capacity, base rent, and active boarder count."""
    rooms = room_model.get_all_rooms()
    active_boarders = boarder_model.get_all_boarders(include_inactive=False)

    counts_by_room: dict[int, int] = {}
    for boarder in active_boarders:
        r_id = int(boarder["room_id"])
        counts_by_room[r_id] = counts_by_room.get(r_id, 0) + 1

    result = []
    for room in rooms:
        r_id = int(room["id"])
        max_beds = int(room.get("max_beds") or 3)
        occupied = counts_by_room.get(r_id, 0)
        result.append(
            {
                "id": r_id,
                "room_no": str(room["room_no"]),
                "floor": str(room.get("floor") or "Ground Floor"),
                "max_beds": max_beds,
                "base_rent": float(room["base_rent"]),
                "active_boarder_count": occupied,
                "vacant_beds": max(0, max_beds - occupied),
            }
        )
    return jsonify({"rooms": result}), 200


@boarders_bp.get("/boarders")
@require_admin
def list_boarders():
    """List active boarders (or all boarders when include_inactive=true)."""
    include_inactive = request.args.get("include_inactive", "false").lower() == "true"
    boarders = boarder_model.get_all_boarders(include_inactive=include_inactive)
    return jsonify({"boarders": [_serialize_boarder(b) for b in boarders]}), 200


@boarders_bp.post("/boarders")
@require_admin
def add_boarder():
    """Create a new active boarder assigned to an existing room with hashed PIN."""
    payload = request.get_json(silent=True) or {}

    name = _normalize_title_name(payload.get("name") or "")
    phone = _normalize_phone(payload.get("phone", ""))
    room_id = payload.get("room_id")
    pin_code = str(payload.get("pin_code") or "").strip()
    food_opt_in = payload.get("food_opt_in", True)
    guardian_phone_raw = str(payload.get("guardian_phone") or "").strip()
    guardian_phone = _normalize_phone(guardian_phone_raw) if guardian_phone_raw else None
    joining_date = str(payload.get("join_date") or payload.get("joining_date") or "").strip() or None
    deposit_raw = payload.get("security_deposit", 0)

    if not name or len(name) > 100:
        return jsonify({"error": "Boarder name is required (max 100 characters)."}), 400
    if not re.fullmatch(r"\d{10}", phone):
        return jsonify({"error": "A valid 10-digit phone number is required."}), 400
    if guardian_phone and not re.fullmatch(r"\d{10}", guardian_phone):
        return jsonify({"error": "guardian_phone must be a valid 10-digit number."}), 400
    if joining_date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", joining_date):
        return jsonify({"error": "joining_date must be in YYYY-MM-DD format."}), 400
    try:
        security_deposit = float(deposit_raw or 0)
        if security_deposit < 0:
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({"error": "security_deposit must be a non-negative number."}), 400
    if not re.fullmatch(r"\d{4}", pin_code):
        return jsonify({"error": "A valid 4-digit pin_code is required."}), 400
    if room_id is None:
        return jsonify({"error": "room_id is required."}), 400

    try:
        room_id_int = int(room_id)
    except (TypeError, ValueError):
        return jsonify({"error": "room_id must be a valid integer."}), 400

    target_room = room_model.get_room_by_id(room_id_int)
    if target_room is None:
        return jsonify({"error": f"Room with id={room_id_int} not found."}), 404

    active_in_room = boarder_model.get_active_boarders_by_room(room_id_int)
    max_beds = int(target_room.get("max_beds") or 3)
    if len(active_in_room) >= max_beds:
        return jsonify({"error": f"Room {target_room['room_no']} is full ({len(active_in_room)}/{max_beds} beds occupied)."}), 409

    if boarder_model.get_boarder_by_phone(phone) is not None:
        return jsonify({"error": f"A boarder with phone '{phone}' already exists."}), 409

    try:
        created = boarder_model.create_boarder(
            name=name,
            phone=phone,
            room_id=room_id_int,
            pin_code=hash_pin(pin_code),
            food_opt_in=bool(food_opt_in),
            is_active=True,
            guardian_phone=guardian_phone,
            joining_date=joining_date,
            join_date=joining_date,
            security_deposit=security_deposit,
        )
    except mysql.connector.IntegrityError as exc:
        return jsonify({"error": f"Database constraint error: {exc.msg}"}), 409

    return jsonify({"message": "Boarder added successfully.", "boarder": _serialize_boarder(created)}), 201


@boarders_bp.put("/boarders/<int:boarder_id>")
@require_admin
def update_boarder(boarder_id: int):
    """Update boarder room, room rent, phone, food_opt_in, name, or hashed pin_code."""
    existing = boarder_model.get_boarder_by_id(boarder_id)
    if existing is None:
        return jsonify({"error": f"Boarder with id={boarder_id} not found."}), 404

    payload = request.get_json(silent=True) or {}
    updates: dict = {}

    if "name" in payload:
        name = _normalize_title_name(payload["name"] or "")
        if not name or len(name) > 100:
            return jsonify({"error": "Boarder name must be 1–100 characters."}), 400
        updates["name"] = name

    if "phone" in payload:
        phone = _normalize_phone(payload["phone"])
        if not re.fullmatch(r"\d{10}", phone):
            return jsonify({"error": "A valid 10-digit phone number is required."}), 400
        owner = boarder_model.get_boarder_by_phone(phone)
        if owner is not None and int(owner["id"]) != boarder_id:
            return jsonify({"error": f"Phone '{phone}' is already assigned to another boarder."}), 409
        updates["phone"] = phone

    target_room_id = int(existing["room_id"])
    moving_rooms = False
    if "room_id" in payload and payload["room_id"] is not None:
        try:
            target_room_id = int(payload["room_id"])
        except (TypeError, ValueError):
            return jsonify({"error": "room_id must be a valid integer."}), 400
        target_room_obj = room_model.get_room_by_id(target_room_id)
        if target_room_obj is None:
            return jsonify({"error": f"Room with id={target_room_id} not found."}), 404
        if target_room_id != int(existing["room_id"]):
            moving_rooms = True
            updates["room_id"] = target_room_id
    else:
        target_room_obj = room_model.get_room_by_id(target_room_id)

    will_be_active = bool(payload.get("is_active", existing["is_active"]))
    if will_be_active and (moving_rooms or not bool(existing["is_active"])) and target_room_obj is not None:
        active_in_room = [b for b in boarder_model.get_active_boarders_by_room(target_room_id) if int(b["id"]) != boarder_id]
        max_beds = int(target_room_obj.get("max_beds") or 3)
        if len(active_in_room) >= max_beds:
            return jsonify({"error": f"Room {target_room_obj['room_no']} is full ({len(active_in_room)}/{max_beds} beds occupied)."}), 409

    if "food_opt_in" in payload and payload["food_opt_in"] is not None:
        updates["food_opt_in"] = bool(payload["food_opt_in"])

    if "pin_code" in payload and payload["pin_code"] is not None:
        pin_code = str(payload["pin_code"]).strip()
        if pin_code != "":
            if not re.fullmatch(r"\d{4}", pin_code):
                return jsonify({"error": "pin_code must be exactly 4 digits."}), 400
            updates["pin_code"] = hash_pin(pin_code)

    if "is_active" in payload and payload["is_active"] is not None:
        updates["is_active"] = bool(payload["is_active"])

    if "guardian_phone" in payload:
        gp_raw = str(payload["guardian_phone"] or "").strip()
        if gp_raw == "":
            updates["guardian_phone"] = ""
        else:
            gp = _normalize_phone(gp_raw)
            if not re.fullmatch(r"\d{10}", gp):
                return jsonify({"error": "guardian_phone must be a valid 10-digit number."}), 400
            updates["guardian_phone"] = gp

    if "joining_date" in payload or "join_date" in payload:
        jd = str(payload.get("join_date", payload.get("joining_date")) or "").strip()
        if jd and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", jd):
            return jsonify({"error": "join_date must be in YYYY-MM-DD format."}), 400
        updates["joining_date"] = jd
        updates["join_date"] = jd

    old_deposit = float(existing.get("security_deposit") or 0)
    new_deposit = None
    if "security_deposit" in payload and payload["security_deposit"] is not None:
        try:
            dep = float(payload["security_deposit"])
            if dep < 0:
                raise ValueError
        except (TypeError, ValueError):
            return jsonify({"error": "security_deposit must be a non-negative number."}), 400
        updates["security_deposit"] = dep
        new_deposit = dep

    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    rent_value = payload.get("rent", payload.get("base_rent"))
    old_room_rent = float(target_room_obj["base_rent"]) if target_room_obj else None
    new_room_rent = None
    if rent_value is not None:
        try:
            parsed_rent = float(rent_value)
            if parsed_rent < 0:
                raise ValueError("Rent cannot be negative.")
        except (TypeError, ValueError):
            return jsonify({"error": "rent must be a non-negative number."}), 400
        room_model.update_room(target_room_id, base_rent=parsed_rent)
        new_room_rent = parsed_rent

    try:
        updated = boarder_model.update_boarder(boarder_id, **updates)
    except mysql.connector.IntegrityError as exc:
        return jsonify({"error": f"Database constraint error: {exc.msg}"}), 409

    if new_room_rent is not None and old_room_rent is not None and round(new_room_rent, 2) != round(old_room_rent, 2):
        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="RENT_UPDATED",
            target_table="rooms",
            target_id=target_room_id,
            old_value={"room_no": target_room_obj.get("room_no"), "base_rent": old_room_rent},
            new_value={"room_no": target_room_obj.get("room_no"), "base_rent": new_room_rent},
        )

    if new_deposit is not None and round(new_deposit, 2) != round(old_deposit, 2):
        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="DEPOSIT_UPDATED",
            target_table="boarders",
            target_id=boarder_id,
            old_value={"name": existing.get("name"), "security_deposit": old_deposit},
            new_value={"name": existing.get("name"), "security_deposit": new_deposit},
        )

    return jsonify({"message": "Boarder updated successfully.", "boarder": _serialize_boarder(updated)}), 200


@boarders_bp.get("/boarders/<int:boarder_id>/settlement")
@require_student_or_admin
def get_boarder_settlement(boarder_id: int):
    """Return deposit vs unpaid dues settlement summary (IDOR-protected for students)."""
    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "admin" and int(claims.get("boarder_id", -1)) != boarder_id:
        return jsonify({"error": "Access denied: you can only view your own settlement."}), 403

    boarder = boarder_model.get_boarder_by_id(boarder_id)
    if boarder is None:
        return jsonify({"error": f"Boarder with id={boarder_id} not found."}), 404

    try:
        extra_deductions = max(0.0, float(request.args.get("extra_deductions", 0) or 0))
    except (TypeError, ValueError):
        extra_deductions = 0.0

    _, pending_bills = bill_model.get_all_unpaid_dues_for_boarder(boarder_id)
    calc = settlement_service.calculate_moveout_settlement(
        security_deposit=float(boarder.get("security_deposit") or 0),
        pending_bills=pending_bills,
        extra_deductions=extra_deductions,
    )

    return (
        jsonify(
            {
                "boarder": _serialize_boarder(boarder),
                "settlement": calc,
            }
        ),
        200,
    )


@boarders_bp.post("/boarders/<int:boarder_id>/moveout")
@require_admin
def moveout_boarder(boarder_id: int):
    """Finalize security deposit settlement, mark boarder MOVED_OUT, preserve history, and audit log."""
    payload = request.get_json(silent=True) or {}
    moveout_date = str(payload.get("moveout_date") or "").strip() or datetime.now(_IST).date().isoformat()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", moveout_date):
        return jsonify({"error": "moveout_date must be in YYYY-MM-DD format."}), 400

    try:
        extra_deductions = float(payload.get("extra_deductions") or 0)
        if extra_deductions < 0:
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({"error": "extra_deductions must be a non-negative number."}), 400

    deposit_note = str(payload.get("deposit_note") or "").strip()[:255] or None
    settle_pending_bills = bool(payload.get("settle_pending_bills", True))

    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    with get_db_transaction() as cursor:
        existing = boarder_model.get_boarder_by_id(boarder_id, cursor=cursor, for_update=True)
        if existing is None:
            return jsonify({"error": f"Boarder with id={boarder_id} not found."}), 404

        if str(existing.get("moveout_status") or "ACTIVE").upper() == "MOVED_OUT":
            return jsonify({"error": "Boarder is already marked as MOVED_OUT."}), 409

        _, pending_bills = bill_model.get_all_unpaid_dues_for_boarder(boarder_id, cursor=cursor)
        calc = settlement_service.calculate_moveout_settlement(
            security_deposit=float(existing.get("security_deposit") or 0),
            pending_bills=pending_bills,
            extra_deductions=extra_deductions,
        )

        if settle_pending_bills and pending_bills:
            for pb in pending_bills:
                bill_model.mark_bill_paid(
                    int(pb["id"]),
                    payment_mode="CASH",
                    transaction_ref=f"DEPOSIT-SETTLE-{moveout_date}",
                    cursor=cursor,
                )

        updated = boarder_model.execute_boarder_moveout(
            boarder_id=boarder_id,
            moveout_date=moveout_date,
            deposit_refunded=calc["net_refund"],
            deposit_note=deposit_note,
            cursor=cursor,
        )

        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="BOARDER_MOVEOUT",
            target_table="boarders",
            target_id=boarder_id,
            old_value={
                "room_no": existing.get("room_no"),
                "is_active": bool(existing.get("is_active")),
                "moveout_status": str(existing.get("moveout_status") or "ACTIVE"),
                "security_deposit": float(existing.get("security_deposit") or 0),
            },
            new_value={
                "room_no": existing.get("room_no"),
                "is_active": False,
                "moveout_status": "MOVED_OUT",
                "moveout_date": moveout_date,
                "unpaid_dues": calc["unpaid_dues"],
                "extra_deductions": calc["extra_deductions"],
                "deposit_refunded": calc["net_refund"],
                "net_payable": calc["net_payable"],
                "deposit_note": deposit_note or "",
            },
            cursor=cursor,
        )

    return (
        jsonify(
            {
                "message": f"{updated['name']} moved out and settlement finalized.",
                "boarder": _serialize_boarder(updated),
                "settlement": calc,
            }
        ),
        200,
    )


@boarders_bp.delete("/boarders/<int:boarder_id>")
@require_admin
def deactivate_boarder(boarder_id: int):
    """Soft-deactivate a boarder and clean up any unpaid PENDING bills."""
    existing = boarder_model.get_boarder_by_id(boarder_id)
    if existing is None:
        return jsonify({"error": f"Boarder with id={boarder_id} not found."}), 404

    deactivated = boarder_model.deactivate_boarder(boarder_id)
    bill_model.delete_pending_bills_for_boarder(boarder_id)
    return (
        jsonify(
            {
                "message": "Boarder deactivated successfully.",
                "boarder": _serialize_boarder(deactivated),
            }
        ),
        200,
    )
