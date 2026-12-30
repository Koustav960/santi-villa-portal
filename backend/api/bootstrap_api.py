# Provides single-connection bootstrap REST endpoints for Admin Dashboard and Student Portal.
# Aggregates initial dashboard state on ONE pooled DB connection to slash latency and TiDB RU usage.
import math
import re
from flask import Blueprint, g, jsonify, request
from mysql.connector import Error as MySQLError

try:
    from config import Config
    from db import get_db_cursor
    from models import bill_model, boarder_model, expense_model, payment_model, room_model, ticket_model
    from security import require_admin, require_student_or_admin
    from api.bills_api import _is_bill_overdue, _previous_completed_month, _serialize_bill, _validate_month
    from api.boarders_api import _serialize_boarder
    from api.tickets_api import _serialize_ticket
except ImportError:
    from backend.config import Config
    from backend.db import get_db_cursor
    from backend.models import bill_model, boarder_model, expense_model, payment_model, room_model, ticket_model
    from backend.security import require_admin, require_student_or_admin
    from backend.api.bills_api import _is_bill_overdue, _previous_completed_month, _serialize_bill, _validate_month
    from backend.api.boarders_api import _serialize_boarder
    from backend.api.tickets_api import _serialize_ticket

bootstrap_bp = Blueprint("bootstrap", __name__, url_prefix="/api")


def _payments_config_dict() -> dict:
    """Build non-secret UPI/Cash payment configuration payload."""
    return {
        "enable_upi_utr": bool(Config.ENABLE_UPI_UTR),
        "upi_ids": list(Config.PG_UPI_IDS),
        "upi_name": Config.PG_UPI_NAME,
        "upi_account_name": Config.PG_UPI_ACCOUNT_NAME,
        "owner_whatsapp_configured": bool(re.sub(r"\D", "", Config.OWNER_WHATSAPP_NUMBER or "")),
    }


def _app_config_dict() -> dict:
    """Build non-secret application config payload matching /api/config."""
    return {
        "PG_NAME": Config.PG_NAME,
        "APP_VERSION": Config.APP_VERSION,
        "ENABLE_ONLINE_PAYMENT": Config.ENABLE_ONLINE_PAYMENT,
        "ENABLE_UPI_UTR": Config.ENABLE_UPI_UTR,
        "BILL_DUE_DAY": Config.BILL_DUE_DAY,
        "UPI_ID": Config.UPI_ID,
        "UPI_PAYEE_NAME": Config.UPI_PAYEE_NAME,
    }


