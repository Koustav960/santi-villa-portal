# Provides IDOR-safe maintenance ticket REST endpoints for Students and Admin.
# Students manage only their own tickets; Admin manages all rooms with FOR UPDATE audit trail.
import math
from flask import Blueprint, g, jsonify, request

try:
    from db import get_db_transaction
    from models import audit_model, boarder_model, ticket_model
    from security import require_admin, require_student_or_admin
except ImportError:
    from backend.db import get_db_transaction
    from backend.models import audit_model, boarder_model, ticket_model
    from backend.security import require_admin, require_student_or_admin

tickets_bp = Blueprint("tickets", __name__, url_prefix="/api/tickets")


def _serialize_ticket(row: dict) -> dict:
    """Convert a tickets DB row into JSON-safe fields."""
    created_at = row.get("created_at")
    updated_at = row.get("updated_at")
    return {
        "id": int(row["id"]),
        "boarder_id": int(row["boarder_id"]),
        "boarder_name": row.get("boarder_name"),
        "boarder_phone": row.get("boarder_phone"),
        "room_id": int(row["room_id"]),
        "room_no": str(row.get("room_no", "")),
        "floor": str(row.get("floor") or "Ground Floor"),
        "category": row["category"],
        "title": row["title"],
        "description": row["description"],
        "status": row["status"],
        "admin_note": row.get("admin_note") or "",
        "created_at": created_at.isoformat() if hasattr(created_at, "isoformat") else created_at,
        "updated_at": updated_at.isoformat() if hasattr(updated_at, "isoformat") else updated_at,
    }


def _parse_page_limit(default_limit: int = 20) -> tuple[int, int]:
    """Parse and clamp ?page and ?limit query params."""
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = max(1, min(100, int(request.args.get("limit", default_limit))))
    except (TypeError, ValueError):
        limit = default_limit
    return page, limit


@tickets_bp.post("")
@require_student_or_admin
def submit_ticket():
    """Allow an authenticated student to submit a maintenance ticket for their own room."""
    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "student":
        return jsonify({"error": "Only logged-in student boarders can submit maintenance tickets."}), 403

    boarder_id = int(claims.get("boarder_id", -1))
    boarder = boarder_model.get_boarder_by_id(boarder_id)
    if not boarder or not bool(boarder["is_active"]):
        return jsonify({"error": "Active boarder account required."}), 404

    payload = request.get_json(silent=True) or {}
    category = str(payload.get("category") or "Other").strip()
    title = str(payload.get("title") or "").strip()
    description = str(payload.get("description") or "").strip()

    if category not in ticket_model.SUPPORTED_TICKET_CATEGORIES:
        return jsonify({"error": f"Category must be one of {ticket_model.SUPPORTED_TICKET_CATEGORIES}."}), 400
    if not title or len(title) > 120:
        return jsonify({"error": "Ticket title is required (max 120 characters)."}), 400
    if not description or len(description) > 1500:
        return jsonify({"error": "Ticket description is required (max 1500 characters)."}), 400

    created = ticket_model.create_ticket(
        boarder_id=int(boarder["id"]),
        room_id=int(boarder["room_id"]),
        category=category,
        title=title,
        description=description,
    )
    return jsonify({"message": "Maintenance ticket submitted.", "ticket": _serialize_ticket(created)}), 201


@tickets_bp.get("/my")
@require_student_or_admin
def list_my_tickets():
    """Return paginated tickets belonging strictly to the authenticated student."""
    claims = getattr(g, "auth_claims", {})
    if claims.get("role") != "student":
        return jsonify({"error": "Student account required."}), 403

    boarder_id = int(claims.get("boarder_id", -1))
    page, limit = _parse_page_limit(20)
    status_filter = str(request.args.get("status") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()

    rows, total = ticket_model.query_tickets_paginated(
        boarder_id=boarder_id,
        status=status_filter,
        search=search_filter,
        page=page,
        limit=limit,
    )
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    return (
        jsonify(
            {
                "items": [_serialize_ticket(r) for r in rows],
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )


@tickets_bp.get("")
@require_admin
def list_all_tickets():
    """Return paginated maintenance tickets for Admin with floor, status, and search filters."""
    page, limit = _parse_page_limit(20)
    status_filter = str(request.args.get("status") or "ALL").strip()
    floor_filter = str(request.args.get("floor") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()

    rows, total = ticket_model.query_tickets_paginated(
        boarder_id=None,
        status=status_filter,
        floor=floor_filter,
        search=search_filter,
        page=page,
        limit=limit,
    )
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    return (
        jsonify(
            {
                "items": [_serialize_ticket(r) for r in rows],
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )


@tickets_bp.patch("/<int:ticket_id>")
@require_admin
def update_ticket(ticket_id: int):
    """Update ticket status and admin_note under FOR UPDATE lock with audit logging."""
    payload = request.get_json(silent=True) or {}
    new_status = str(payload.get("status") or "").strip().upper()
    admin_note = str(payload.get("admin_note") or "").strip()[:255] or None

    if new_status not in ticket_model.SUPPORTED_TICKET_STATUSES:
        return jsonify({"error": f"status must be one of {ticket_model.SUPPORTED_TICKET_STATUSES}."}), 400

    claims = getattr(g, "auth_claims", {})
    actor_id = str(claims.get("username") or "admin")

    with get_db_transaction() as cursor:
        existing = ticket_model.get_ticket_by_id(ticket_id, cursor=cursor, for_update=True)
        if existing is None:
            return jsonify({"error": f"Ticket with id={ticket_id} not found."}), 404
        if str(existing.get("status") or "").upper() == "RESOLVED":
            return jsonify({"error": "Resolved ticket is already closed and locked."}), 409

        old_snapshot = {
            "status": existing.get("status"),
            "admin_note": existing.get("admin_note") or "",
        }
        updated = ticket_model.update_ticket_status(
            ticket_id=ticket_id,
            status=new_status,
            admin_note=admin_note,
            cursor=cursor,
        )
        new_snapshot = {
            "status": updated.get("status"),
            "admin_note": updated.get("admin_note") or "",
        }
        audit_model.log_audit_event(
            actor_role="ADMIN",
            actor_id=actor_id,
            action="TICKET_UPDATED",
            target_table="tickets",
            target_id=ticket_id,
            old_value=old_snapshot,
            new_value=new_snapshot,
            cursor=cursor,
        )

    return jsonify({"message": "Ticket updated.", "ticket": _serialize_ticket(updated)}), 200
