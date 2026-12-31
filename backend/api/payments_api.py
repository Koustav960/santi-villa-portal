# Provides Cash-first + optional UPI 12-digit UTR verification and Admin settlement REST APIs.
# Uses FOR UPDATE locks, active_utr uniqueness, 15-min Undo, and atomic audit_logs entries.
import base64
import binascii
import math
import re
from flask import Blueprint, g, jsonify, request
import mysql.connector

try:
    from config import Config
    from db import get_db_transaction
    from models import audit_model, bill_model, payment_model
    from security import require_admin, require_student_or_admin
    from services import whatsapp_helper
except ImportError:
    from backend.config import Config
    from backend.db import get_db_transaction
    from backend.models import audit_model, bill_model, payment_model
    from backend.security import require_admin, require_student_or_admin
    from backend.services import whatsapp_helper

payments_bp = Blueprint("payments", __name__, url_prefix="/api/payments")

_UTR_12_RE = re.compile(r"^\d{12}$")
_PROOF_DATA_URL_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$")
_MAX_PROOF_BYTES = 250 * 1024


def _validate_proof_image(raw_value) -> tuple[str | None, str | None]:
    """Validate optional payment screenshot data URL with strict MIME, size, and magic-byte checks."""
    if raw_value is None:
        return None, None
    data_url = str(raw_value).strip()
    if not data_url:
        return None, None
    if len(data_url) > int(_MAX_PROOF_BYTES * 1.45) + 64:
        return None, "Payment screenshot is too large. Please upload a smaller image (max 250 KB compressed)."

    match = _PROOF_DATA_URL_RE.match(data_url)
    if not match:
        return None, "Invalid screenshot format. Only JPEG, PNG, or WebP images are allowed."

    declared_ext = match.group(1).lower()
    b64_payload = match.group(2)
    try:
        raw_bytes = base64.b64decode(b64_payload, validate=True)
    except (binascii.Error, ValueError):
        return None, "Payment screenshot data is corrupted. Please select the image again."

    if not raw_bytes or len(raw_bytes) > _MAX_PROOF_BYTES:
        return None, "Payment screenshot exceeds the 250 KB compressed size limit."

    # Verify true image magic bytes so disguised non-image payloads cannot be stored.
    canonical_mime = None
    if raw_bytes.startswith(b"\xff\xd8\xff") and declared_ext in ("jpeg", "jpg"):
        canonical_mime = "image/jpeg"
    elif raw_bytes.startswith(b"\x89PNG\r\n\x1a\n") and declared_ext == "png":
        canonical_mime = "image/png"
    elif raw_bytes.startswith(b"RIFF") and len(raw_bytes) >= 12 and raw_bytes[8:12] == b"WEBP" and declared_ext == "webp":
        canonical_mime = "image/webp"

    if not canonical_mime:
        return None, "Uploaded file content does not match a valid JPEG, PNG, or WebP image."

    normalized_b64 = base64.b64encode(raw_bytes).decode("ascii")
    return f"data:{canonical_mime};base64,{normalized_b64}", None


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
        "utr_number": bill.get("utr_number") or "",
        "payment_app": bill.get("payment_app") or "",
        "paid_to_upi_id": bill.get("paid_to_upi_id") or "",
        "transaction_ref": bill.get("transaction_ref") or bill.get("utr_number") or "",
        "utr_submitted_at": utr_at.isoformat() if hasattr(utr_at, "isoformat") else utr_at,
        "paid_at": paid_at.isoformat() if hasattr(paid_at, "isoformat") else paid_at,
    }


