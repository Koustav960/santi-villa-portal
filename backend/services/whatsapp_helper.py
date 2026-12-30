# Formats itemized student WhatsApp bill links and floor-wise SANTI VILLA group summaries.
# Keeps all WhatsApp text generation and URL encoding isolated from routes and SQL models.
from datetime import datetime
import re
from urllib.parse import quote

try:
    from config import Config
except ImportError:
    from backend.config import Config


def _format_amount(value) -> str:
    """Format numeric currency values cleanly without trailing .00 for whole rupees."""
    num = float(value or 0)
    if num.is_integer():
        return f"₹{int(num):,}"
    return f"₹{num:,.2f}"


def _format_month_name(billing_month: str) -> str:
    """Convert YYYY-MM into 'Month YYYY' (e.g., '2026-12' -> 'December 2026')."""
    text = str(billing_month or "").strip()
    try:
        return datetime.strptime(text, "%Y-%m").strftime("%B %Y")
    except ValueError:
        return text


def _extract_indian_10_digit_phone(phone: str) -> str:
    """Extract a 10-digit Indian mobile number from formatted phone strings."""
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) < 10:
        raise ValueError(f"Invalid phone number '{phone}': expected at least 10 digits.")
    return digits[-10:]


def _room_sort_key(room_no: str) -> tuple[int, int, str]:
    """Sort numeric room numbers in natural numerical order before alphanumeric labels."""
    room_str = str(room_no).strip()
    if room_str.isdigit():
        return (0, int(room_str), room_str)
    return (1, 0, room_str)


def _infer_floor(room_no: str, explicit_floor: str | None = None) -> str:
    """Return floor label using explicit metadata or room number convention (1-11 Ground, 12-27 1st)."""
    if explicit_floor:
        return str(explicit_floor)
    if str(room_no).isdigit() and int(room_no) >= 12:
        return "1st Floor"
    return "Ground Floor"


def _normalize_bills_by_room(bills_by_room: dict | list) -> dict[str, list[dict]]:
    """Normalize dict or flat list of bills into a mapping of room_no -> list of bills."""
    grouped: dict[str, list[dict]] = {}
    if isinstance(bills_by_room, dict):
        for room_no, bills in bills_by_room.items():
            grouped[str(room_no)] = list(bills or [])
    elif isinstance(bills_by_room, list):
        for bill in bills_by_room:
            room_key = str(bill.get("room_no", "")).strip()
            grouped.setdefault(room_key, []).append(bill)
    return grouped


def generate_student_whatsapp_link(
    boarder_name: str,
    phone: str,
    billing_month: str,
    bill_dict: dict,
    portal_url: str = "",
) -> str:
    """Generate a URL-encoded wa.me link with an itemized Santi Villa bill breakdown."""
    ten_digit_phone = _extract_indian_10_digit_phone(phone)

    rent = _format_amount(bill_dict.get("rent", 0))
    electricity = _format_amount(bill_dict.get("electricity_share", 0))
    water = _format_amount(bill_dict.get("water_share", 0))
    food = _format_amount(bill_dict.get("food_charge", 0))
    prev_due_num = float(bill_dict.get("previous_due", 0) or 0)
    total = _format_amount(bill_dict.get("total_amount", 0))
    status = str(bill_dict.get("status", "PENDING")).upper()

    status_line = f"Payment Status: *{status}*"
    if status == "PAID" and bill_dict.get("payment_mode"):
        status_line += f" ({bill_dict['payment_mode']})"

    month_name = _format_month_name(billing_month)

    lines = [
        f"*{month_name} Bill — {Config.PG_NAME}*",
        f"Hello {boarder_name},",
        "",
        f"Room Rent: {rent}",
        f"Electricity Share: {electricity}",
        f"Water Share: {water}",
        f"Food Charge: {food}",
    ]
    if prev_due_num > 0:
        lines.append(f"Previous Due: {_format_amount(prev_due_num)}")
    lines.extend(
        [
            "------------------------",
            f"*Total Amount: {total}*",
            status_line,
        ]
    )

    if portal_url:
        lines.extend(["", f"View Bill: {portal_url}"])

    message = "\n".join(lines)
    return f"https://wa.me/91{ten_digit_phone}?text={quote(message, safe='')}"


