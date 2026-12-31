# Initializes the Flask application, hardened security headers, CORS, API blueprints, and frontend.
# Enforces non-debug production defaults, clean JSON error responses, and /api protection.
import os
from pathlib import Path
import threading
import time
import webbrowser
from flask import Flask, abort, g, jsonify, request, send_from_directory
from flask_cors import CORS

try:
    from config import Config
    from db import get_db_cursor, warm_up_pool_async
    from security import require_admin
    from api.auth_api import auth_bp
    from api.audit_api import audit_bp
    from api.boarders_api import boarders_bp
    from api.bills_api import bills_bp
    from api.bootstrap_api import bootstrap_bp
    from api.payments_api import payments_bp
    from api.tickets_api import tickets_bp
except ImportError:
    from backend.config import Config
    from backend.db import get_db_cursor, warm_up_pool_async
    from backend.security import require_admin
    from backend.api.auth_api import auth_bp
    from backend.api.audit_api import audit_bp
    from backend.api.boarders_api import boarders_bp
    from backend.api.bills_api import bills_bp
    from backend.api.bootstrap_api import bootstrap_bp
    from backend.api.payments_api import payments_bp
    from backend.api.tickets_api import tickets_bp

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


def create_app() -> Flask:
    """Create and configure the Flask application with hardened headers and API blueprints."""
    flask_app = Flask(__name__)
    flask_app.config.from_object(Config)
    CORS(flask_app, resources={r"/api/*": {"origins": Config.CORS_ORIGINS}})

    flask_app.register_blueprint(auth_bp)
    flask_app.register_blueprint(audit_bp)
    flask_app.register_blueprint(boarders_bp)
    flask_app.register_blueprint(bills_bp)
    flask_app.register_blueprint(bootstrap_bp)
    flask_app.register_blueprint(payments_bp)
    flask_app.register_blueprint(tickets_bp)

    @flask_app.before_request
    def start_request_timer():
        g.req_start_ts = time.perf_counter()
        g.db_time_ms = 0.0

    @flask_app.after_request
    def add_security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self' https://unpkg.com; "
            "style-src 'self' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com data:; "
            "img-src 'self' data: blob:; "
            "connect-src 'self'; "
            "manifest-src 'self'; "
            "worker-src 'self'; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "form-action 'self'; "
            "frame-ancestors 'none'"
        )
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
            total_ms = (time.perf_counter() - float(getattr(g, "req_start_ts", time.perf_counter()))) * 1000.0
            db_ms = float(getattr(g, "db_time_ms", 0.0))
            response.headers["Server-Timing"] = f"db;dur={db_ms:.1f}, total;dur={total_ms:.1f}"
        elif request.path.startswith("/assets/"):
            response.headers["Cache-Control"] = "public, max-age=86400"
        return response

    @flask_app.errorhandler(404)
    def handle_not_found(err):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Requested API endpoint not found."}), 404
        return err

    @flask_app.errorhandler(405)
    def handle_method_not_allowed(err):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Method not allowed."}), 405
        return err

    @flask_app.errorhandler(500)
    def handle_internal_error(err):
        flask_app.logger.exception("Internal server error on %s", request.path, exc_info=err)
        if request.path.startswith("/api/"):
            return jsonify({"error": "Internal server error."}), 500
        return "Internal server error", 500

    @flask_app.errorhandler(Exception)
    def handle_unexpected_exception(err):
        flask_app.logger.exception("Unhandled exception on %s", request.path, exc_info=err)
        if request.path.startswith("/api/"):
            return jsonify({"error": "Internal server error."}), 500
        return "Internal server error", 500

    @flask_app.get("/api/health")
    def health_check():
        # Intentionally DB-free so uptime monitors do not burn TiDB Request Units.
        return jsonify({"status": "ok"}), 200

    @flask_app.get("/api/health/db")
    @require_admin
    def deep_db_health_check():
        """Admin-only deep database health probe reporting live round-trip latency."""
        start = time.perf_counter()
        try:
            with get_db_cursor() as cursor:
                cursor.execute("SELECT 1 AS ok")
                row = cursor.fetchone()
            latency_ms = round((time.perf_counter() - start) * 1000.0, 2)
            return jsonify({"status": "ok", "db": bool(row), "db_latency_ms": latency_ms}), 200
        except Exception:
            return jsonify({"status": "error", "error": "Database health check failed."}), 503

    @flask_app.get("/api/config")
    def get_config():
        return (
            jsonify(
                {
                    "PG_NAME": flask_app.config["PG_NAME"],
                    "APP_VERSION": flask_app.config["APP_VERSION"],
                    "ENABLE_ONLINE_PAYMENT": flask_app.config["ENABLE_ONLINE_PAYMENT"],
                    "ENABLE_UPI_UTR": flask_app.config["ENABLE_UPI_UTR"],
                    "BILL_DUE_DAY": flask_app.config["BILL_DUE_DAY"],
                    "UPI_ID": flask_app.config["UPI_ID"],
                    "UPI_PAYEE_NAME": flask_app.config["UPI_PAYEE_NAME"],
                }
            ),
            200,
        )

    @flask_app.get("/favicon.ico")
    def serve_favicon():
        return send_from_directory(FRONTEND_DIR / "assets", "santi-villa.png", mimetype="image/png")

    @flask_app.get("/")
    def serve_index():
        return send_from_directory(FRONTEND_DIR, "index.html")

    @flask_app.get("/<path:asset_path>")
    def serve_frontend_asset(asset_path: str):
        if asset_path == "api" or asset_path.startswith("api/"):
            abort(404)
        return send_from_directory(FRONTEND_DIR, asset_path)

    warm_up_pool_async()
    return flask_app


app = create_app()

if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "5000"))
    if not Config.DEBUG or os.environ.get("WERKZEUG_RUN_MAIN") == "true":
        if host in ("127.0.0.1", "localhost"):
            threading.Timer(1.0, lambda: webbrowser.open(f"http://{host}:{port}")).start()
    app.run(host=host, port=port, debug=Config.DEBUG)
