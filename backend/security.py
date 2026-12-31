# Provides token authentication, role/IDOR guards, PIN hashing, and login rate limiting.
# Protects backend APIs against unauthorized access, PIN exposure, and brute-force attacks.
from collections import defaultdict, deque
from functools import wraps
import hmac
import threading
import time
from flask import g, jsonify, request
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash

try:
    from config import Config
except ImportError:
    from backend.config import Config

_TOKEN_SALT = "santi-villa-pg-auth-v1"
_RATE_LOCK = threading.Lock()
_FAILED_ATTEMPTS: dict[str, deque[float]] = defaultdict(deque)
_MAX_RATE_BUCKETS = 4096
_PRUNE_THRESHOLD = 512


def _prune_stale_buckets_locked(now: float, window_seconds: int) -> None:
    """Drop expired rate-limit buckets and bound dict size to prevent memory DoS."""
    stale_keys = [
        bucket_key
        for bucket_key, bucket in _FAILED_ATTEMPTS.items()
        if not bucket or (now - bucket[-1]) > window_seconds
    ]
    for bucket_key in stale_keys:
        _FAILED_ATTEMPTS.pop(bucket_key, None)

    if len(_FAILED_ATTEMPTS) >= _MAX_RATE_BUCKETS:
        # Evict oldest-updated buckets first if still over cap under spoofed-IP load.
        ordered = sorted(
            _FAILED_ATTEMPTS.items(),
            key=lambda item: item[1][-1] if item[1] else 0.0,
        )
        overflow = len(_FAILED_ATTEMPTS) - _MAX_RATE_BUCKETS + 1
        for bucket_key, _ in ordered[:overflow]:
            _FAILED_ATTEMPTS.pop(bucket_key, None)


def _get_serializer() -> URLSafeTimedSerializer:
    """Return a URLSafeTimedSerializer keyed with Config.SECRET_KEY."""
    return URLSafeTimedSerializer(Config.SECRET_KEY, salt=_TOKEN_SALT)


def issue_auth_token(payload: dict) -> str:
    """Sign an authenticated user claims payload into a timed Bearer token."""
    return _get_serializer().dumps(payload)


def verify_auth_token(token: str, max_age: int = 43200) -> dict | None:
    """Verify and decode a signed Bearer token; return None if invalid or expired."""
    if not token:
        return None
    try:
        data = _get_serializer().loads(token, max_age=max_age)
        return data if isinstance(data, dict) else None
    except (BadSignature, SignatureExpired):
        return None


def _extract_bearer_token() -> str:
    """Read Bearer token from the Authorization HTTP header."""
    auth_header = request.headers.get("Authorization", "").strip()
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return ""


def require_admin(view_fn):
    """Decorator requiring a valid signed Admin Bearer token."""
    @wraps(view_fn)
    def wrapped(*args, **kwargs):
        claims = verify_auth_token(_extract_bearer_token())
        if not claims:
            return jsonify({"error": "Authentication required. Please log in again."}), 401
        if claims.get("role") != "admin":
            return jsonify({"error": "Admin privileges required."}), 403
        g.auth_claims = claims
        return view_fn(*args, **kwargs)

    return wrapped


def require_student_or_admin(view_fn):
    """Decorator requiring a valid signed Student or Admin Bearer token."""
    @wraps(view_fn)
    def wrapped(*args, **kwargs):
        claims = verify_auth_token(_extract_bearer_token())
        if not claims or claims.get("role") not in ("admin", "student"):
            return jsonify({"error": "Authentication required. Please log in again."}), 401
        g.auth_claims = claims
        return view_fn(*args, **kwargs)

    return wrapped


def hash_pin(pin_code: str) -> str:
    """Hash a 4-digit PIN using salted PBKDF2-SHA256."""
    return generate_password_hash(str(pin_code), method="pbkdf2:sha256", salt_length=16)


def verify_pin(stored_pin: str, provided_pin: str) -> tuple[bool, bool]:
    """Verify a PIN against a hashed or legacy plaintext value.

    Returns (is_valid, needs_rehash).
    """
    stored = str(stored_pin or "")
    provided = str(provided_pin or "")
    if stored.startswith(("pbkdf2:", "scrypt:")):
        return check_password_hash(stored, provided), False
    return hmac.compare_digest(stored, provided), True


def get_client_ip() -> str:
    """Return best-effort client IP for rate limiting."""
    forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
    return forwarded or request.remote_addr or "unknown"


def check_rate_limit(key: str, max_attempts: int = 5, window_seconds: int = 300) -> int:
    """Return retry-after seconds if key exceeded max_attempts within window_seconds, else 0."""
    now = time.monotonic()
    with _RATE_LOCK:
        if len(_FAILED_ATTEMPTS) >= _PRUNE_THRESHOLD:
            _prune_stale_buckets_locked(now, window_seconds)
        bucket = _FAILED_ATTEMPTS.get(key)
        if not bucket:
            return 0
        while bucket and (now - bucket[0]) > window_seconds:
            bucket.popleft()
        if not bucket:
            _FAILED_ATTEMPTS.pop(key, None)
            return 0
        if len(bucket) >= max_attempts:
            return max(1, int(window_seconds - (now - bucket[0])))
        return 0


def record_failed_attempt(key: str, window_seconds: int = 300) -> None:
    """Record a failed login attempt timestamp for rate limiting."""
    now = time.monotonic()
    with _RATE_LOCK:
        if len(_FAILED_ATTEMPTS) >= _PRUNE_THRESHOLD:
            _prune_stale_buckets_locked(now, window_seconds)
        bucket = _FAILED_ATTEMPTS[key]
        while bucket and (now - bucket[0]) > window_seconds:
            bucket.popleft()
        bucket.append(now)


def clear_failed_attempts(key: str) -> None:
    """Clear failed login attempts after a successful login."""
    with _RATE_LOCK:
        _FAILED_ATTEMPTS.pop(key, None)