def generate_group_summary_text(
    billing_month: str,
    bills_by_room: dict | list,
    floor_filter: str | None = None,
    all_rooms: list[dict] | None = None,
    compact: bool = False,
) -> str:
    """Generate a spacious, easy-to-scan floor-wise SANTI VILLA WhatsApp summary."""
    grouped = _normalize_bills_by_room(bills_by_room)

    floor_by_room: dict[str, str] = {}
    if all_rooms:
        for room in all_rooms:
            r_no = str(room["room_no"])
            floor_by_room[r_no] = _infer_floor(r_no, room.get("floor"))
    else:
        for num in range(1, 28):
            floor_by_room[str(num)] = _infer_floor(str(num))

    for r_no, room_bills in grouped.items():
        if r_no and r_no not in floor_by_room:
            explicit = room_bills[0].get("floor") if room_bills else None
            floor_by_room[r_no] = _infer_floor(r_no, explicit)

    normalized_filter = (floor_filter or "").strip()
    if normalized_filter.upper() in ("", "ALL"):
        floors_to_render = ["Ground Floor", "1st Floor"]
    else:
        floors_to_render = [normalized_filter]

    month_name = _format_month_name(billing_month)

    lines = [
        f"*{month_name} — SANTI VILLA BILLS*",
        "══════════════════════",
    ]

    for floor_name in floors_to_render:
        floor_rooms = sorted(
            [r_no for r_no, fl in floor_by_room.items() if fl == floor_name],
            key=_room_sort_key,
        )
        if not floor_rooms:
            continue

        lines.append("")
        lines.append(f"*{floor_name.upper()}*")
        lines.append("──────────────────────")

        vacant_rooms: list[str] = []
        for room_no in floor_rooms:
            room_bills = grouped.get(room_no, [])
            if not room_bills:
                vacant_rooms.append(room_no)
                continue

            lines.append("")
            if len(room_bills) > 1:
                lines.append(f"*▸ ROOM {room_no}*  _({len(room_bills)} Boarders)_")
            else:
                lines.append(f"*▸ ROOM {room_no}*")

            for bill in room_bills:
                name = bill.get("boarder_name") or bill.get("name") or "Boarder"
                rent = _format_amount(bill.get("rent", 0))
                elec = _format_amount(bill.get("electricity_share", 0))
                water = _format_amount(bill.get("water_share", 0))
                food = _format_amount(bill.get("food_charge", 0))
                prev_due_num = float(bill.get("previous_due", 0) or 0)
                total_str = _format_amount(bill.get("total_amount", 0))
                status = str(bill.get("status", "PENDING")).upper()

                lines.append(f"  • *{name}* — *{total_str}* [{status}]")
                if not compact:
                    parts = [f"Rent {rent}", f"Elec {elec}", f"Water {water}", f"Food {food}"]
                    if prev_due_num > 0:
                        parts.append(f"Prev Due {_format_amount(prev_due_num)}")
                    lines.append(f"    _{' | '.join(parts)}_")

        if vacant_rooms:
            lines.append("")
            lines.append(f"_Vacant Rooms: {', '.join(vacant_rooms)}_")

    lines.extend(
        [
            "",
            "══════════════════════",
            "_Please pay timely._",
        ]
    )

    return "\n".join(lines)


def generate_group_whatsapp_url(summary_text: str) -> str:
    """Build a wa.me share URL pre-filled with the formatted group summary text."""
    return f"https://wa.me/?text={quote(summary_text, safe='')}"


