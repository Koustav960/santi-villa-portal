# WSGI entry point for production deployments (Gunicorn, PythonAnywhere, Render).
# Exposes the configured Flask application instance from backend/app.py.
from backend.app import app as application

app = application
