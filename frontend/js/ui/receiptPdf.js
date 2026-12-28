// Builds and prints a branded Santi Villa PDF payment receipt using window.print().
// Formats receipt ID, boarder details, itemized charges, payment mode, and paid timestamp.

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatInr(amount) {
  const num = Number(amount || 0);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: num % 1 === 0 ? 0 : 2,
  }).format(num);
}

function formatMonthLabel(monthStr) {
  if (!/^\d{4}-\d{2}$/.test(String(monthStr || ""))) {
    return String(monthStr || "");
  }
  const [year, month] = monthStr.split("-").map(Number);
  const date = new Date(year, month - 1, 1);
  return date.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

function formatPaidDate(isoString) {
  if (!isoString) {
    return "Recorded by Admin";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return String(isoString);
  }
  return parsed.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function printBillReceipt(bill, boarder, pgName = "Santi Villa") {
  if (!bill || String(bill.status).toUpperCase() !== "PAID") {
    throw new Error("Receipt is available only after the bill is marked PAID.");
  }

  let container = document.getElementById("printable-receipt");
  if (!container) {
    container = document.createElement("section");
    container.id = "printable-receipt";
    container.className = "print-only";
    document.body.appendChild(container);
  }

  const monthCompact = String(bill.billing_month || "").replace("-", "");
  const receiptId = `SVPG-${monthCompact}-${String(bill.id).padStart(4, "0")}`;
  const boarderName = bill.boarder_name || boarder?.name || "Boarder";
  const boarderPhone = bill.boarder_phone || boarder?.phone || "";
  const roomNo = bill.room_no || boarder?.room_no || "-";
  const paymentMode = String(bill.payment_mode || "CASH").toUpperCase();
  const paidDate = formatPaidDate(bill.paid_at);
  const foodLabel =
    bill.food_opt_in || Number(bill.food_charge || 0) > 0
      ? formatInr(bill.food_charge)
      : "Not Opted — ₹0";

  container.innerHTML = `
    <div class="receipt-sheet">
      <div class="receipt-header">
        <div class="receipt-brand">
          <img src="assets/santi-villa.png" alt="${escapeHtml(pgName)}" class="receipt-logo">
          <div>
            <h2>${escapeHtml(pgName)}</h2>
            <p>Official Monthly Payment Receipt</p>
          </div>
        </div>
        <div>
          <span class="status-pill status-paid">PAID (${escapeHtml(paymentMode)})</span>
        </div>
      </div>

      <div class="receipt-meta-grid">
        <div>
          <div class="receipt-meta-label">Receipt ID</div>
          <div class="receipt-meta-value tabular-nums">${escapeHtml(receiptId)}</div>
        </div>
        <div>
          <div class="receipt-meta-label">Billing Month</div>
          <div class="receipt-meta-value">${escapeHtml(formatMonthLabel(bill.billing_month))} (${escapeHtml(bill.billing_month)})</div>
        </div>
        <div>
          <div class="receipt-meta-label">Boarder Name</div>
          <div class="receipt-meta-value">${escapeHtml(boarderName)}</div>
        </div>
        <div>
          <div class="receipt-meta-label">Room &amp; Phone</div>
          <div class="receipt-meta-value tabular-nums">Room ${escapeHtml(roomNo)}${boarderPhone ? ` • +91 ${escapeHtml(boarderPhone)}` : ""}</div>
        </div>
        <div>
          <div class="receipt-meta-label">Payment Mode</div>
          <div class="receipt-meta-value">${escapeHtml(paymentMode)}</div>
        </div>
        <div>
          <div class="receipt-meta-label">Paid Date</div>
          <div class="receipt-meta-value tabular-nums">${escapeHtml(paidDate)}</div>
        </div>
      </div>

      <table class="receipt-table">
        <thead>
          <tr>
            <th>Charge Description</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Room Rent</td>
            <td class="tabular-nums">${formatInr(bill.rent)}</td>
          </tr>
          <tr>
            <td>Electricity Share</td>
            <td class="tabular-nums">${formatInr(bill.electricity_share)}</td>
          </tr>
          <tr>
            <td>Water Share</td>
            <td class="tabular-nums">${formatInr(bill.water_share)}</td>
          </tr>
          <tr>
            <td>Food Charge</td>
            <td class="tabular-nums">${escapeHtml(foodLabel)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <td>Total Amount Paid</td>
            <td class="tabular-nums">${formatInr(bill.total_amount)}</td>
          </tr>
        </tfoot>
      </table>

      <div class="receipt-footer">
        <span>Generated from ${escapeHtml(pgName)} Billing Portal</span>
        <span>Thank you for your timely payment.</span>
      </div>
    </div>
  `;

  window.print();
}