def parse_whatsapp_utility_text(
    raw_text: str,
    rooms: list[dict],
    active_boarders: list[dict],
) -> dict:
    """Parse Sagar Da's WhatsApp room utility text into room totals and custom boarder splits.

    Supports both single-line room amounts (e.g. '*2* no room - *330*') and multi-line
    per-boarder splits (e.g. '*2* no room -\\n *Ankit-50*\\n *Rakesh -50*').
    """
    room_map = {str(r["room_no"]).strip(): int(r["id"]) for r in rooms}
    boarders_by_room: dict[int, list[dict]] = {}
    for b in active_boarders:
        boarders_by_room.setdefault(int(b["room_id"]), []).append(b)

    room_totals: dict[str, float] = {}
    custom_overrides: dict[str, dict[str, float]] = {}

    room_header_re = re.compile(r"^\*?(\d+)\*?\s*no\s*room\s*[-–:]\s*(.*)$", re.IGNORECASE)
    person_val_re = re.compile(r"^\*?([A-Za-z][A-Za-z\s\.]{1,40}?)\s*[-–:]\s*\*?(\d+(?:\.\d+)?)\*?$")

    current_room_no: str | None = None
    for raw_line in str(raw_text or "").splitlines():
        cleaned = raw_line.replace("*", "").strip()
        if not cleaned:
            continue

        header_match = room_header_re.match(cleaned)
        if header_match:
            current_room_no = header_match.group(1).strip()
            tail = header_match.group(2).strip()
            if tail:
                num_match = re.search(r"(\d+(?:\.\d+)?)", tail)
                person_match = person_val_re.match(tail)
                if person_match:
                    _assign_person_override(
                        current_room_no,
                        person_match.group(1).strip(),
                        float(person_match.group(2)),
                        room_map,
                        boarders_by_room,
                        room_totals,
                        custom_overrides,
                    )
                elif num_match:
                    room_totals[current_room_no] = float(num_match.group(1))
            continue

        if current_room_no:
            person_match = person_val_re.match(cleaned)
            if person_match:
                _assign_person_override(
                    current_room_no,
                    person_match.group(1).strip(),
                    float(person_match.group(2)),
                    room_map,
                    boarders_by_room,
                    room_totals,
                    custom_overrides,
                )

    return {
        "room_totals": room_totals,
        "custom_overrides": custom_overrides,
    }


def _assign_person_override(
    room_no: str,
    person_name: str,
    amount: float,
    room_map: dict[str, int],
    boarders_by_room: dict[int, list[dict]],
    room_totals: dict[str, float],
    custom_overrides: dict[str, dict[str, float]],
) -> None:
    """Match a parsed name inside a room to an active boarder ID and accumulate room total."""
    room_totals[room_no] = room_totals.get(room_no, 0.0) + amount
    room_id = room_map.get(room_no)
    if room_id is None:
        return
    needle = person_name.lower()
    for b in boarders_by_room.get(room_id, []):
        b_name = str(b.get("name", "")).lower()
        if needle in b_name or b_name.startswith(needle):
            custom_overrides.setdefault(room_no, {})[str(b["id"])] = amount
            break


def generate_upi_proof_whatsapp_url(
    boarder_name: str,
    room_no: str,
    billing_month: str,
    amount: float,
    payment_app: str,
    utr_number: str,
    paid_to_upi_id: str = "",
) -> str:
    """Build a 1-tap wa.me link to Owner WhatsApp with full UPI UTR verification details."""
    raw_digits = re.sub(r"\D", "", str(Config.OWNER_WHATSAPP_NUMBER or ""))
    if len(raw_digits) == 10:
        owner_phone = f"91{raw_digits}"
    elif len(raw_digits) >= 11:
        owner_phone = raw_digits
    else:
        return ""

    month_label = _format_month_name(billing_month)
    pg_title = Config.PG_UPI_NAME or Config.PG_NAME or "Santi Villa PG"
    lines = [
        f"*{pg_title} — UPI Payment Verification*",
        f"Name: *{boarder_name}*",
        f"Room: *Room {room_no}*",
        f"Month: *{month_label}* ({billing_month})",
        f"Amount: *{_format_amount(amount)}*",
        f"App: *{payment_app}*",
    ]
    if paid_to_upi_id:
        lines.append(f"Paid To UPI: {paid_to_upi_id}")
    lines.append(f"12-Digit UTR: *{utr_number}*")
    lines.append("Please find my payment screenshot attached below.")

    encoded = quote("\n".join(lines), safe="")
    return f"https://wa.me/{owner_phone}?text={encoded}"

