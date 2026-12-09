import PDFDocument from 'pdfkit';
import { config } from '../config.js';
import { formatNaira } from '../lib/money.js';

const GREEN = '#0f5132';
const MUTED = '#666666';
const LINE = '#dddddd';

// The built-in PDF fonts have no naira sign, so the PDF writes "NGN".
const money = (kobo) => formatNaira(kobo).replace('₦', 'NGN ').replace(/\s+/, ' ');

const METHOD_LABEL = { CASH: 'Cash', BANK_TRANSFER: 'Bank transfer', POS: 'POS', PAYSTACK: 'Online (Paystack)', ACCOUNT_CREDIT: 'Account credit' };
const plot = (n) => (n ? (/^plot\b/i.test(String(n).trim()) ? String(n).trim() : `Plot ${String(n).trim()}`) : '');

function lagosDateTime(d) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}

/** The e-receipt as a PDF (A4), from a payment loaded with paymentInclude. Resolves to a Buffer. */
export function receiptPdf(p) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Receipt ${p.receiptNo}`, Author: `${config.estateName} Residents' Association` } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;

    // Header
    doc.font('Helvetica-Bold').fontSize(18).fillColor(GREEN).text(`${config.estateName} Residents' Association`, left, 50, { width: width * 0.62 });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(config.estateAddress, left, doc.y + 2, { width: width * 0.62 });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text('Official e-Receipt', left, 52, { width, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#111111').text(p.receiptNo, left, 66, { width, align: 'right' });
    let y = Math.max(doc.y, 100) + 12;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1.5).strokeColor(GREEN).stroke();
    y += 18;

    // Details
    const address = [plot(p.user.plotNumber), p.user.street].filter(Boolean).join(', ') || '-';
    const details = [
      ['Received from', `${p.user.firstName} ${p.user.lastName} (${p.user.membershipId})`],
      ['Address', address],
      ['Date', lagosDateTime(p.paidAt)],
      ['Method', METHOD_LABEL[p.method] || p.method],
      ...(p.reference ? [['Reference', p.reference]] : []),
      ['Amount', money(p.amount)],
    ];
    for (const [label, value] of details) {
      doc.font('Helvetica').fontSize(10.5).fillColor(MUTED).text(label, left, y, { width: 130 });
      doc.font('Helvetica-Bold').fontSize(label === 'Amount' ? 14 : 10.5).fillColor('#111111').text(value, left + 140, y - (label === 'Amount' ? 2 : 0), { width: width - 140 });
      y = doc.y + 7;
    }
    y += 10;

    // Allocation table
    const row = (a, b, opts = {}) => {
      const h = 24;
      if (opts.fill) doc.rect(left, y, width, h).fill(opts.fill);
      doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.small ? 8.5 : 10.5).fillColor(opts.color || '#111111');
      doc.text(a, left + 10, y + 7, { width: width - 160 });
      doc.text(b, right - 150, y + 7, { width: 140, align: 'right' });
      y += h;
      doc.moveTo(left, y).lineTo(right, y).lineWidth(opts.bold ? 1 : 0.5).strokeColor(opts.bold ? '#999999' : LINE).stroke();
    };
    row('APPLIED TO', 'AMOUNT', { fill: '#f4f6f5', small: true, color: MUTED });
    for (const a of p.allocations) row(a.invoice.description, money(a.amount));
    const credit = p.creditEntries.filter((c) => c.kind === 'OVERPAYMENT').reduce((s, c) => s + c.amount, 0);
    if (credit > 0) row('Kept as account credit', money(credit));
    if (!p.allocations.length && !credit) row('Payment', money(p.amount));
    row('Total', money(p.amount), { bold: true });

    // Footer: who received it, and the stamp
    y += 26;
    const by = p.recordedBy ? `Received by ${p.recordedBy.firstName} ${p.recordedBy.lastName}` : p.method === 'PAYSTACK' ? 'Paid online via Paystack' : '';
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(by, left, y + 8, { width: width - 140 });
    const reversed = p.status === 'REVERSED';
    const stamp = reversed ? 'REVERSED' : 'PAID';
    const stampColor = reversed ? '#b42318' : GREEN;
    doc.save().rotate(-6, { origin: [right - 60, y + 14] });
    doc.roundedRect(right - 120, y, 110, 30, 5).lineWidth(2).strokeColor(stampColor).stroke();
    doc.font('Helvetica-Bold').fontSize(14).fillColor(stampColor).text(stamp, right - 120, y + 8, { width: 110, align: 'center', characterSpacing: 2 });
    doc.restore();

    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(`This receipt was produced electronically and is valid without a signature. View it online: ${config.appUrl}/receipts/${p.id}`, left, y + 60, { width });

    doc.end();
  });
}
