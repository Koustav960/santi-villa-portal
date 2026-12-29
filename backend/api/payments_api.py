# Provides Flask REST endpoints for recording cash payments and student UPI UTR submissions.
# Enforces CASH mode when ENABLE_ONLINE_PAYMENT is False with an extensible UPI verification flow.
import re
from flask import Blueprint, g, jsonify, request

try:
    from config import Config
    from models import bill_model
    from security import require_admin, require_student_or_admin
except ImportError:
    from backend.config import Config
    from backend.models import bill_model
    from backend.security import require_admin, require_student_or_admin

payments_bp = Blueprint("payments", __name__, url_prefix="/api/payments")


def _serialize_bill(bill: dict) -> dict:
    """Convert a monthly_bills DB row into JSON-safe fields."""
    paid_at = bill.get("paid_at")
    utr_at = bill.get("utr_submitted_at")
    can_undo, undo_seconds_left = bill_model.get_undo_status(bill.get("status"), paid_at)
    return {
        "id": int(bill["id"]),
        "boarder_id": int(bill["boarder_id"]),
        "boarder_name": bill.get("boarder_name"),
        "boarder_phone": bill.get("boarder_phone"),
        "food_opt_in": bool(bill.get("food_opt_in", float(bill.get("food_charge", 0)) > 0)),
        "room_no": str(bill.get("room_no", "")),
        "billing_month": bill["billing_month"],
        "rent": float(bill["rent"]),
        "electricity_share": float(bill["electricity_share"]),
        "water_share": float(bill["water_share"]),
        "food_charge": float(bill["food_charge"]),
        "previous_due": float(bill.get("previous_due") or 0),
        "total_amount": float(bill["total_amount"]),
        "status": bill["status"],
        "can_undo": can_undo,
        "undo_seconds_left": undo_seconds_left,
        "payment_mode": bill["payment_mode"],
        "transaction_ref": bill.get("transaction_ref") or "",
        "utr_submitted_at": utr_at.isoformat() if hasattr(utr_at, "isoformat") else utr_at,
        "paid_at": paid_at.isoformat() if hasattr(paid_at, "isoformat") else paid_at,
    }


@payments_bp.patch("/<int:bill_id>/mark-paid")
@require_admin
def mark_bill_paid(bill_id: int):
    """Mark a monthly bill as PAID, enforcing CASH while online payment is disabled."""
    existing = bill_model.get_bill_by_id(bill_id)
    if existing is None:
        return jsonify({"error": f"Bill with id={bill_id} not found."}), 404

    payload = request.get_json(silent=True) or {}
    requested_mode = str(payload.get("payment_mode") or Config.DEFAULT_PAYMENT_MODE).strip().upper()
    tx_ref = str(payload.get("transaction_ref") or "").strip() or None

    if not Config.ENABLE_ONLINE_PAYMENT:
        resolved_mode = Config.DEFAULT_PAYMENT_MODE
    elif requested_mode == "UPI":
        resolved_mode = "UPI"
    elif requested_mode == "CASH":
        resolved_mode = "CASH"
    else:
        return jsonify({"error": f"Unsupported payment_mode '{requested_mode}'."}), 400

    updated = bill_model.mark_bill_paid(bill_id, payment_mode=resolved_mode, transaction_ref=tx_ref)
    return (
        jsonify(
            {
                "message": f"Bill marked as PAID via {resolved_mode}.",
                "online_payment_enabled": bool(Config.ENABLE_ONLINE_PAYMENT),
                "bill": _serialize_bill(updated),
            }
        ),
        200,
    )


@payments_bp.patch("/<int:bill_id>/mark-pending")
@require_admin
def revert_bill_to_pending(bill_id: int):
    """Revert a mistakenly marked PAID bill back to PENDING only within 15 minutes."""
    existing = bill_model.get_bill_by_id(bill_id)
    if existing is None:
        return jsonify({"error": f"Bill with id={bill_id} not found."}), 404

    if str(existing.get("status", "")).upper() != "PAID":
        return jsonify({"error": "Only PAID bills can be reverted to PENDING."}), 400

    can_undo, _ = bill_model.get_undo_status(existing.get("status"), existing.get("paid_at"))
    if not can_undo:
        mins = int(Config.PAYMENT_UNDO_WINDOW_MINUTES)
        return (
            jsonify(
                {
                    "error": f"Undo window expired. Payments can only be reverted within {mins} minutes."
                }
            ),
            400,
        )

    updated = bill_model.mark_bill_pending(bill_id)
    return (
        jsonify(
            {
                "message": "Bill reverted back to PENDING.",
                "bill": _serialize_bill(updated),
            }
        ),
        200,
    )


@payments_bp.post("/<int:bill_id>/submit-utr")
@require_student_or_admin
def submit_utr_reference(bill_id: int):
    """Allow authenticated student to submit a 12-digit UPI UTR when online payment is enabled."""
    if not Config.ENABLE_ONLINE_PAYMENT:
        return jsonify({"error": "Online UPI payment is currently disabled. Please pay via cash."}), 403

    existing = bill_model.get_bill_by_id(bill_id)
    if existing is None:
        return jsonify({"error": f"Bill with id={bill_id} not found."}), 404

    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "admin" and int(claims.get("boarder_id", -1)) != int(existing["boarder_id"]):
        return jsonify({"error": "Access denied for this bill."}), 403

    if str(existing["status"]).upper() == "PAID":
        return jsonify({"error": "This bill is already marked PAID."}), 400

    payload = request.get_json(silent=True) or {}
    utr = re.sub(r"\s+", "", str(payload.get("transaction_ref") or "")).upper()
    if not re.fullmatch(r"[A-Z0-9]{10,24}", utr):
        return jsonify({"error": "Enter a valid 10–24 character UPI UTR / reference number."}), 400

    updated = bill_model.submit_bill_utr(bill_id, transaction_ref=utr)
    return jsonify({"message": "UTR submitted for admin verification.", "bill": _serialize_bill(updated)}), 200
