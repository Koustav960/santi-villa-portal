# Loads .env variables and defines core application configuration and feature flags.
# Reads all sensitive credentials strictly from environment variables with zero hardcoded secrets.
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
    UPI_ID = os.getenv("UPI_ID", "").strip()
    UPI_PAYEE_NAME = os.getenv("UPI_PAYEE_NAME", "Santi Villa").strip()

    _cors_raw = os.getenv(
        "CORS_ORIGINS",
        "http://127.0.0.1:5000,http://localhost:5000,http://127.0.0.1:5500,http://localhost:5500",
    )
    CORS_ORIGINS = [origin.strip() for origin in _cors_raw.split(",") if origin.strip()]
    if _render_url and _render_url not in CORS_ORIGINS:
        CORS_ORIGINS.append(_render_url)

    PG_NAME = "Santi Villa"
    ENABLE_ONLINE_PAYMENT = False
    DEFAULT_PAYMENT_MODE = "CASH"
