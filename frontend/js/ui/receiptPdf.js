// Generates and directly downloads a branded Santi Villa PDF payment receipt without opening a print dialog.
// Renders a crisp A4 receipt canvas, encodes it into a PDF 1.4 binary Blob, and triggers file download.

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

function loadLogoImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(null), 2500);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function buildJpegPdfBytes(jpegBytes, widthPx, heightPx) {
  const encoder = new TextEncoder();
  const chunks = [];
  let cursor = 0;
  const offsets = [];

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const pushText = (text) => {
    pushBytes(encoder.encode(text));
  };

  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  offsets.push(cursor);
  pushText("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  offsets.push(cursor);
  pushText("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

  offsets.push(cursor);
  pushText(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] " +
      "/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
  );

  offsets.push(cursor);
  pushText(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  pushBytes(jpegBytes);
  pushText("\nendstream\nendobj\n");

  const drawStream = "q\n595.28 0 0 841.89 0 0 cm\n/Im0 Do\nQ\n";
  offsets.push(cursor);
  pushText(`5 0 obj\n<< /Length ${drawStream.length} >>\nstream\n${drawStream}endstream\nendobj\n`);

  const xrefOffset = cursor;
  pushText("xref\n0 6\n0000000000 65535 f \n");
  offsets.forEach((off) => {
    pushText(`${String(off).padStart(10, "0")} 00000 n \n`);
  });
  pushText(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const pdfBytes = new Uint8Array(cursor);
  let pos = 0;
  chunks.forEach((chunk) => {
    pdfBytes.set(chunk, pos);
    pos += chunk.length;
  });
  return pdfBytes;
}

async function renderReceiptCanvas(bill, boarder, pgName, receiptId) {
  const W = 1240;
  const H = 1754;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas context unavailable.");
  }

  // Solid light page background (important for JPEG conversion)
  ctx.fillStyle = "#F3F6F8";
  ctx.fillRect(0, 0, W, H);

  // Outer elevated white receipt sheet
  const margin = 76;
  const cardX = margin;
  const cardY = 84;
  const cardW = W - margin * 2;
  const cardH = H - 168;

  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.10)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#E2E8F0";
  ctx.stroke();

  // Top gradient header banner
  const pad = 64;
  const innerX = cardX + pad;
  const innerW = cardW - pad * 2;
  const bannerY = cardY + 56;
  const bannerH = 180;

  const grad = ctx.createLinearGradient(innerX, bannerY, innerX + innerW, bannerY + bannerH);
  grad.addColorStop(0, "#0F766E");
  grad.addColorStop(1, "#4F46E5");
  drawRoundedRect(ctx, innerX, bannerY, innerW, bannerH, 24);
  ctx.fillStyle = grad;
  ctx.fill();

  // Circular building logo
  const logoImg = await loadLogoImage("assets/santi-villa.png");
  const logoSize = 104;
  const logoX = innerX + 36;
  const logoY = bannerY + (bannerH - logoSize) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2 + 4, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2, 0, Math.PI * 2);
  ctx.clip();
  if (logoImg) {
    ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize);
  } else {
    ctx.fillStyle = "#0F766E";
    ctx.fillRect(logoX, logoY, logoSize, logoSize);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "800 38px Inter, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("SV", logoX + logoSize / 2, logoY + logoSize / 2);
  }
  ctx.restore();

  // Brand title & subtitle inside banner
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "800 44px Inter, Arial, sans-serif";
  ctx.fillText(pgName, logoX + logoSize + 28, bannerY + 84);
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.font = "500 24px Inter, Arial, sans-serif";
  ctx.fillText("Official Monthly Payment Receipt", logoX + logoSize + 28, bannerY + 124);

  // PAID Pill inside banner right
  const rawMode = String(bill.payment_mode || "CASH").toUpperCase();
  const isUpi = rawMode === "UPI_UTR" || rawMode === "UPI";
  const displayMode = isUpi ? "UPI" : "CASH";
  const utrNumber = String(bill.utr_number || bill.transaction_ref || "").trim();
  const paymentApp = String(bill.payment_app || "").trim();
  const badgeText = `PAID (${displayMode})`;
  ctx.font = "700 22px Inter, Arial, sans-serif";
  const badgeW = ctx.measureText(badgeText).width + 52;
  const badgeH = 52;
  const badgeX = innerX + innerW - badgeW - 32;
  const badgeY = bannerY + (bannerH - badgeH) / 2;
  drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 26);
  ctx.fillStyle = "#ECFDF5";
  ctx.fill();
  ctx.fillStyle = "#047857";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, badgeX + badgeW / 2, badgeY + badgeH / 2 + 1);

  // Metadata Grid
  const metaY = bannerY + bannerH + 44;
  const metaBoxH = isUpi ? 375 : 300;
  drawRoundedRect(ctx, innerX, metaY, innerW, metaBoxH, 20);
  ctx.fillStyle = "#F8FAFC";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#E2E8F0";
  ctx.stroke();

  const boarderName = bill.boarder_name || boarder?.name || "Boarder";
  const boarderPhone = bill.boarder_phone || boarder?.phone || "";
  const roomNo = bill.room_no || boarder?.room_no || "-";
  const paidDate = formatPaidDate(bill.paid_at);

  const metaItems = [
    ["RECEIPT ID", receiptId],
    ["BILLING MONTH", `${formatMonthLabel(bill.billing_month)} (${bill.billing_month})`],
    ["BOARDER NAME", boarderName],
    ["ROOM & PHONE", `Room ${roomNo}${boarderPhone ? ` • +91 ${boarderPhone}` : ""}`],
    ["PAYMENT MODE", displayMode],
    ["PAID DATE", paidDate],
  ];
  if (isUpi) {
    metaItems.push(["REF / UTR", utrNumber || "-"]);
    metaItems.push(["APP", paymentApp || "UPI"]);
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  metaItems.forEach(([label, val], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const cellX = innerX + 36 + col * (innerW / 2);
    const cellY = metaY + 54 + row * 90;

    ctx.fillStyle = "#64748B";
    ctx.font = "700 18px Inter, Arial, sans-serif";
    ctx.fillText(label, cellX, cellY);

    ctx.fillStyle = "#0F172A";
    ctx.font = "600 25px Inter, Arial, sans-serif";
    ctx.fillText(String(val), cellX, cellY + 34);
  });

  // Breakdown Table
  let tableY = metaY + metaBoxH + 50;
  drawRoundedRect(ctx, innerX, tableY, innerW, 64, 14);
  ctx.fillStyle = "#EEF2F6";
  ctx.fill();

  ctx.fillStyle = "#475569";
  ctx.font = "700 20px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("CHARGE DESCRIPTION", innerX + 30, tableY + 40);
  ctx.textAlign = "right";
  ctx.fillText("AMOUNT", innerX + innerW - 30, tableY + 40);

  tableY += 84;
  const foodLabel =
    bill.food_opt_in || Number(bill.food_charge || 0) > 0
      ? formatInr(bill.food_charge)
      : "Not Opted — ₹0";

  const rows = [
    ["Room Rent", formatInr(bill.rent)],
    ["Electricity Share", formatInr(bill.electricity_share)],
    ["Water Share", formatInr(bill.water_share)],
    ["Food Charge", foodLabel],
  ];
  if (Number(bill.previous_due || 0) > 0) {
    rows.push(["Previous Unpaid Due", formatInr(bill.previous_due)]);
  }

  rows.forEach(([desc, amount]) => {
    ctx.fillStyle = "#1E293B";
    ctx.font = "500 26px Inter, Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(desc, innerX + 30, tableY + 36);

    ctx.fillStyle = "#0F172A";
    ctx.font = "700 27px Inter, Arial, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(amount, innerX + innerW - 30, tableY + 36);

    ctx.strokeStyle = "#E2E8F0";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(innerX, tableY + 64);
    ctx.lineTo(innerX + innerW, tableY + 64);
    ctx.stroke();

    tableY += 78;
  });

  // Total Paid Highlight Bar
  tableY += 20;
  drawRoundedRect(ctx, innerX, tableY, innerW, 92, 18);
  ctx.fillStyle = "#ECFDF5";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#6EE7B7";
  ctx.stroke();

  ctx.fillStyle = "#065F46";
  ctx.font = "800 30px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("Total Amount Paid", innerX + 32, tableY + 57);

  ctx.font = "800 36px Inter, Arial, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(formatInr(bill.total_amount), innerX + innerW - 32, tableY + 58);

  // Stamp & Footer
  const footerY = cardY + cardH - 110;
  ctx.strokeStyle = "#CBD5E1";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, footerY - 36);
  ctx.lineTo(innerX + innerW, footerY - 36);
  ctx.stroke();

  ctx.fillStyle = "#64748B";
  ctx.font = "500 21px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`Generated from ${pgName} Billing Portal`, innerX, footerY + 6);
  ctx.fillText("Engineered by Koustav Sahoo", innerX, footerY + 40);

  ctx.textAlign = "right";
  ctx.fillStyle = "#0F766E";
  ctx.font = "700 22px Inter, Arial, sans-serif";
  ctx.fillText("Thank you for your timely payment.", innerX + innerW, footerY + 22);

  return canvas;
}

