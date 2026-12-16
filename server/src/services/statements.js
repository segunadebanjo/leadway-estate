import PDFDocument from 'pdfkit';
import { config } from '../config.js';
import { escapeHtml, sendEmail } from '../lib/messaging.js';
import { formatNaira } from '../lib/money.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { releaseSlot, takeSlot } from '../lib/throttle.js';
import { memberStatement } from '../routes/reports.js';

const GREEN = '#0f5132';
const MUTED = '#666666';
const LINE = '#dddddd';
const RED = '#b42318';

// The built-in PDF fonts have no naira sign, so the PDF writes "NGN".
const pdfMoney = (kobo) => formatNaira(kobo).replace('₦', 'NGN ').replace(/\s+/, ' ');
const plot = (n) => (n ? (/^plot\b/i.test(String(n).trim()) ? String(n).trim() : `Plot ${String(n).trim()}`) : '');

/** "5 Aug 2026" from "2026-08-05". */
function day(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, d));
}

/** "₦5,000.00 owed", "₦200.00 in credit" or "Nil". */
export function balanceText(kobo, money = formatNaira) {
  return kobo > 0 ? `${money(kobo)} owed` : kobo < 0 ? `${money(-kobo)} in credit` : 'Nil';
}

export function periodText(st) {
  if (!st.from && !st.to) return 'All dates';
  return `${st.from ? day(st.from) : 'Start'} to ${st.to ? day(st.to) : 'today'}`;
}

const todayLagos = () => new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(new Date());

/** The statement of account as an A4 landscape PDF, from memberStatement(). Resolves to a Buffer. */
export function statementPdf(st) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 40, info: { Title: `Statement of account ${st.user.membershipId}`, Author: `${config.estateName} Residents' Association` } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;
    const bottom = doc.page.height - 50;
    const u = st.user;

    // Header
    doc.font('Helvetica-Bold').fontSize(17).fillColor(GREEN).text(`${config.estateName} Residents' Association`, left, 40, { width: width * 0.65 });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(config.estateAddress, left, doc.y + 2, { width: width * 0.65 });
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#111111').text('Statement of account', left, 42, { width, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`Printed ${day(todayLagos())}`, left, 60, { width, align: 'right' });
    let y = Math.max(doc.y, 80) + 10;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1.5).strokeColor(GREEN).stroke();
    y += 14;

    // Member and summary
    const address = [plot(u.plotNumber), u.street].filter(Boolean).join(', ');
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#111111').text(`${u.firstName} ${u.lastName} (${u.membershipId})`, left, y, { width: width / 2 });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text([address, `Period: ${periodText(st)}`].filter(Boolean).join('\n'), left, doc.y + 2, { width: width / 2 });
    const summary = [
      ['Opening balance', balanceText(st.opening, pdfMoney)],
      ['Charges', pdfMoney(st.totals.debit)],
      ['Payments & credits', pdfMoney(st.totals.credit)],
      ['Closing balance', balanceText(st.closing, pdfMoney)],
    ];
    let sy = y;
    for (const [label, value] of summary) {
      const closing = label === 'Closing balance';
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(label, left + width / 2, sy, { width: width / 2 - 150, align: 'right' });
      doc.font('Helvetica-Bold').fontSize(closing ? 11 : 10).fillColor(closing ? (st.closing > 0 ? RED : GREEN) : '#111111').text(value, right - 140, sy, { width: 140, align: 'right' });
      sy += 16;
    }
    y = Math.max(doc.y, sy) + 14;

    // Table
    const cols = [
      { key: 'date', label: 'DATE', w: 72 },
      { key: 'type', label: 'TYPE', w: 72 },
      { key: 'description', label: 'DESCRIPTION', w: 0 },
      { key: 'ref', label: 'REFERENCE', w: 130 },
      { key: 'debit', label: 'CHARGES', w: 90, align: 'right' },
      { key: 'credit', label: 'PAYMENTS & CREDITS', w: 105, align: 'right' },
      { key: 'balance', label: 'BALANCE', w: 145, align: 'right' },
    ];
    cols[2].w = width - cols.reduce((s, c) => s + c.w, 0);
    const pad = 6;
    const cellText = (r, c) => {
      if (c.key === 'date') return day(r.date);
      if (c.key === 'debit' || c.key === 'credit') return r[c.key] ? pdfMoney(r[c.key]) : '';
      if (c.key === 'balance') return balanceText(r.balance, pdfMoney);
      return String(r[c.key] ?? '');
    };
    const drawRow = (cells, opts = {}) => {
      doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.head ? 8 : 9.5);
      const h = Math.max(20, ...cols.map((c, i) => doc.heightOfString(cells[i], { width: c.w - pad * 2 }) + 11));
      if (y + h > bottom) {
        doc.addPage();
        y = 40;
        if (!opts.head) drawHead();
        doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
      }
      if (opts.fill) doc.rect(left, y, width, h).fill(opts.fill);
      let x = left;
      cols.forEach((c, i) => {
        doc.fillColor(opts.color || '#111111').text(cells[i], x + pad, y + 6, { width: c.w - pad * 2, align: c.align || 'left' });
        x += c.w;
      });
      y += h;
      doc.moveTo(left, y).lineTo(right, y).lineWidth(opts.bold ? 1 : 0.5).strokeColor(opts.bold ? '#999999' : LINE).stroke();
    };
    const drawHead = () => drawRow(cols.map((c) => c.label), { head: true, fill: '#f4f6f5', color: MUTED });

    drawHead();
    drawRow(['', '', 'Opening balance', '', '', '', balanceText(st.opening, pdfMoney)]);
    for (const r of st.rows) drawRow(cols.map((c) => cellText(r, c)));
    drawRow(['', '', 'Totals for the period', '', pdfMoney(st.totals.debit), pdfMoney(st.totals.credit), balanceText(st.closing, pdfMoney)], { bold: true });

    // The footer fits in the page's bottom margin area above pdfkit's own limit.
    if (y + 28 > doc.page.height - 40) {
      doc.addPage();
      y = 26;
    }
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(`This statement was produced electronically. Questions about an entry? Contact the estate office. View it online: ${config.appUrl}/statement`, left, y + 12, { width, lineBreak: false });

    doc.end();
  });
}

