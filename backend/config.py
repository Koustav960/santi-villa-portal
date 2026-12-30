# Loads .env variables and defines core application configuration and feature flags.
# Reads all sensitive credentials, UPI handles, and WhatsApp contacts strictly from env vars.
import os
from pathlib import Path
import secrets
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")


class Config:
    """Central configuration object for the Flask backend."""

    DB_HOST = os.getenv("DB_HOST", "127.0.0.1")
    DB_PORT = int(os.getenv("DB_PORT", "3306"))
    DB_USER = os.getenv("DB_USER", "root")
    DB_PASSWORD = os.getenv("DB_PASSWORD", "")
    DB_NAME = os.getenv("DB_NAME", "santi_villa_pg")
    DB_SSL_CA = os.getenv("DB_SSL_CA", "").strip()
    DB_SSL_VERIFY = os.getenv("DB_SSL_VERIFY", "false").lower() == "true"

    SECRET_KEY = os.getenv("SECRET_KEY") or secrets.token_hex(32)
    ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "sagar")
    ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")

    _render_url = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
    PORTAL_URL = os.getenv(
        "PORTAL_URL",
        f"{_render_url}/student.html" if _render_url else "http://127.0.0.1:5000/student.html",
    )
    DEBUG = os.getenv("FLASK_DEBUG", "false").lower() == "true"

    BILL_DUE_DAY = int(os.getenv("BILL_DUE_DAY", "7"))
    PAYMENT_UNDO_WINDOW_MINUTES = int(os.getenv("PAYMENT_UNDO_WINDOW_MINUTES", "15"))

    # Cash-first + optional UPI 12-digit UTR configuration (zero hardcoded real numbers/IDs)
    ENABLE_UPI_UTR = os.getenv("ENABLE_UPI_UTR", "true").lower() == "true"
    OWNER_WHATSAPP_NUMBER = os.getenv("OWNER_WHATSAPP_NUMBER", "").strip()
    _pg_upi_raw = os.getenv("PG_UPI_IDS", os.getenv("UPI_ID", "")).strip()
    PG_UPI_IDS = [handle.strip() for handle in _pg_upi_raw.split(",") if handle.strip()]
    PG_UPI_NAME = os.getenv("PG_UPI_NAME", "Santi Villa PG").strip()
    PG_UPI_ACCOUNT_NAME = os.getenv("PG_UPI_ACCOUNT_NAME", "").strip()

    UPI_ID = PG_UPI_IDS[0] if PG_UPI_IDS else ""
    UPI_PAYEE_NAME = PG_UPI_NAME

    _cors_raw = os.getenv(
        "CORS_ORIGINS",
        "http://127.0.0.1:5000,http://localhost:5000,http://127.0.0.1:5500,http://localhost:5500",
    )
    CORS_ORIGINS = [origin.strip() for origin in _cors_raw.split(",") if origin.strip()]
    if _render_url and _render_url not in CORS_ORIGINS:
        CORS_ORIGINS.append(_render_url)

    PG_NAME = "Santi Villa"
    APP_VERSION = "v2.0"
    ENABLE_ONLINE_PAYMENT = False
    DEFAULT_PAYMENT_MODE = "CASH"