def _serialize_payment(row: dict) -> dict:
    """Convert a payments DB row joined with boarder/room/bill into JSON-safe fields."""
    created_at = row.get("created_at")
    verified_at = row.get("verified_at")
    return {
        "id": int(row["id"]),
        "bill_id": int(row["bill_id"]),
        "boarder_id": int(row["boarder_id"]),
        "boarder_name": row.get("boarder_name"),
        "boarder_phone": row.get("boarder_phone"),
        "room_no": str(row.get("room_no", "")),
        "floor": str(row.get("floor") or "Ground Floor"),
        "billing_month": row.get("billing_month"),
        "bill_status": row.get("bill_status"),
        "method": row["method"],
        "amount": float(row["amount"]),
        "utr_number": row.get("utr_number") or "",
        "payment_app": row.get("payment_app") or "",
        "paid_to_upi_id": row.get("paid_to_upi_id") or "",
        "status": row["status"],
        "student_note": row.get("student_note") or "",
        "admin_note": row.get("admin_note") or "",
        "verified_by": row.get("verified_by") or "",
        "verified_at": verified_at.isoformat() if hasattr(verified_at, "isoformat") else verified_at,
        "has_proof": bool(row.get("has_proof")),
        "created_at": created_at.isoformat() if hasattr(created_at, "isoformat") else created_at,
    }


def _payment_snapshot(bill: dict) -> dict:
    """Build a compact audit snapshot for bill payment state changes."""
    paid_at = bill.get("paid_at")
    return {
        "billing_month": bill.get("billing_month"),
        "boarder_id": int(bill["boarder_id"]),
        "total_amount": float(bill.get("total_amount") or 0),
        "status": bill.get("status"),
        "payment_mode": bill.get("payment_mode"),
        "utr_number": bill.get("utr_number") or "",
        "payment_app": bill.get("payment_app") or "",
        "paid_at": paid_at.isoformat() if hasattr(paid_at, "isoformat") else paid_at,
    }


def _validate_utr_fields(payload: dict, require_upi_fields: bool) -> tuple[str | None, str | None, str | None, str | None]:
    """Validate 12-digit numeric UTR, payment app allowlist, and paid_to_upi_id allowlist."""
    raw_utr = re.sub(r"\s+", "", str(payload.get("utr_number") or payload.get("transaction_ref") or ""))
    raw_app = str(payload.get("payment_app") or "").strip()
    raw_upi = str(payload.get("paid_to_upi_id") or "").strip()

    if not require_upi_fields and not raw_utr:
        return None, None, None, None

    if not _UTR_12_RE.fullmatch(raw_utr):
        return None, None, None, "UTR number must be exact 12 digits (0–9 only)."

    if raw_app not in payment_model.SUPPORTED_PAYMENT_APPS:
        return (
            None,
            None,
            None,
            f"payment_app must be one of {payment_model.SUPPORTED_PAYMENT_APPS}.",
        )

    if raw_upi and Config.PG_UPI_IDS and raw_upi not in Config.PG_UPI_IDS:
        return None, None, None, "Selected paid_to_upi_id is not in configured PG UPI handles."

    return raw_utr, raw_app, (raw_upi or None), None


@payments_bp.get("/config")
@require_student_or_admin
def get_payments_config():
    """Return environment-configured Cash/UPI UTR preferences without exposing secrets."""
    return (
        jsonify(
            {
                "enable_upi_utr": bool(Config.ENABLE_UPI_UTR),
                "upi_ids": list(Config.PG_UPI_IDS),
                "upi_name": Config.PG_UPI_NAME,
                "upi_account_name": Config.PG_UPI_ACCOUNT_NAME,
                "owner_whatsapp_configured": bool(re.sub(r"\D", "", Config.OWNER_WHATSAPP_NUMBER or "")),
            }
        ),
        200,
    )