@bootstrap_bp.get("/admin/bootstrap")
@require_admin
def admin_bootstrap():
    """Return complete Admin Dashboard initial payload using ONE pooled MySQL connection."""
    month = str(request.args.get("month") or "").strip()
    if not _validate_month(month):
        month = _previous_completed_month()

    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = max(1, min(100, int(request.args.get("limit", 20))))
    except (TypeError, ValueError):
        limit = 20

    status_filter = str(request.args.get("status") or "ALL").strip()
    floor_filter = str(request.args.get("floor") or "ALL").strip()
    room_filter = str(request.args.get("room") or "ALL").strip()
    food_filter = str(request.args.get("food") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()
    portal_url = str(request.args.get("portal_url") or Config.PORTAL_URL)

    with get_db_cursor() as cursor:
        rooms_raw = room_model.get_all_rooms(cursor=cursor)
        all_boarders_raw = boarder_model.get_all_boarders(include_inactive=True, cursor=cursor)
        active_boarders_raw = [b for b in all_boarders_raw if bool(b["is_active"])]

        counts_by_room: dict[int, int] = {}
        for boarder in active_boarders_raw:
            rid = int(boarder["room_id"])
            counts_by_room[rid] = counts_by_room.get(rid, 0) + 1

        rooms_serialized = []
        for room in rooms_raw:
            rid = int(room["id"])
            max_beds = int(room.get("max_beds") or 3)
            occupied = counts_by_room.get(rid, 0)
            rooms_serialized.append(
                {
                    "id": rid,
                    "room_no": str(room["room_no"]),
                    "floor": str(room.get("floor") or "Ground Floor"),
                    "max_beds": max_beds,
                    "base_rent": float(room["base_rent"]),
                    "active_boarder_count": occupied,
                    "vacant_beds": max(0, max_beds - occupied),
                }
            )

        rows, total, summary_row = bill_model.query_bills_by_month_paginated(
            billing_month=month,
            page=page,
            limit=limit,
            status=status_filter,
            floor=floor_filter,
            room_no=room_filter,
            food=food_filter,
            search=search_filter,
            cursor=cursor,
        )
        expenses = expense_model.get_expenses_by_month(month, cursor=cursor)

        # Fetch lightweight room-utility rows for the left billing panel on the same connection
        cursor.execute(
            """
            SELECT
                mb.id,
                mb.boarder_id,
                b.food_opt_in,
                r.room_no,
                mb.electricity_share,
                mb.water_share,
                mb.food_charge,
                mb.status
            FROM monthly_bills mb
            JOIN boarders b ON mb.boarder_id = b.id
            JOIN rooms r ON b.room_id = r.id
            WHERE mb.billing_month = %s
              AND (b.is_active = TRUE OR mb.status = 'PAID')
            """,
            (month,),
        )
        month_room_bills = [
            {
                "id": int(r["id"]),
                "boarder_id": int(r["boarder_id"]),
                "food_opt_in": bool(r["food_opt_in"]),
                "room_no": str(r["room_no"]),
                "electricity_share": float(r["electricity_share"] or 0),
                "water_share": float(r["water_share"] or 0),
                "food_charge": float(r["food_charge"] or 0),
                "status": r["status"],
            }
            for r in (cursor.fetchall() or [])
        ]

        try:
            payment_map = payment_model.get_latest_payments_map_for_bills(
                [int(b["id"]) for b in rows], cursor=cursor
            )
            cursor.execute("SELECT COUNT(*) AS cnt FROM payments WHERE status = 'PENDING_VERIFICATION'")
            pending_upi_count = int((cursor.fetchone() or {}).get("cnt") or 0)
        except MySQLError:
            payment_map = {}
            pending_upi_count = 0

        try:
            cursor.execute("SELECT COUNT(*) AS cnt FROM tickets WHERE status IN ('OPEN', 'IN_PROGRESS')")
            open_tickets_count = int((cursor.fetchone() or {}).get("cnt") or 0)
        except MySQLError:
            open_tickets_count = 0

    serialized_bills = [
        _serialize_bill(b, portal_url=portal_url, latest_payment=payment_map.get(int(b["id"])))
        for b in rows
    ]
    serialized_expenses = [
        {
            "id": int(e["id"]),
            "expense_month": e["expense_month"],
            "category": e["category"],
            "description": e["description"],
            "amount": float(e["amount"]),
            "created_at": e["created_at"].isoformat() if hasattr(e["created_at"], "isoformat") else e["created_at"],
        }
        for e in expenses
    ]

    total_due = round(float(summary_row.get("total_due") or 0), 2)
    collected = round(float(summary_row.get("collected") or 0), 2)
    collected_cash = round(float(summary_row.get("collected_cash") or 0), 2)
    collected_upi = round(float(summary_row.get("collected_upi") or 0), 2)
    pending = round(float(summary_row.get("pending") or 0), 2)
    food_opt_in_count = int(summary_row.get("food_opt_in_count") or 0)
    unpaid_count = int(summary_row.get("unpaid_count") or 0)
    pending_verification_count = int(summary_row.get("pending_verification_count") or 0)
    overdue_count = unpaid_count if _is_bill_overdue(month, "PENDING") else 0
    total_bills = int(summary_row.get("total_bills") or 0)
    total_expenses = round(sum(float(e["amount"]) for e in serialized_expenses), 2)
    net_profit = round(collected - total_expenses, 2)
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1

    return (
        jsonify(
            {
                "config": _app_config_dict(),
                "payments_config": _payments_config_dict(),
                "billing_month": month,
                "rooms": rooms_serialized,
                "boarders": [_serialize_boarder(b) for b in active_boarders_raw],
                "all_boarders": [_serialize_boarder(b) for b in all_boarders_raw],
                "expenses": serialized_expenses,
                "month_room_bills": month_room_bills,
                "pending_upi_count": pending_upi_count,
                "open_tickets_count": open_tickets_count,
                "summary": {
                    "total_due": total_due,
                    "collected": collected,
                    "collected_cash": collected_cash,
                    "collected_upi": collected_upi,
                    "pending": pending,
                    "pending_verification_count": pending_verification_count,
                    "food_opt_in_count": food_opt_in_count,
                    "overdue_count": overdue_count,
                    "total_expenses": total_expenses,
                    "net_profit": net_profit,
                    "total_bills": total_bills,
                },
                "items": serialized_bills,
                "bills": serialized_bills,
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
            }
        ),
        200,
    )


@bootstrap_bp.get("/student/bootstrap")
@require_student_or_admin
def student_bootstrap():
    """Return complete Student Portal initial payload using ONE pooled MySQL connection."""
    claims = getattr(g, "auth_claims", {})
    role = claims.get("role")
    requested_id_raw = request.args.get("boarder_id")

    if role == "student":
        boarder_id = int(claims.get("boarder_id", -1))
        if requested_id_raw is not None and int(requested_id_raw) != boarder_id:
            return jsonify({"error": "Access denied: you can only view your own portal."}), 403
    else:
        try:
            boarder_id = int(requested_id_raw)
        except (TypeError, ValueError):
            return jsonify({"error": "boarder_id query parameter is required for admin view."}), 400

    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = max(1, min(100, int(request.args.get("limit", 10))))
    except (TypeError, ValueError):
        limit = 10
    try:
        ticket_page = max(1, int(request.args.get("ticket_page", 1)))
    except (TypeError, ValueError):
        ticket_page = 1

    status_filter = str(request.args.get("status") or "ALL").strip()
    search_filter = str(request.args.get("search") or "").strip()
    ticket_status = str(request.args.get("ticket_status") or "ALL").strip()
    max_visible_month = _previous_completed_month()

    with get_db_cursor() as cursor:
        boarder = boarder_model.get_boarder_by_id(boarder_id, cursor=cursor)
        if boarder is None:
            return jsonify({"error": f"Boarder with id={boarder_id} not found."}), 404

        rows, total, latest_row = bill_model.query_bills_by_boarder_paginated(
            boarder_id=boarder_id,
            max_visible_month=max_visible_month,
            page=page,
            limit=limit,
            status=status_filter,
            search=search_filter,
            cursor=cursor,
        )
        bill_ids = [int(r["id"]) for r in rows]
        if latest_row and int(latest_row["id"]) not in bill_ids:
            bill_ids.append(int(latest_row["id"]))

        try:
            payment_map = payment_model.get_latest_payments_map_for_bills(bill_ids, cursor=cursor)
        except MySQLError:
            payment_map = {}

        try:
            ticket_rows, ticket_total = ticket_model.query_tickets_paginated(
                boarder_id=boarder_id,
                status=ticket_status,
                page=ticket_page,
                limit=10,
                cursor=cursor,
            )
        except MySQLError:
            ticket_rows, ticket_total = [], 0

    serialized_bills = [
        _serialize_bill(bill, latest_payment=payment_map.get(int(bill["id"]))) for bill in rows
    ]
    current_bill = (
        _serialize_bill(latest_row, latest_payment=payment_map.get(int(latest_row["id"])))
        if latest_row
        else None
    )
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1
    ticket_total_pages = max(1, math.ceil(ticket_total / 10)) if ticket_total > 0 else 1

    joining_date = boarder.get("join_date") or boarder.get("joining_date")
    moveout_date = boarder.get("moveout_date")

    return (
        jsonify(
            {
                "config": _app_config_dict(),
                "payments_config": _payments_config_dict(),
                "boarder": {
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
                },
                "current_bill": current_bill,
                "items": serialized_bills,
                "bills": serialized_bills,
                "total": total,
                "page": page,
                "limit": limit,
                "total_pages": total_pages,
                "tickets": {
                    "items": [_serialize_ticket(t) for t in ticket_rows],
                    "total": ticket_total,
                    "page": ticket_page,
                    "limit": 10,
                    "total_pages": ticket_total_pages,
                },
            }
        ),
        200,
    )
