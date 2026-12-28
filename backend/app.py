# Initializes the Flask application, hardened security headers, CORS, API blueprints, and frontend.
# Enforces non-debug production defaults, clean JSON error responses, and /api protection.
import os
from pathlib import Path
import threading
import webbrowser
from flask import Flask, abort, jsonify, request, send_from_directory
from flask_cors import CORS

try:
    from config import Config
    from api.auth_api import auth_bp
    from api.boarders_api import boarders_bp
    from api.bills_api import bills_bp
    from api.payments_api import payments_bp
except ImportError:
    from backend.config import Config
    from backend.api.auth_api import auth_bp
    from backend.api.boarders_api import boarders_bp
    from backend.api.bills_api import bills_bp
    from backend.api.payments_api import payments_bp

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


def create_app() -> Flask:
    """Create and configure the Flask application with hardened headers and API blueprints."""
    flask_app = Flask(__name__)
    flask_app.config.from_object(Config)
    CORS(flask_app, resources={r"/api/*": {"origins": Config.CORS_ORIGINS}})

    flask_app.register_blueprint(auth_bp)
    flask_app.register_blueprint(boarders_bp)
    flask_app.register_blueprint(bills_bp)
    flask_app.register_blueprint(payments_bp)

    @flask_app.after_request
    def add_security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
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
    def handle_internal_error(_err):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Internal server error."}), 500
        return "Internal server error", 500

    @flask_app.get("/api/health")
    def health_check():
        return jsonify({"status": "ok"}), 200

    @flask_app.get("/api/config")
    def get_config():
        return (
            jsonify(
                {
                    "PG_NAME": flask_app.config["PG_NAME"],
                    "ENABLE_ONLINE_PAYMENT": flask_app.config["ENABLE_ONLINE_PAYMENT"],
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

    return flask_app


app = create_app()

if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "5000"))
    if not Config.DEBUG or os.environ.get("WERKZEUG_RUN_MAIN") == "true":
        if host in ("127.0.0.1", "localhost"):
            threading.Timer(1.0, lambda: webbrowser.open(f"http://{host}:{port}")).start()
    app.run(host=host, port=port, debug=Config.DEBUG)