@payments_bp.post("/upi-submit")
@require_student_or_admin
def submit_student_upi_utr():
    """Allow an authenticated student to submit a 12-digit UPI UTR for Admin verification."""
    if not Config.ENABLE_UPI_UTR:
        return jsonify({"error": "UPI UTR submission is currently disabled. Please pay via Cash."}), 403

    payload = request.get_json(silent=True) or {}
    bill_id_raw = payload.get("bill_id")
    try:
        bill_id = int(bill_id_raw)
    except (TypeError, ValueError):
        return jsonify({"error": "Valid bill_id is required."}), 400

    utr_number, payment_app, paid_to_upi_id, err_msg = _validate_utr_fields(payload, require_upi_fields=True)
    if err_msg:
        return jsonify({"error": err_msg}), 400

    proof_image, proof_err = _validate_proof_image(payload.get("proof_image"))
    if proof_err:
        return jsonify({"error": proof_err}), 400

    student_note = str(payload.get("student_note") or "").strip()[:255] or None
    claims = getattr(g, "auth_claims", {})

    try:
        with get_db_transaction() as cursor:
            existing_bill = bill_model.get_bill_by_id(bill_id, cursor=cursor, for_update=True)
            if existing_bill is None:
                return jsonify({"error": f"Bill with id={bill_id} not found."}), 404

            if claims.get("role") != "admin" and int(claims.get("boarder_id", -1)) != int(existing_bill["boarder_id"]):
                return jsonify({"error": "Access denied: you can only submit UTR for your own bill."}), 403

            bill_status = str(existing_bill.get("status", "")).upper()
            if bill_status not in ("PENDING", "UNPAID"):
                return (
                    jsonify(
                        {
                            "error": f"Cannot submit UTR because bill is currently {bill_status}.",
                            "bill": _serialize_bill(existing_bill),
                        }
                    ),
                    409,
                )

            db_amount = float(existing_bill["total_amount"])
            created_payment = payment_model.create_upi_utr_payment(
                bill_id=bill_id,
                boarder_id=int(existing_bill["boarder_id"]),
                amount=db_amount,
                utr_number=utr_number,
                payment_app=payment_app,
                paid_to_upi_id=paid_to_upi_id,
                student_note=student_note,
                proof_image=proof_image,
                cursor=cursor,
            )
            updated_bill = bill_model.set_bill_pending_verification(
                bill_id=bill_id,
                utr_number=utr_number,
                payment_app=payment_app,
                paid_to_upi_id=paid_to_upi_id,
                cursor=cursor,
            )
            actor_id = (
                str(claims.get("username") or "admin")
                if claims.get("role") == "admin"
                else str(existing_bill.get("boarder_id"))
            )
            actor_role = "ADMIN" if claims.get("role") == "admin" else "STUDENT"
            audit_model.log_audit_event(
                actor_role=actor_role,
                actor_id=actor_id,
                action="UPI_UTR_SUBMITTED",
                target_table="payments",
                target_id=int(created_payment["id"]),
                old_value={"bill_id": bill_id, "bill_status": bill_status},
                new_value={
                    "bill_id": bill_id,
                    "amount": db_amount,
                    "utr_number": utr_number,
                    "payment_app": payment_app,
                    "paid_to_upi_id": paid_to_upi_id or "",
                    "has_proof": bool(proof_image),
                    "status": "PENDING_VERIFICATION",
                },
                cursor=cursor,
            )
    except mysql.connector.IntegrityError as exc:
        if getattr(exc, "errno", None) == 1062:
            return jsonify({"error": "This 12-digit UTR has already been submitted or verified."}), 409
        return jsonify({"error": "Database conflict while saving UPI UTR."}), 409

    whatsapp_url = whatsapp_helper.generate_upi_proof_whatsapp_url(
        boarder_name=existing_bill.get("boarder_name") or "Boarder",
        room_no=str(existing_bill.get("room_no") or "-"),
        billing_month=str(existing_bill.get("billing_month") or ""),
        amount=float(existing_bill["total_amount"]),
        payment_app=payment_app,
        utr_number=utr_number,
        paid_to_upi_id=paid_to_upi_id or "",
    )

    return (
        jsonify(
            {
                "message": "12-digit UTR submitted for Admin verification.",
                "payment": _serialize_payment(created_payment),
                "bill": _serialize_bill(updated_bill),
                "whatsapp_url": whatsapp_url,
            }
        ),
        201,
    )


