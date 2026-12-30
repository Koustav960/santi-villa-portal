#!/usr/bin/env bash
# Gunicorn launcher tuned for free-tier 1 GB RAM VPS instances.
# Uses 1 worker + 4 gthread threads so RAM stays minimal and in-memory rate limiting is shared cleanly.

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

export FLASK_DEBUG=false
export PYTHONUNBUFFERED=1

exec gunicorn wsgi:application \
  --bind 127.0.0.1:8000 \
  --workers 1 \
  --threads 4 \
  --worker-class gthread \
  --timeout 60 \
  --graceful-timeout 30 \
  --keep-alive 5 \
  --max-requests 1000 \
  --max-requests-jitter 100 \
  --access-logfile - \
  --error-logfile -
