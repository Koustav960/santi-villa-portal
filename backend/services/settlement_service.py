# Computes move-out final settlement and security deposit adjustment using Decimal ROUND_HALF_UP.
# Keeps financial calculation rules isolated from HTTP routes and SQL models.
from decimal import Decimal, ROUND_HALF_UP


def _to_decimal(value) -> Decimal:
    """Convert numeric input safely into Decimal."""
    return Decimal(str(value if value is not None else 0))


def _round_currency(amount: Decimal) -> float:
    """Round Decimal value to 2 decimal places using ROUND_HALF_UP."""
    return float(amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def calculate_moveout_settlement(
    security_deposit: float,
    pending_bills: list[dict],
    extra_deductions: float = 0.0,
) -> dict:
    """Calculate exact unpaid dues, deposit adjustment, net refund, or net payable."""
    deposit_dec = max(Decimal("0"), _to_decimal(security_deposit))
    deductions_dec = max(Decimal("0"), _to_decimal(extra_deductions))

    itemized_unpaid = []
    unpaid_total_dec = Decimal("0")
    for bill in pending_bills:
        # Sum individual month components so carry-forward previous_due never double-counts.
        month_due = (
            _to_decimal(bill.get("rent"))
            + _to_decimal(bill.get("electricity_share"))
            + _to_decimal(bill.get("water_share"))
            + _to_decimal(bill.get("food_charge"))
        )
        unpaid_total_dec += month_due
        itemized_unpaid.append(
            {
                "bill_id": int(bill["id"]),
                "billing_month": bill["billing_month"],
                "rent": _round_currency(_to_decimal(bill.get("rent"))),
                "electricity_share": _round_currency(_to_decimal(bill.get("electricity_share"))),
                "water_share": _round_currency(_to_decimal(bill.get("water_share"))),
                "food_charge": _round_currency(_to_decimal(bill.get("food_charge"))),
                "month_due": _round_currency(month_due),
            }
        )

    net_balance = deposit_dec - unpaid_total_dec - deductions_dec
    if net_balance >= Decimal("0"):
        net_refund_dec = net_balance
        net_payable_dec = Decimal("0")
        outcome = "REFUND_TO_BOARDER" if net_refund_dec > Decimal("0") else "NO_DUES_SETTLED"
    else:
        net_refund_dec = Decimal("0")
        net_payable_dec = abs(net_balance)
        outcome = "BALANCE_PAYABLE_BY_BOARDER"

    return {
        "security_deposit": _round_currency(deposit_dec),
        "unpaid_dues": _round_currency(unpaid_total_dec),
        "extra_deductions": _round_currency(deductions_dec),
        "net_refund": _round_currency(net_refund_dec),
        "net_payable": _round_currency(net_payable_dec),
        "settlement_outcome": outcome,
        "pending_bills_count": len(itemized_unpaid),
        "pending_bills": itemized_unpaid,
    }