@payments_bp.get("/pending")
@require_admin
def list_pending_upi_payments():
    """Return paginated PENDING_VERIFICATION UPI UTR submissions for Admin approval."""
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = max(1, min(100, int(request.args.get("limit", 20))))
    except (TypeError, ValueError):
        limit = 20

    rows, total = payment_model.query_pending_upi_payments(page=page, limit=limit)
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    return (
        jsonify(
            {
                "items": [_serialize_payment(r) for r in rows],
                "total": total,
                "pending_count": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )


@payments_bp.get("/<int:payment_id>/proof")
@require_student_or_admin
def get_payment_proof_image(payment_id: int):
    """Lazy-fetch verified payment screenshot proof with strict Admin/Student IDOR check."""
    row = payment_model.get_payment_proof_by_id(payment_id)
    if row is None:
        return jsonify({"error": "Payment record not found."}), 404

    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "admin" and int(claims.get("boarder_id", -1)) != int(row["boarder_id"]):
        return jsonify({"error": "Access denied: you can only view your own payment proof."}), 403

    proof_data = row.get("proof_image")
    if not proof_data:
        return jsonify({"error": "No screenshot proof attached to this payment."}), 404

    created_at = row.get("created_at")
    return (
        jsonify(
            {
                "payment_id": int(row["id"]),
                "boarder_name": row.get("boarder_name") or "",
                "room_no": str(row.get("room_no") or ""),
                "billing_month": row.get("billing_month") or "",
                "amount": float(row.get("amount") or 0),
                "utr_number": row.get("utr_number") or "",
                "payment_app": row.get("payment_app") or "",
                "paid_to_upi_id": row.get("paid_to_upi_id") or "",
                "status": row.get("status") or "",
                "created_at": created_at.isoformat() if hasattr(created_at, "isoformat") else created_at,
                "proof_image": proof_data,
            }
        ),
        200,
    )


@payments_bp.post("/<int:payment_id>/approve")
@require_admin
def approve_upi_payment(payment_id: int):
    """Approve a PENDING_VERIFICATION UPI UTR submission and mark the bill PAID."""
    payload = request.get_json(silent=True) or {}
    admin_note = str(payload.get("admin_note") or "").strip()[:255] or None
    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    with get_db_transaction() as cursor:
        existing_payment = payment_model.get_payment_by_id(payment_id, cursor=cursor, for_update=True)
        if existing_payment is None:
            return jsonify({"error": f"Payment with id={payment_id} not found."}), 404

        if str(existing_payment.get("status", "")).upper() != "PENDING_VERIFICATION":
            return (
                jsonify(
                    {
                        "error": f"Payment is already {existing_payment.get('status')}.",
                        "payment": _serialize_payment(existing_payment),
                    }
                ),
                409,
            )

        bill_id = int(existing_payment["bill_id"])
        existing_bill = bill_model.get_bill_by_id(bill_id, cursor=cursor, for_update=True)
        if existing_bill is None:
            return jsonify({"error": f"Linked bill with id={bill_id} not found."}), 404

        approved_payment = payment_model.approve_payment(
            payment_id=payment_id,
            verified_by=actor_id,
            admin_note=admin_note,
            cursor=cursor,
        )
        updated_bill = bill_model.mark_bill_paid(
            bill_id=bill_id,
            payment_mode="UPI_UTR",
            utr_number=existing_payment.get("utr_number"),
            payment_app=existing_payment.get("payment_app"),
            paid_to_upi_id=existing_payment.get("paid_to_upi_id"),
            transaction_ref=existing_payment.get("utr_number"),
            cursor=cursor,
        )
        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="UPI_APPROVED",
            target_table="monthly_bills",
            target_id=bill_id,
            old_value=_payment_snapshot(existing_bill),
            new_value=_payment_snapshot(updated_bill),
            cursor=cursor,
        )

    return (
        jsonify(
            {
                "message": "UPI UTR verified and bill marked PAID.",
                "payment": _serialize_payment(approved_payment),
                "bill": _serialize_bill(updated_bill),
            }
        ),
        200,
    )


@payments_bp.post("/<int:payment_id>/reject")
@require_admin
def reject_upi_payment(payment_id: int):
    """Reject a PENDING_VERIFICATION UPI UTR with reason, freeing active_utr for resubmission."""
    payload = request.get_json(silent=True) or {}
    admin_note = str(payload.get("admin_note") or "").strip()[:255]
    if not admin_note:
        return jsonify({"error": "Rejection reason (admin_note) is required."}), 400

    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    with get_db_transaction() as cursor:
        existing_payment = payment_model.get_payment_by_id(payment_id, cursor=cursor, for_update=True)
        if existing_payment is None:
            return jsonify({"error": f"Payment with id={payment_id} not found."}), 404

        if str(existing_payment.get("status", "")).upper() != "PENDING_VERIFICATION":
            return (
                jsonify(
                    {
                        "error": f"Payment is already {existing_payment.get('status')}.",
                        "payment": _serialize_payment(existing_payment),
                    }
                ),
                409,
            )

        bill_id = int(existing_payment["bill_id"])
        existing_bill = bill_model.get_bill_by_id(bill_id, cursor=cursor, for_update=True)
        if existing_bill is None:
            return jsonify({"error": f"Linked bill with id={bill_id} not found."}), 404

        rejected_payment = payment_model.reject_payment(
            payment_id=payment_id,
            verified_by=actor_id,
            admin_note=admin_note,
            cursor=cursor,
        )
        reverted_bill = bill_model.mark_bill_pending(
            bill_id=bill_id,
            target_status="PENDING",
            clear_upi_fields=True,
            cursor=cursor,
        )
        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="UPI_REJECTED",
            target_table="payments",
            target_id=payment_id,
            old_value={
                "bill_id": bill_id,
                "utr_number": existing_payment.get("utr_number"),
                "status": "PENDING_VERIFICATION",
            },
            new_value={
                "bill_id": bill_id,
                "status": "REJECTED",
                "admin_note": admin_note,
            },
            cursor=cursor,
        )

    return (
        jsonify(
            {
                "message": "UPI UTR rejected; bill reverted to unpaid so student can resubmit.",
                "payment": _serialize_payment(rejected_payment),
                "bill": _serialize_bill(reverted_bill),
            }
        ),
        200,
    )