/** The statement email with its PDF. If the PDF can't be made, the email goes without it. */
export async function statementEmail(st) {
  const u = st.user;
  const period = periodText(st);
  const text = [
    `Dear ${u.firstName},`,
    '',
    `Here is your statement of account (${period}).`,
    '',
    `Opening balance: ${balanceText(st.opening)}`,
    `Charges: ${formatNaira(st.totals.debit)}`,
    `Payments & credits: ${formatNaira(st.totals.credit)}`,
    `Closing balance: ${balanceText(st.closing)}`,
    '',
    'The full statement is attached as a PDF.',
    `View it online: ${config.appUrl}/statement`,
    '',
    `${config.estateName} Residents' Association`,
  ].join('\n');
  const row = (label, value, bold) => `<tr><td style="padding:4px 8px">${label}</td><td style="padding:4px 8px;text-align:right">${bold ? `<b>${value}</b>` : value}</td></tr>`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px">
<h2 style="color:#0f5132">${escapeHtml(config.estateName)} – Statement of account</h2>
<p>Dear ${escapeHtml(u.firstName)},</p>
<p>Here is your statement of account (${escapeHtml(period)}).</p>
<table style="border-collapse:collapse;width:100%;border:1px solid #ddd">${row('Opening balance', balanceText(st.opening))}${row('Charges', formatNaira(st.totals.debit))}${row('Payments &amp; credits', formatNaira(st.totals.credit))}${row('Closing balance', balanceText(st.closing), true)}</table>
<p>The full statement is attached as a PDF. You can also <a href="${config.appUrl}/statement">view it online</a>.</p>
<p style="color:#666">${escapeHtml(config.estateName)} Residents' Association</p></div>`;
  const mail = { to: u.email, subject: `Statement of account – ${u.firstName} ${u.lastName} (${u.membershipId})`, text, html };
  try {
    const content = await statementPdf(st);
    mail.attachments = [{ filename: `Statement-${u.membershipId}-${st.to || todayLagos()}.pdf`, content, contentType: 'application/pdf' }];
  } catch (err) {
    console.error(`[statement] PDF for ${u.membershipId}: ${err.message}`);
  }
  return mail;
}

/** Emails a statement from memberStatement() to the member's email on file. Returns { sent, to }. */
export async function emailStatement(st) {
  const mail = await statementEmail(st);
  return { sent: await sendEmail(mail), to: mail.to };
}

/**
 * The route handler body shared by members and admins: sends `userId`'s statement for the
 * period to their email on file, at most once a minute per sender, member and period.
 */
export async function sendStatementFor(req, userId, from, to) {
  if (from && to && from > to) throw new HttpError(400, 'The start date must be on or before the end date.');
  const st = await memberStatement(userId, from, to);
  if (!st.user.email) throw new HttpError(409, 'There is no email address on file for this member.');
  const slot = `statement:${userId}:${from || ''}:${to || ''}:${req.user.id}`;
  if (!takeSlot(slot)) throw new HttpError(429, 'This statement was just sent. Please wait a minute before sending it again.');
  const r = await emailStatement(st);
  if (!r.sent) {
    releaseSlot(slot);
    throw new HttpError(502, 'The email could not be sent. Check the email settings, or try again later.');
  }
  await audit(req, 'statement.email', 'User', userId, { membershipId: st.user.membershipId, from: from || null, to: to || null, to_email: r.to });
  return { to: r.to };
}