function fallbackPrintReceipt(bill, boarder, pgName, receiptId) {
  let container = document.getElementById("printable-receipt");
  if (!container) {
    container = document.createElement("section");
    container.id = "printable-receipt";
    container.className = "print-only";
    document.body.appendChild(container);
  }
  const boarderName = bill.boarder_name || boarder?.name || "Boarder";
  const boarderPhone = bill.boarder_phone || boarder?.phone || "";
  const roomNo = bill.room_no || boarder?.room_no || "-";
  const rawMode = String(bill.payment_mode || "CASH").toUpperCase();
  const isUpi = rawMode === "UPI_UTR" || rawMode === "UPI";
  const paymentMode = isUpi ? "UPI" : "CASH";
  const utrNumber = String(bill.utr_number || bill.transaction_ref || "").trim();
  const paymentApp = String(bill.payment_app || "").trim();
  const paidDate = formatPaidDate(bill.paid_at);
  const foodLabel =
    bill.food_opt_in || Number(bill.food_charge || 0) > 0
      ? formatInr(bill.food_charge)
      : "Not Opted — ₹0";
  const modeDetail =
    isUpi && utrNumber
      ? `UPI (Ref / UTR: ${utrNumber}${paymentApp ? `, App: ${paymentApp}` : ""})`
      : paymentMode;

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
        <div><div class="receipt-meta-label">Receipt ID</div><div class="receipt-meta-value tabular-nums">${escapeHtml(receiptId)}</div></div>
        <div><div class="receipt-meta-label">Billing Month</div><div class="receipt-meta-value">${escapeHtml(formatMonthLabel(bill.billing_month))}</div></div>
        <div><div class="receipt-meta-label">Boarder Name</div><div class="receipt-meta-value">${escapeHtml(boarderName)}</div></div>
        <div><div class="receipt-meta-label">Room &amp; Phone</div><div class="receipt-meta-value tabular-nums">Room ${escapeHtml(roomNo)}${boarderPhone ? ` • +91 ${escapeHtml(boarderPhone)}` : ""}</div></div>
        <div><div class="receipt-meta-label">Payment Mode</div><div class="receipt-meta-value">${escapeHtml(modeDetail)}</div></div>
        <div><div class="receipt-meta-label">Paid Date</div><div class="receipt-meta-value tabular-nums">${escapeHtml(paidDate)}</div></div>
      </div>
      <table class="receipt-table">
        <thead><tr><th>Charge Description</th><th>Amount</th></tr></thead>
        <tbody>
          <tr><td>Room Rent</td><td class="tabular-nums">${formatInr(bill.rent)}</td></tr>
          <tr><td>Electricity Share</td><td class="tabular-nums">${formatInr(bill.electricity_share)}</td></tr>
          <tr><td>Water Share</td><td class="tabular-nums">${formatInr(bill.water_share)}</td></tr>
          <tr><td>Food Charge</td><td class="tabular-nums">${escapeHtml(foodLabel)}</td></tr>
        </tbody>
        <tfoot><tr><td>Total Amount Paid</td><td class="tabular-nums">${formatInr(bill.total_amount)}</td></tr></tfoot>
      </table>
      <div class="receipt-footer">
        <span>Generated from ${escapeHtml(pgName)} Billing Portal</span>
        <span>Thank you for your timely payment.</span>
      </div>
    </div>
  `;
  window.print();
}

export async function printBillReceipt(bill, boarder, pgName = "Santi Villa") {
  if (!bill || String(bill.status).toUpperCase() !== "PAID") {
    throw new Error("Receipt is available only after the bill is marked PAID.");
  }

  const monthCompact = String(bill.billing_month || "").replace("-", "");
  const receiptId = `SVPG-${monthCompact}-${String(bill.id).padStart(4, "0")}`;
  const filename = `Santi-Villa-Receipt-${receiptId}.pdf`;

  try {
    const canvas = await renderReceiptCanvas(bill, boarder, pgName, receiptId);
    const jpegDataUrl = canvas.toDataURL("image/jpeg", 0.94);
    const jpegBytes = dataUrlToBytes(jpegDataUrl);
    const pdfBytes = buildJpegPdfBytes(jpegBytes, canvas.width, canvas.height);

    const blob = new Blob([pdfBytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return filename;
  } catch {
    fallbackPrintReceipt(bill, boarder, pgName, receiptId);
    return null;
  }
}

export const downloadBillReceiptPdf = printBillReceipt;

async function renderSettlementCanvas(boarder, settlement, pgName, docId) {
  const W = 1240;
  const H = 1754;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas context unavailable.");
  }

  ctx.fillStyle = "#F3F6F8";
  ctx.fillRect(0, 0, W, H);

  const margin = 76;
  const cardX = margin;
  const cardY = 84;
  const cardW = W - margin * 2;
  const cardH = H - 168;

  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.10)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#E2E8F0";
  ctx.stroke();

  const pad = 64;
  const innerX = cardX + pad;
  const innerW = cardW - pad * 2;
  const bannerY = cardY + 56;
  const bannerH = 180;

  const grad = ctx.createLinearGradient(innerX, bannerY, innerX + innerW, bannerY + bannerH);
  grad.addColorStop(0, "#0F766E");
  grad.addColorStop(1, "#4F46E5");
  drawRoundedRect(ctx, innerX, bannerY, innerW, bannerH, 24);
  ctx.fillStyle = grad;
  ctx.fill();

  const logoImg = await loadLogoImage("assets/santi-villa.png");
  const logoSize = 104;
  const logoX = innerX + 36;
  const logoY = bannerY + (bannerH - logoSize) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2 + 4, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2, 0, Math.PI * 2);
  ctx.clip();
  if (logoImg) {
    ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize);
  } else {
    ctx.fillStyle = "#0F766E";
    ctx.fillRect(logoX, logoY, logoSize, logoSize);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "800 38px Inter, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("SV", logoX + logoSize / 2, logoY + logoSize / 2);
  }
  ctx.restore();

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "800 42px Inter, Arial, sans-serif";
  ctx.fillText(pgName, logoX + logoSize + 28, bannerY + 80);
  ctx.fillStyle = "rgba(255,255,255,0.90)";
  ctx.font = "600 23px Inter, Arial, sans-serif";
  ctx.fillText("Move-out Settlement & No Dues Certificate", logoX + logoSize + 28, bannerY + 122);

  const isMovedOut = String(boarder?.moveout_status || "").toUpperCase() === "MOVED_OUT";
  const badgeText = isMovedOut ? "MOVED OUT • SETTLED" : "PROVISIONAL NO DUES";
  ctx.font = "700 20px Inter, Arial, sans-serif";
  const badgeW = ctx.measureText(badgeText).width + 44;
  const badgeH = 48;
  const badgeX = innerX + innerW - badgeW - 28;
  const badgeY = bannerY + (bannerH - badgeH) / 2;
  drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 24);
  ctx.fillStyle = isMovedOut ? "#ECFDF5" : "#FEF3C7";
  ctx.fill();
  ctx.fillStyle = isMovedOut ? "#047857" : "#B45309";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, badgeX + badgeW / 2, badgeY + badgeH / 2 + 1);

  const metaY = bannerY + bannerH + 42;
  const metaBoxH = 290;
  drawRoundedRect(ctx, innerX, metaY, innerW, metaBoxH, 20);
  ctx.fillStyle = "#F8FAFC";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#E2E8F0";
  ctx.stroke();

  const metaItems = [
    ["CERTIFICATE ID", docId],
    ["RESIDENT STATUS", isMovedOut ? "MOVED OUT" : "ACTIVE RESIDENT"],
    ["BOARDER NAME", boarder?.name || "Boarder"],
    ["ROOM & PHONE", `Room ${boarder?.room_no || "-"} • +91 ${boarder?.phone || "-"}`],
    ["JOIN DATE", boarder?.join_date || boarder?.joining_date || "Not Recorded"],
    ["MOVE-OUT DATE", boarder?.moveout_date || new Date().toISOString().slice(0, 10)],
  ];

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  metaItems.forEach(([label, val], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const cellX = innerX + 36 + col * (innerW / 2);
    const cellY = metaY + 52 + row * 88;
    ctx.fillStyle = "#64748B";
    ctx.font = "700 18px Inter, Arial, sans-serif";
    ctx.fillText(label, cellX, cellY);
    ctx.fillStyle = "#0F172A";
    ctx.font = "600 25px Inter, Arial, sans-serif";
    ctx.fillText(String(val), cellX, cellY + 34);
  });

  let tableY = metaY + metaBoxH + 46;
  drawRoundedRect(ctx, innerX, tableY, innerW, 64, 14);
  ctx.fillStyle = "#EEF2F6";
  ctx.fill();
  ctx.fillStyle = "#475569";
  ctx.font = "700 20px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("FINAL SETTLEMENT COMPONENT", innerX + 30, tableY + 40);
  ctx.textAlign = "right";
  ctx.fillText("AMOUNT", innerX + innerW - 30, tableY + 40);

  tableY += 84;
  const rows = [
    ["Security Deposit Held", formatInr(settlement?.security_deposit ?? boarder?.security_deposit ?? 0)],
    ["Less: Unpaid Monthly Dues", formatInr(settlement?.unpaid_dues || 0)],
    ["Less: Extra Deductions / Repairs", formatInr(settlement?.extra_deductions || 0)],
  ];

  rows.forEach(([desc, amt]) => {
    ctx.fillStyle = "#1E293B";
    ctx.font = "500 26px Inter, Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(desc, innerX + 30, tableY + 36);
    ctx.fillStyle = "#0F172A";
    ctx.font = "700 27px Inter, Arial, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(amt, innerX + innerW - 30, tableY + 36);

    ctx.strokeStyle = "#E2E8F0";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(innerX, tableY + 64);
    ctx.lineTo(innerX + innerW, tableY + 64);
    ctx.stroke();
    tableY += 78;
  });

  const netRefund = Number(settlement?.net_refund ?? boarder?.deposit_refunded ?? 0);
  const netPayable = Number(settlement?.net_payable || 0);
  const isPayable = netPayable > 0;
  const summaryLabel = isPayable ? "Net Balance Payable by Student" : "Net Security Deposit Refunded";
  const summaryVal = isPayable ? formatInr(netPayable) : formatInr(netRefund);

  tableY += 20;
  drawRoundedRect(ctx, innerX, tableY, innerW, 92, 18);
  ctx.fillStyle = isPayable ? "#FEF3C7" : "#ECFDF5";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = isPayable ? "#FCD34D" : "#6EE7B7";
  ctx.stroke();

  ctx.fillStyle = isPayable ? "#92400E" : "#065F46";
  ctx.font = "800 28px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(summaryLabel, innerX + 32, tableY + 57);
  ctx.font = "800 34px Inter, Arial, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(summaryVal, innerX + innerW - 32, tableY + 58);

  const noteText = boarder?.deposit_note || settlement?.deposit_note || "No pending dues upon exit inspection.";
  tableY += 130;
  ctx.fillStyle = "#64748B";
  ctx.font = "700 18px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("SETTLEMENT REMARKS", innerX, tableY);
  ctx.fillStyle = "#1E293B";
  ctx.font = "500 23px Inter, Arial, sans-serif";
  ctx.fillText(String(noteText).slice(0, 95), innerX, tableY + 36);

  const footerY = cardY + cardH - 110;
  ctx.strokeStyle = "#CBD5E1";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, footerY - 36);
  ctx.lineTo(innerX + innerW, footerY - 36);
  ctx.stroke();

  ctx.fillStyle = "#64748B";
  ctx.font = "500 21px Inter, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`Issued by ${pgName} Management`, innerX, footerY + 6);
  ctx.fillText("Engineered by Koustav Sahoo", innerX, footerY + 40);

  ctx.textAlign = "right";
  ctx.fillStyle = "#0F766E";
  ctx.font = "700 22px Inter, Arial, sans-serif";
  ctx.fillText("Verified No Dues & Deposit Statement", innerX + innerW, footerY + 22);

  return canvas;
}

export async function downloadSettlementReceiptPdf(boarder, settlement, pgName = "Santi Villa") {
  const docId = `SVPG-NODUES-${String(boarder?.id || 0).padStart(4, "0")}`;
  const filename = `Santi-Villa-Settlement-${docId}.pdf`;
  const canvas = await renderSettlementCanvas(boarder, settlement, pgName, docId);
  const jpegDataUrl = canvas.toDataURL("image/jpeg", 0.94);
  const jpegBytes = dataUrlToBytes(jpegDataUrl);
  const pdfBytes = buildJpegPdfBytes(jpegBytes, canvas.width, canvas.height);

  const blob = new Blob([pdfBytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return filename;
}