@payments_bp.patch("/<int:bill_id>/mark-paid")
@require_admin
def mark_bill_paid(bill_id: int):
    """Admin direct settlement: Cash default, or optional UPI_UTR with 12-digit UTR check."""
    payload = request.get_json(silent=True) or {}
    requested_mode = str(payload.get("payment_mode") or Config.DEFAULT_PAYMENT_MODE).strip().upper()
    if requested_mode == "UPI":
        requested_mode = "UPI_UTR"

    if requested_mode not in ("CASH", "UPI_UTR"):
        return jsonify({"error": f"Unsupported payment_mode '{requested_mode}'. Use CASH or UPI_UTR."}), 400

    utr_number = None
    payment_app = None
    paid_to_upi_id = None
    if requested_mode == "UPI_UTR":
        if not Config.ENABLE_UPI_UTR:
            return jsonify({"error": "UPI UTR mode is currently disabled."}), 403
        utr_number, payment_app, paid_to_upi_id, err_msg = _validate_utr_fields(payload, require_upi_fields=True)
        if err_msg:
            return jsonify({"error": err_msg}), 400

    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    try:
        with get_db_transaction() as cursor:
            existing = bill_model.get_bill_by_id(bill_id, cursor=cursor, for_update=True)
            if existing is None:
                return jsonify({"error": f"Bill with id={bill_id} not found."}), 404

            if str(existing.get("status", "")).upper() == "PAID":
                return (
                    jsonify(
                        {
                            "error": "This bill is already marked PAID.",
                            "bill": _serialize_bill(existing),
                        }
                    ),
                    409,
                )

            # Cancel any dangling PENDING_VERIFICATION row if settling manually via Cash/UPI
            pending_utr_row = payment_model.get_latest_payment_for_bill(
                bill_id, status="PENDING_VERIFICATION", cursor=cursor, for_update=True
            )
            if pending_utr_row is not None:
                payment_model.reject_payment(
                    int(pending_utr_row["id"]),
                    verified_by=actor_id,
                    admin_note=f"Superseded by Admin direct {requested_mode} settlement",
                    cursor=cursor,
                )

            payment_model.create_admin_direct_payment(
                bill_id=bill_id,
                boarder_id=int(existing["boarder_id"]),
                method=requested_mode,
                amount=float(existing["total_amount"]),
                utr_number=utr_number,
                payment_app=payment_app,
                paid_to_upi_id=paid_to_upi_id,
                verified_by=actor_id,
                admin_note="[ADMIN_DIRECT]",
                cursor=cursor,
            )
            updated = bill_model.mark_bill_paid(
                bill_id=bill_id,
                payment_mode=requested_mode,
                utr_number=utr_number,
                payment_app=payment_app,
                paid_to_upi_id=paid_to_upi_id,
                transaction_ref=utr_number,
                cursor=cursor,
            )
            audit_action = "CASH_PAID" if requested_mode == "CASH" else "UPI_APPROVED"
            audit_model.log_audit_event(
                actor_role="ADMIN",
                actor_id=actor_id,
                action=audit_action,
                target_table="monthly_bills",
                target_id=bill_id,
                old_value=_payment_snapshot(existing),
                new_value=_payment_snapshot(updated),
                cursor=cursor,
            )
    except mysql.connector.IntegrityError as exc:
        if getattr(exc, "errno", None) == 1062:
            return jsonify({"error": "This 12-digit UTR has already been submitted or verified."}), 409
        return jsonify({"error": "Database conflict while marking bill paid."}), 409

    return (
        jsonify(
            {
                "message": f"Bill marked as PAID via {requested_mode}.",
                "bill": _serialize_bill(updated),
            }
        ),
        200,
    )


