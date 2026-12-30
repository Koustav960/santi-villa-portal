# Provides hardened authentication endpoints with rate limiting, hashed PINs, and signed tokens.
# Issues timed Bearer tokens for Admin and Student sessions without exposing PINs.
import hmac
import re
from flask import Blueprint, g, jsonify, request

try:
    from config import Config
    from models import boarder_model
    from security import (
        check_rate_limit,
        clear_failed_attempts,
        get_client_ip,
        hash_pin,
        issue_auth_token,
        record_failed_attempt,
        require_student_or_admin,
        verify_pin,
    )
except ImportError:
    from backend.config import Config
    from backend.models import boarder_model
    from backend.security import (
        check_rate_limit,
        clear_failed_attempts,
        get_client_ip,
        hash_pin,
        issue_auth_token,
        record_failed_attempt,
        require_student_or_admin,
        verify_pin,
    )

auth_bp = Blueprint("auth", __name__, url_prefix="/api/auth")


def _normalize_phone(phone: str) -> str:
    """Strip non-digits and extract a 10-digit Indian phone number if valid."""
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    return digits


def _sanitize_boarder(boarder: dict) -> dict:
    """Return a JSON-safe boarder payload without exposing the secret pin_code."""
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


@auth_bp.post("/admin-login")
def admin_login():
    """Authenticate PG admin with rate limiting and return a signed Bearer token."""
    if not Config.ADMIN_PASSWORD:
        return jsonify({"error": "Server admin password is not configured."}), 503

    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "")

    if not username or not password:
        return jsonify({"error": "Both username and password are required."}), 400

    rate_key = f"admin:{get_client_ip()}"
    retry_after = check_rate_limit(rate_key, max_attempts=5, window_seconds=300)
    if retry_after > 0:
        return (
            jsonify({"error": f"Too many login attempts. Try again in {retry_after}s."}),
            429,
            {"Retry-After": str(retry_after)},
        )

    valid_user = hmac.compare_digest(username, str(Config.ADMIN_USERNAME))
    valid_pass = hmac.compare_digest(password, str(Config.ADMIN_PASSWORD))
    if not (valid_user and valid_pass):
        record_failed_attempt(rate_key, window_seconds=300)
        return jsonify({"error": "Invalid admin username or password."}), 401

    clear_failed_attempts(rate_key)
    token = issue_auth_token({"role": "admin", "username": username})
    return (
        jsonify(
            {
                "message": "Admin login successful.",
                "role": "admin",
                "username": username,
                "pg_name": Config.PG_NAME,
                "token": token,
            }
        ),
        200,
    )


@auth_bp.post("/student-login")
def student_login():
    """Authenticate a student boarder with rate limiting, PIN hash check, and signed token."""
    payload = request.get_json(silent=True) or {}
    phone = _normalize_phone(payload.get("phone", ""))
    pin_code = str(payload.get("pin_code") or "").strip()

    if not re.fullmatch(r"\d{10}", phone):
        return jsonify({"error": "A valid 10-digit phone number is required."}), 400
    if not re.fullmatch(r"\d{4}", pin_code):
        return jsonify({"error": "A valid 4-digit pin_code is required."}), 400

    rate_key = f"student:{get_client_ip()}:{phone}"
    retry_after = check_rate_limit(rate_key, max_attempts=5, window_seconds=300)
    if retry_after > 0:
        return (
            jsonify({"error": f"Too many failed PIN attempts. Try again in {retry_after}s."}),
            429,
            {"Retry-After": str(retry_after)},
        )

    boarder = boarder_model.get_boarder_by_phone(phone)
    is_valid_pin, needs_rehash = verify_pin(boarder["pin_code"], pin_code) if boarder else (False, False)
    if not boarder or not is_valid_pin:
        record_failed_attempt(rate_key, window_seconds=300)
        return jsonify({"error": "Invalid phone number or PIN."}), 401

    if not bool(boarder["is_active"]):
        return jsonify({"error": "Boarder account is inactive. Please contact PG admin."}), 403

    clear_failed_attempts(rate_key)
    if needs_rehash:
        boarder_model.update_boarder(int(boarder["id"]), pin_code=hash_pin(pin_code))

    token = issue_auth_token({"role": "student", "boarder_id": int(boarder["id"])})
    return (
        jsonify(
            {
                "message": "Student login successful.",
                "role": "student",
                "token": token,
                "boarder": _sanitize_boarder(boarder),
            }
        ),
        200,
    )


@auth_bp.post("/change-pin")
@require_student_or_admin
def change_student_pin():
    """Allow an authenticated student to update their 4-digit login PIN."""
    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "student":
        return jsonify({"error": "Only student accounts can change their PIN here."}), 403

    boarder_id = int(claims.get("boarder_id", -1))
    payload = request.get_json(silent=True) or {}
    current_pin = str(payload.get("current_pin") or "").strip()
    new_pin = str(payload.get("new_pin") or "").strip()

    if not re.fullmatch(r"\d{4}", current_pin) or not re.fullmatch(r"\d{4}", new_pin):
        return jsonify({"error": "Both current_pin and new_pin must be 4 digits."}), 400
    if current_pin == new_pin:
        return jsonify({"error": "New PIN must be different from current PIN."}), 400

    boarder = boarder_model.get_boarder_by_id(boarder_id)
    if not boarder or not bool(boarder["is_active"]):
        return jsonify({"error": "Active boarder account not found."}), 404

    is_valid, _ = verify_pin(boarder["pin_code"], current_pin)
    if not is_valid:
        return jsonify({"error": "Current PIN is incorrect."}), 401

    boarder_model.update_boarder(boarder_id, pin_code=hash_pin(new_pin))
    return jsonify({"message": "Your 4-digit PIN has been updated successfully."}), 200
