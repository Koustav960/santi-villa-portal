# Cron-compatible local reminder script for unpaid completed-month Santi Villa bills.
# Outputs a clean local text or JSON summary with pre-built wa.me reminder links (zero bots).
from datetime import datetime, timedelta, timezone
import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "backend"))

from config import Config  # noqa: E402
from models import bill_model  # noqa: E402
from services import whatsapp_helper  # noqa: E402

_IST = timezone(timedelta(hours=5, minutes=30))


def _previous_completed_month_ist() -> str:
    """Return YYYY-MM for the completed previous month in IST."""
    today = datetime.now(_IST).date()
    year = today.year
    month = today.month - 1
    if month == 0:
        month = 12
        year -= 1
    return f"{year:04d}-{month:02d}"


def build_overdue_report(target_month: str | None = None) -> dict:
    """Collect unpaid completed-month bills and generate wa.me reminder links locally."""
    month = target_month or _previous_completed_month_ist()
    unpaid_bills = bill_model.get_bills_by_month(month, status="PENDING")
    pending_verif = bill_model.get_bills_by_month(month, status="PENDING_VERIFICATION")

    entries = []
    total_pending = 0.0
    for b in unpaid_bills:
        amt = float(b.get("total_amount") or 0)
        total_pending += amt
        wa_link = whatsapp_helper.generate_student_whatsapp_link(
            boarder_name=b.get("boarder_name") or "Boarder",
            phone=b.get("boarder_phone") or "",
            billing_month=month,
            bill_dict=b,
            portal_url=Config.PORTAL_URL,
        )
        entries.append(
            {
                "room_no": str(b.get("room_no") or ""),
                "boarder_name": b.get("boarder_name") or "",
                "boarder_phone": b.get("boarder_phone") or "",
                "amount": round(amt, 2),
                "whatsapp_link": wa_link,
            }
        )

    lines = [
        f"Santi Villa Unpaid Summary ({month})",
        f"Unpaid Count: {len(entries)} | Pending UPI Verification: {len(pending_verif)}",
        f"Total Unpaid Amount: Rs.{int(round(total_pending)):,}",
        "",
    ]
    for item in entries:
        lines.append(
            f"Room {item['room_no']} - {item['boarder_name']}: Rs.{int(round(item['amount'])):,}\n  Remind: {item['whatsapp_link']}"
        )

    return {
        "billing_month": month,
        "generated_at_ist": datetime.now(_IST).isoformat(),
        "unpaid_count": len(entries),
        "pending_verification_count": len(pending_verif),
        "total_unpaid": round(total_pending, 2),
        "items": entries,
        "text_summary": "\n".join(lines),
    }


def main() -> int:
    """Print local overdue reminder summary in text or --json format."""
    args = [a for a in sys.argv[1:] if a != "--json"]
    as_json = "--json" in sys.argv[1:]
    target_month = args[0] if args else None

    report = build_overdue_report(target_month)
    if as_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(report["text_summary"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