@payments_bp.patch("/<int:bill_id>/mark-pending")
@require_admin
def revert_bill_to_pending(bill_id: int):
    """Revert PAID bill within 15 minutes: student-submitted UPI returns to PENDING_VERIFICATION."""
    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    with get_db_transaction() as cursor:
        existing = bill_model.get_bill_by_id(bill_id, cursor=cursor, for_update=True)
        if existing is None:
            return jsonify({"error": f"Bill with id={bill_id} not found."}), 404

        if str(existing.get("status", "")).upper() != "PAID":
            return jsonify({"error": "Only PAID bills can be reverted."}), 400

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

        latest_success = payment_model.get_latest_payment_for_bill(
            bill_id, status="SUCCESS", cursor=cursor, for_update=True
        )
        is_student_upi = bool(
            latest_success
            and latest_success.get("method") == "UPI_UTR"
            and not str(latest_success.get("admin_note") or "").startswith("[ADMIN_DIRECT]")
        )

        if is_student_upi:
            payment_model.revert_payment_on_undo(
                int(latest_success["id"]),
                new_status="PENDING_VERIFICATION",
                clear_active_utr=False,
                cursor=cursor,
            )
            updated = bill_model.mark_bill_pending(
                bill_id,
                target_status="PENDING_VERIFICATION",
                clear_upi_fields=False,
                cursor=cursor,
            )
            msg = "UPI approval undone; bill returned to Pending Verification."
        else:
            if latest_success is not None:
                payment_model.revert_payment_on_undo(
                    int(latest_success["id"]),
                    new_status="UNDONE",
                    clear_active_utr=True,
                    cursor=cursor,
                )
            updated = bill_model.mark_bill_pending(
                bill_id,
                target_status="PENDING",
                clear_upi_fields=True,
                cursor=cursor,
            )
            msg = "Payment undone; bill reverted to unpaid."

        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="PAYMENT_UNDONE",
            target_table="monthly_bills",
            target_id=bill_id,
            old_value=_payment_snapshot(existing),
            new_value=_payment_snapshot(updated),
            cursor=cursor,
        )

    return jsonify({"message": msg, "bill": _serialize_bill(updated)}), 200
