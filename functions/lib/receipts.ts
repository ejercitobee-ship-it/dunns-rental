import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import type { Env } from './session';
import { getSetting, ensureTenantFolder, ensurePropertyExpensesFolder, ensureRealtorFolder, uploadToDrive, deleteDriveFile } from './google';
import { sendEmail } from './email';
import { sendPushToTenant } from './push';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** A short, human-ish receipt number, stable for a given payment. */
export function receiptNumber(paymentId: string, month: number, year: number): string {
  const mm = String(month).padStart(2, '0');
  const suffix = paymentId.replace(/-/g, '').slice(0, 6).toUpperCase();
  return `R-${year}${mm}-${suffix}`;
}

/** "July 2026" for a 1..12 month and a year. Blank month/year degrade gracefully. */
/**
 * When one payment covers both rent and a late fee, the dollars on each side.
 * Null for a payment that is only rent or only a late fee, so those keep their
 * own wording.
 */
export function splitRentAndLateFee(
  allocs: { amount: number; type: string }[],
): { rent: number; lateFee: number } | null {
  const lateFee = allocs.filter(a => a.type === 'late_fee').reduce((n, a) => n + a.amount, 0);
  const rent = allocs.filter(a => a.type !== 'late_fee').reduce((n, a) => n + a.amount, 0);
  if (lateFee <= 0 || rent <= 0) return null;
  return { rent: Math.round(rent * 100) / 100, lateFee: Math.round(lateFee * 100) / 100 };
}

export function periodLabel(month: number, year: number): string {
  const name = MONTHS[month - 1];
  return [name, year || ''].filter(Boolean).join(' ');
}

function money(amount: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount || 0);
}

function prettyMethod(method: string | null | undefined): string {
  if (!method) return 'Not specified';
  return method.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** "2026-07-01" -> "July 1, 2026"; leaves anything unexpected as-is. */
function prettyDate(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) return dateStr;
  return `${MONTHS[Number(m[2]) - 1] ?? ''} ${Number(m[3])}, ${m[1]}`.trim();
}

export interface ReceiptEmailData {
  companyName: string;
  contact: string;
  receiptNumber: string;
  firstName: string;
  tenantName: string;
  tenantNumber?: string;
  location: string;
  period: string;
  amount: string;
  method: string;
  datePaid: string;
  /** Optional notes to show on the email receipt. */
  notes?: string;
  /** Override the heading, e.g. "Rent credit" instead of "Rent receipt". */
  heading?: string;
  /** Override the badge label, e.g. "CREDIT" instead of "PAID". */
  badgeLabel?: string;
  /** Override the amount label, e.g. "CREDIT AMOUNT" instead of "AMOUNT PAID". */
  amountLabel?: string;
  /** Override the confirmation text shown to the tenant. */
  confirmationText?: string;
  /** Per-period split shown when one payment covers several months. */
  breakdown?: { label: string; amount: string }[];
  /** Label for the period row, e.g. "Late fee for" instead of "Rent period". */
  periodFieldLabel?: string;
}

/** A branded, receipt-styled HTML email (inline styles, table layout for email clients). */
export function receiptEmailHtml(d: ReceiptEmailData): string {
  const row = (label: string, value: string) =>
    `<tr><td style="padding:7px 0;color:#75726b;font-size:13px;">${label}</td>` +
    `<td style="padding:7px 0;text-align:right;font-size:13px;color:#1c1a17;font-weight:500;">${value || '—'}</td></tr>`;
  return `
<div style="background:#f4f5f3;padding:24px 12px;font-family:Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">${d.companyName}</div>
        ${d.contact ? `<div style="font-size:12px;color:#8a887f;margin-top:6px;">${d.contact}</div>` : ''}
      </td></tr>
      <tr><td style="padding:24px 32px 4px;">
        <div style="font-size:16px;font-weight:bold;color:#1c1a17;">${d.heading || 'Rent receipt'}</div>
        <div style="font-size:12px;color:#8a887f;margin-top:4px;">No. ${d.receiptNumber}${d.datePaid ? ` &nbsp;&middot;&nbsp; ${d.datePaid}` : ''}</div>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:16px 0 4px;">${(d.confirmationText || `Hi ${d.firstName}, we've received your rent payment${d.period ? ` for ${d.period}` : ''}. Thank you.`).replace(/\n/g, '<br>')}</p>
      </td></tr>
      <tr><td style="padding:8px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${row('Received from', d.tenantName)}
          ${d.tenantNumber ? row('Tenant ID', d.tenantNumber) : ''}
          ${row('Property', d.location)}
          ${row(d.periodFieldLabel || 'Rent period', d.period)}
          ${row('Payment method', d.method)}
          ${d.notes ? `<tr><td colspan="2" style="padding:10px 0 2px;"><div style="color:#75726b;font-size:13px;">Notes</div><div style="margin-top:4px;color:#1c1a17;font-size:13px;font-weight:500;line-height:1.5;">${d.notes.replace(/\n/g, '<br>')}</div></td></tr>` : ''}
          ${d.breakdown && d.breakdown.length > 1 ? `<tr><td colspan="2" style="padding:12px 0 2px;"><div style="color:#75726b;font-size:13px;">Applied to</div></td></tr>` + d.breakdown.map(b => `<tr><td style="padding:4px 0;color:#1c1a17;font-size:13px;">${b.label}</td><td style="padding:4px 0;text-align:right;font-size:13px;color:#1c1a17;font-weight:500;">${b.amount}</td></tr>`).join('') : ''}
        </table>
      </td></tr>
      <tr><td style="padding:16px 32px 4px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f4;border:1px solid #e7e5dd;border-radius:8px;"><tr>
          <td style="padding:16px 18px;">
            <div style="font-size:11px;letter-spacing:0.08em;color:#8a887f;font-weight:bold;">${d.amountLabel || 'AMOUNT PAID'}</div>
            <div style="font-size:22px;font-weight:bold;color:#1c1a17;margin-top:2px;">${d.amount}</div>
          </td>
          <td style="padding:16px 18px;text-align:right;font-size:16px;font-weight:bold;color:#2b7a59;">${d.badgeLabel || 'PAID'}</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:16px 32px 24px;">
        <p style="font-size:13px;color:#75726b;line-height:1.6;margin:0;">You can view and download this receipt anytime in your tenant portal, under <strong>Payments</strong>.</p>
      </td></tr>
      <tr><td style="padding:14px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        ${d.companyName}${d.contact ? ` &nbsp;&middot;&nbsp; ${d.contact}` : ''}
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();
}

/** Plain-text fallback for the receipt email. */
export function receiptEmailText(d: ReceiptEmailData): string {
  const heading = d.heading || 'Rent receipt';
  const badge = d.badgeLabel || 'PAID';
  const amtLabel = d.amountLabel || 'Amount paid';
  const lines = [
    `${d.companyName} — ${heading}`,
    `No. ${d.receiptNumber}${d.datePaid ? ` · ${d.datePaid}` : ''}`,
    '',
    d.confirmationText || `Hi ${d.firstName}, we've received your rent payment${d.period ? ` for ${d.period}` : ''}. Thank you.`,
    '',
    `Received from: ${d.tenantName}`,
    ...(d.tenantNumber ? [`Tenant ID: ${d.tenantNumber}`] : []),
    `Property: ${d.location}`,
    `${d.periodFieldLabel || 'Rent period'}: ${d.period}`,
    `Payment method: ${d.method}`,
  ];
  if (d.notes) lines.push(`Notes: ${d.notes}`);
  if (d.breakdown && d.breakdown.length > 1) {
    lines.push('', 'Applied to:');
    for (const b of d.breakdown) lines.push(`  ${b.label}: ${b.amount}`);
  }
  lines.push('', `${amtLabel}: ${d.amount} (${badge})`);
  lines.push('', 'You can view and download this receipt anytime in your tenant portal, under Payments.');
  return lines.join('\n');
}

export interface ReceiptData {
  receiptNumber: string;
  datePaid: string;
  company: { name: string; lines: string[] };
  tenantName: string;
  tenantNumber?: string;
  location: string;
  period: string;
  amount: string;
  method: string;
  /** Heading, e.g. "RENT RECEIPT" (default) or "MOVE-IN FEE RECEIPT". */
  title?: string;
  /** Label for the period row, e.g. "For rent period" (default) or "Payment for". */
  periodFieldLabel?: string;
  /** Optional notes to display on the receipt (e.g. credit reason). */
  notes?: string;
  /** Badge label shown in the green box, e.g. "PAID" (default) or "CREDIT". */
  badgeLabel?: string;
  /** Label for the amount row, e.g. "AMOUNT PAID" (default) or "CREDIT AMOUNT". */
  amountLabel?: string;
  /**
   * How the total was split across periods, shown as an "Applied to" list when
   * one payment covers more than one month (or a month plus a late fee).
   */
  breakdown?: { label: string; amount: string }[];
}

/** Strip characters that WinAnsi (Helvetica) cannot encode. */
const UNSAFE_RE = new RegExp(
  // Intentional: strip control and invisible characters from text.
  // eslint-disable-next-line no-control-regex
  '[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202F\uFEFF]', 'g',
);
function safeText(s: string): string {
  return s.replace(UNSAFE_RE, '');
}

/**
 * Greedy word-wrap so a long value (notes, a full address) fits the page width
 * instead of running off the right edge. A single token wider than maxWidth is
 * hard-broken character by character so nothing is ever clipped.
 */
function wrapText(s: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['—'];
  const out: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) { line = candidate; continue; }
    if (line) out.push(line);
    if (font.widthOfTextAtSize(word, size) <= maxWidth) { line = word; continue; }
    let chunk = '';
    for (const ch of word) {
      if (font.widthOfTextAtSize(chunk + ch, size) <= maxWidth) { chunk += ch; }
      else { if (chunk) out.push(chunk); chunk = ch; }
    }
    line = chunk;
  }
  if (line) out.push(line);
  return out;
}

/**
 * Lay out a one-page rent receipt as a PDF. Pure (no I/O): standard Helvetica
 * so no fontkit is needed in the Workers runtime.
 */
export async function buildReceiptPdf(data: ReceiptData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]); // US Letter
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.11, 0.1, 0.09);
  const muted = rgb(0.46, 0.45, 0.42);
  const line = rgb(0.85, 0.84, 0.8);
  const green = rgb(0.17, 0.48, 0.35);

  const left = 56;
  const right = 556;
  let y = 740;

  const text = (s: string, x: number, yy: number, size: number, f = font, color = ink) =>
    page.drawText(safeText(s), { x, y: yy, size, font: f, color });

  // Company header
  text(data.company.name, left, y, 20, bold);
  y -= 20;
  for (const l of data.company.lines) {
    if (!l) continue;
    text(l, left, y, 10, font, muted);
    y -= 14;
  }

  // Title + receipt meta (right aligned-ish)
  const heading = safeText((data.title || 'RENT RECEIPT').toUpperCase());
  text(heading, right - bold.widthOfTextAtSize(heading, 16), 740, 16, bold);
  const receiptNo = safeText(`No. ${data.receiptNumber}`);
  text(receiptNo, right - font.widthOfTextAtSize(receiptNo, 10), 722, 10, font, muted);
  const dateLine = safeText(`Date paid: ${data.datePaid}`);
  text(dateLine, right - font.widthOfTextAtSize(dateLine, 10), 708, 10, font, muted);

  y -= 8;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: line });
  y -= 34;

  // Field rows. Values wrap to the page width and the row grows to fit, so a
  // long note reads in full instead of running off the edge. Very long values
  // are capped so a single receipt still fits on one page.
  const field = (label: string, value: string, maxLines = 24) => {
    text(label.toUpperCase(), left, y, 9, bold, muted);
    const normalized = (value || '—').replace(/[\r\n]+/g, ' ');
    const wrapped = wrapText(normalized, font, 13, right - left);
    const lines = wrapped.length > maxLines
      ? [...wrapped.slice(0, maxLines - 1), `${wrapped[maxLines - 1]}…`]
      : wrapped;
    lines.forEach((ln, i) => text(ln, left, y - 16 - i * 16, 13, font, ink));
    y -= 16 * lines.length + 28;
  };
  field('Received from', data.tenantName);
  if (data.tenantNumber) field('Tenant ID', data.tenantNumber);
  field('Property', data.location);
  field(data.periodFieldLabel || 'For rent period', data.period);
  field('Payment method', data.method);
  if (data.notes) field('Notes', data.notes);

  // "Applied to" breakdown: when one payment covers several periods, list each
  // period and the amount put toward it, with the amount aligned to the right.
  if (data.breakdown && data.breakdown.length > 1) {
    text('APPLIED TO', left, y, 9, bold, muted);
    y -= 20;
    for (const b of data.breakdown) {
      text(b.label, left, y, 12, font, ink);
      const amt = safeText(b.amount);
      text(amt, right - font.widthOfTextAtSize(amt, 12), y, 12, font, ink);
      y -= 18;
    }
    y -= 14;
  }

  // Amount box
  y -= 6;
  const boxTop = y;
  const boxH = 56;
  page.drawRectangle({
    x: left, y: boxTop - boxH, width: right - left, height: boxH,
    color: rgb(0.96, 0.965, 0.955), borderColor: line, borderWidth: 1,
  });
  const amtLabel = (data.amountLabel || 'AMOUNT PAID').toUpperCase();
  text(amtLabel, left + 18, boxTop - 22, 9, bold, muted);
  text(data.amount, left + 18, boxTop - 44, 22, bold, ink);
  const badge = safeText((data.badgeLabel || 'PAID').toUpperCase());
  text(badge, right - 18 - bold.widthOfTextAtSize(badge, 22), boxTop - 40, 22, bold, green);

  // Footer
  text('Thank you for your payment.', left, 96, 11, font, muted);
  text(
    'This receipt was generated automatically by the property management system.',
    left, 78, 9, font, muted
  );

  return pdf.save();
}

export interface CompanySettings {
  companyName: string;
  address: string;
  city: string;
  state: string;
  zipCode: string;
  phone: string;
  email: string;
}

const COMPANY_DEFAULTS: CompanySettings = {
  companyName: 'MH Dunn Property',
  address: '', city: '', state: '', zipCode: '', phone: '', email: 'info@mhdunnproperty.net',
};

/** The company identity from app_settings, for receipts, invites, and emails. */
export async function companySettings(env: Env): Promise<CompanySettings> {
  const raw = await getSetting(env, 'company');
  if (!raw) return COMPANY_DEFAULTS;
  try {
    return { ...COMPANY_DEFAULTS, ...(JSON.parse(raw) as Partial<CompanySettings>) };
  } catch {
    return COMPANY_DEFAULTS;
  }
}

interface PaymentJoin {
  id: string;
  amount: number;
  month: number;
  year: number;
  paid_date: string | null;
  received_date: string | null;
  payment_method: string | null;
  status: string;
  paid_by_tenant_id: string | null;
  lease_id: string | null;
  property_id: string | null;
  unit_number: string | null;
  property_name: string | null;
  property_address: string | null;
  property_city: string | null;
  property_state: string | null;
  property_zip: string | null;
  receipt_document_id: string | null;
  type: string | null;
  credit_reason: string | null;
  notes: string | null;
}

interface TenantRow {
  id: string;
  tenant_number: string | null;
  first_name: string;
  last_name: string;
  email: string | null;
}

/**
 * Generate the receipt for a PAID payment: build the PDF, file it in the
 * tenant's Drive folder, record it as a document, link it to the payment, and
 * best-effort email the tenant. Returns the document id, or null when there is
 * nothing to receipt (not paid, no lease, or no tenant to file it under).
 *
 * Best-effort by contract: callers wrap it so a Drive/PDF/email failure never
 * affects recording the payment.
 */
interface MoveInLeaseRow {
  id: string;
  security_deposit: number | null;
  move_in_fee_paid_date: string | null;
  move_in_fee_method: string | null;
  move_in_fee_receipt_document_id: string | null;
  property_id: string | null;
  unit_number: string | null;
  property_name: string | null;
  property_address: string | null;
  property_city: string | null;
  property_state: string | null;
  property_zip: string | null;
}

/**
 * Generate the receipt for a paid MOVE-IN FEE on a lease: build the PDF, file it
 * in the tenant's Drive folder, record it as a document, link it on the lease,
 * and best-effort email the tenant. Returns the document id, or null when there
 * is nothing to receipt. Best-effort by contract, like generateReceipt.
 */
export async function generateMoveInFeeReceipt(env: Env, leaseId: string, uploadedBy?: string): Promise<string | null> {
  const l = await env.DB.prepare(
    `SELECT l.id, l.security_deposit, l.move_in_fee_paid_date, l.move_in_fee_method,
            l.move_in_fee_receipt_document_id, l.property_id AS property_id,
            u.unit_number AS unit_number,
            pr.name AS property_name, pr.address AS property_address,
            pr.city AS property_city, pr.state AS property_state, pr.zip_code AS property_zip
       FROM leases l
       LEFT JOIN units u ON u.id = l.unit_id
       LEFT JOIN properties pr ON pr.id = l.property_id
      WHERE l.id = ?`
  ).bind(leaseId).first<MoveInLeaseRow>();
  if (!l) return null;

  const tenant = await env.DB.prepare(
    `SELECT t.id, t.tenant_number, t.first_name, t.last_name, t.email
       FROM tenants t JOIN lease_tenants lt ON lt.tenant_id = t.id
      WHERE lt.lease_id = ? ORDER BY t.last_name, t.first_name LIMIT 1`
  ).bind(leaseId).first<TenantRow>();
  if (!tenant) return null;

  const company = await companySettings(env);
  const tenantName = `${tenant.first_name} ${tenant.last_name}`.trim();
  const cityStateZip = [
    [l.property_city, l.property_state].filter(Boolean).join(', '),
    l.property_zip,
  ].filter(Boolean).join(' ');
  const fullAddress = [l.property_address, cityStateZip].filter(Boolean).join(', ');
  const location = [
    fullAddress || l.property_name,
    l.unit_number ? `Unit ${l.unit_number}` : null,
  ].filter(Boolean).join(' · ') || '—';
  const datePaid = l.move_in_fee_paid_date ? prettyDate(l.move_in_fee_paid_date) : '';
  const rNumber = `MIF-${leaseId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

  const pdfBytes = await buildReceiptPdf({
    receiptNumber: rNumber,
    datePaid,
    title: 'Move-In Fee Receipt',
    periodFieldLabel: 'Payment for',
    company: {
      name: company.companyName,
      lines: [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join('  ·  '),
      ],
    },
    tenantName,
    tenantNumber: tenant.tenant_number ?? undefined,
    location,
    period: 'One-time move-in fee (non-refundable)',
    amount: money(l.security_deposit || 0),
    method: prettyMethod(l.move_in_fee_method),
  });

  const name = `Move-in fee receipt - ${tenantName || leaseId.slice(0, 6)}.pdf`;
  const folderId = await ensureTenantFolder(env, tenant.id);
  const { id: driveId } = await uploadToDrive(
    env, folderId, name, 'application/pdf', new Blob([pdfBytes], { type: 'application/pdf' })
  );

  const docId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO documents (id, name, drive_file_id, content_type, size, property_id, tenant_id, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(docId, name, driveId, 'application/pdf', pdfBytes.length, l.property_id, tenant.id, uploadedBy ?? null),
    env.DB.prepare('UPDATE leases SET move_in_fee_receipt_document_id = ? WHERE id = ?').bind(docId, leaseId),
  ]);

  // Replace an older move-in fee receipt if regenerating.
  if (l.move_in_fee_receipt_document_id && l.move_in_fee_receipt_document_id !== docId) {
    try {
      const old = await env.DB.prepare('SELECT drive_file_id FROM documents WHERE id = ?')
        .bind(l.move_in_fee_receipt_document_id).first<{ drive_file_id: string | null }>();
      if (old?.drive_file_id) await deleteDriveFile(env, old.drive_file_id);
      await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(l.move_in_fee_receipt_document_id).run();
    } catch { /* leave the old copy if cleanup fails */ }
  }

  if (tenant.email) {
    try {
      await sendEmail(env, {
        to: tenant.email,
        subject: `Your move-in fee receipt — ${company.companyName}`,
        html: receiptEmailHtml({
          companyName: company.companyName,
          contact: [company.address, [company.city, company.state, company.zipCode].filter(Boolean).join(', '), [company.phone, company.email].filter(Boolean).join(' · ')].filter(Boolean).join(' · '),
          receiptNumber: rNumber, firstName: tenant.first_name, tenantName, tenantNumber: tenant.tenant_number ?? undefined, location,
          period: 'Move-in fee', amount: money(l.security_deposit || 0), method: prettyMethod(l.move_in_fee_method), datePaid,
        }),
        text: receiptEmailText({
          companyName: company.companyName, contact: '', receiptNumber: rNumber, firstName: tenant.first_name,
          tenantName, tenantNumber: tenant.tenant_number ?? undefined, location, period: 'Move-in fee', amount: money(l.security_deposit || 0), method: prettyMethod(l.move_in_fee_method), datePaid,
        }),
      });
    } catch { /* best-effort */ }
  }

  return docId;
}

export async function generateReceipt(env: Env, paymentId: string, uploadedBy?: string): Promise<string | null> {
  const p = await env.DB.prepare(
    `SELECT rp.id, rp.amount, rp.month, rp.year, rp.paid_date, rp.received_date,
            rp.payment_method, rp.status, rp.paid_by_tenant_id, rp.lease_id,
            rp.receipt_document_id, rp.type, rp.credit_reason, rp.notes,
            l.property_id AS property_id, u.unit_number AS unit_number,
            pr.name AS property_name, pr.address AS property_address,
            pr.city AS property_city, pr.state AS property_state, pr.zip_code AS property_zip
       FROM rent_payments rp
       LEFT JOIN leases l ON l.id = rp.lease_id
       LEFT JOIN units u ON u.id = l.unit_id
       LEFT JOIN properties pr ON pr.id = l.property_id
      WHERE rp.id = ?`
  ).bind(paymentId).first<PaymentJoin>();
  if (!p || p.status !== 'paid' || !p.lease_id) return null;

  const isCredit = p.type === 'credit';

  // The tenant to file under: the recorded payer if there is one, else the
  // lease's first occupant. No tenant means nowhere to file it — skip.
  let tenant: TenantRow | null = null;
  if (p.paid_by_tenant_id) {
    tenant = await env.DB.prepare('SELECT id, tenant_number, first_name, last_name, email FROM tenants WHERE id = ?')
      .bind(p.paid_by_tenant_id).first<TenantRow>();
  }
  if (!tenant) {
    tenant = await env.DB.prepare(
      `SELECT t.id, t.tenant_number, t.first_name, t.last_name, t.email
         FROM tenants t JOIN lease_tenants lt ON lt.tenant_id = t.id
        WHERE lt.lease_id = ? ORDER BY t.last_name, t.first_name LIMIT 1`
    ).bind(p.lease_id).first<TenantRow>();
  }
  if (!tenant) return null;

  const company = await companySettings(env);
  const tenantName = `${tenant.first_name} ${tenant.last_name}`.trim();
  const period = periodLabel(p.month, p.year);
  // The Property line: the complete street address (falling back to the
  // property's name if no address is on file), plus the unit.
  const cityStateZip = [
    [p.property_city, p.property_state].filter(Boolean).join(', '),
    p.property_zip,
  ].filter(Boolean).join(' ');
  const fullAddress = [p.property_address, cityStateZip].filter(Boolean).join(', ');
  const location = [
    fullAddress || p.property_name,
    p.unit_number ? `Unit ${p.unit_number}` : null,
  ].filter(Boolean).join(' · ') || '—';
  const rawDatePaid = p.paid_date || p.received_date || '';
  const datePaid = rawDatePaid ? prettyDate(rawDatePaid) : '';
  const rNumber = receiptNumber(p.id, p.month, p.year);

  // Build a human-readable notes string for credits: combine the reason label
  // with any freeform notes the user entered.
  const creditReasonLabels: Record<string, string> = {
    proration: 'Move-in proration',
    maintenance: 'Repair/Maintenance reimbursement',
    other: 'Other',
  };
  const noteParts: string[] = [];
  if (isCredit && p.credit_reason) noteParts.push(creditReasonLabels[p.credit_reason] || p.credit_reason);
  if (p.notes) noteParts.push(p.notes);
  const receiptNotes = noteParts.length > 0 ? noteParts.join(': ') : undefined;

  // When one payment was split across several periods (multi-month rent, or a
  // month plus a late fee), show the per-period breakdown and summarize the
  // rent-period line as the span covered. A single-period payment is unchanged.
  const allocRes = await env.DB.prepare(
    'SELECT month, year, amount, type FROM payment_allocations WHERE payment_id = ? ORDER BY year, month, type'
  ).bind(p.id).all<{ month: number; year: number; amount: number; type: string }>();
  const allocs = allocRes.results || [];
  // A payment applied only to late fees is a late fee receipt, not a rent receipt.
  const isLateFee = !isCredit && allocs.length > 0 && allocs.every(a => a.type === 'late_fee');
  // Rent and a late fee paid together (the late fee ticked in Record Payment).
  const split = splitRentAndLateFee(allocs);
  const isMixed = !isCredit && split !== null;
  let breakdown: { label: string; amount: string }[] | undefined;
  let periodDisplay = period;
  if (allocs.length > 1) {
    breakdown = allocs.map(a => ({
      label: a.type === 'late_fee' ? `Late fee (${periodLabel(a.month, a.year)})` : periodLabel(a.month, a.year),
      amount: money(a.amount),
    }));
    const rentAllocs = allocs.filter(a => a.type !== 'late_fee');
    const span = (rentAllocs.length ? rentAllocs : allocs)
      .map(a => ({ k: a.year * 12 + a.month, m: a.month, y: a.year }))
      .sort((x, z) => x.k - z.k);
    const first = span[0];
    const last = span[span.length - 1];
    periodDisplay = first.k === last.k
      ? periodLabel(first.m, first.y)
      : `${periodLabel(first.m, first.y)} to ${periodLabel(last.m, last.y)}`;
  }

  const pdfBytes = await buildReceiptPdf({
    receiptNumber: rNumber,
    datePaid,
    title: isCredit ? 'RENT CREDIT' : isLateFee ? 'LATE FEE RECEIPT' : isMixed ? 'RENT AND LATE FEE RECEIPT' : undefined,
    periodFieldLabel: isLateFee ? 'Late fee for' : undefined,
    badgeLabel: isCredit ? 'CREDIT' : undefined,
    amountLabel: isCredit ? 'CREDIT AMOUNT' : undefined,
    company: {
      name: company.companyName,
      lines: [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join('  ·  '),
      ],
    },
    tenantName,
    tenantNumber: tenant.tenant_number ?? undefined,
    location,
    period: periodDisplay,
    amount: money(p.amount),
    method: isCredit ? 'Credit' : prettyMethod(p.payment_method),
    notes: receiptNotes,
    breakdown,
  });

  const name = isCredit
    ? `Rent credit - ${period || p.id.slice(0, 6)}.pdf`
    : isLateFee
      ? `Late fee receipt - ${period || p.id.slice(0, 6)}.pdf`
      : isMixed
        ? `Rent and late fee receipt - ${period || p.id.slice(0, 6)}.pdf`
        : `Rent receipt - ${period || p.id.slice(0, 6)}.pdf`;
  const folderId = await ensureTenantFolder(env, tenant.id);
  const { id: driveId } = await uploadToDrive(
    env, folderId, name, 'application/pdf', new Blob([pdfBytes], { type: 'application/pdf' })
  );

  const docId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO documents (id, name, drive_file_id, content_type, size, property_id, tenant_id, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(docId, name, driveId, 'application/pdf', pdfBytes.length, p.property_id, tenant.id, uploadedBy ?? null),
    env.DB.prepare('UPDATE rent_payments SET receipt_document_id = ? WHERE id = ?').bind(docId, paymentId),
  ]);

  // Regenerating replaces the receipt: remove the old one so duplicates do not
  // pile up in Drive. Best-effort — the new receipt is already the linked one.
  if (p.receipt_document_id && p.receipt_document_id !== docId) {
    try {
      const old = await env.DB.prepare('SELECT drive_file_id FROM documents WHERE id = ?')
        .bind(p.receipt_document_id).first<{ drive_file_id: string | null }>();
      if (old?.drive_file_id) await deleteDriveFile(env, old.drive_file_id);
      await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(p.receipt_document_id).run();
    } catch {
      // Leave the old copy if cleanup fails; the Documents list hides it by name.
    }
  }

  if (tenant.email) {
    try {
      const confirmationText = isCredit
        ? `Hi ${tenant.first_name},\n\nA rent credit of ${money(p.amount)} has been applied to your account${periodDisplay ? ` for ${periodDisplay}` : ''}. You can view the details in your tenant portal under Payments. If you have any questions, please don't hesitate to reach out.\n\nThank you!`
        : isLateFee
          ? `Hi ${tenant.first_name},\n\nWe have received your ${money(p.amount)} late fee payment${periodDisplay ? ` for ${periodDisplay}` : ''}. Thank you for taking care of this. This payment was applied to the late fee only and does not change your rent balance.\n\nYour receipt is available in your tenant portal under Payments.\n\nThank you!`
        : isMixed && split
          ? `Hi ${tenant.first_name},\n\nWe have received your ${money(p.amount)} payment: ${money(split.rent)} for rent${periodDisplay ? ` (${periodDisplay})` : ''} and ${money(split.lateFee)} for the late fee. Thank you for taking care of both.\n\nYour receipt is available in your tenant portal under Payments.\n\nThank you!`
        : `Hi ${tenant.first_name},\n\nWe have received your ${money(p.amount)} rent payment${periodDisplay ? ` for ${periodDisplay}` : ''}. Thank you for your prompt payment and for being a valued tenant. We truly appreciate having you as part of our property community.\n\nYour receipt is available in your tenant portal under Payments.\n\nThank you!`;
      const emailData: ReceiptEmailData = {
        companyName: company.companyName,
        contact: [
          company.address,
          [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
          [company.phone, company.email].filter(Boolean).join(' · '),
        ].filter(Boolean).join(' · '),
        receiptNumber: rNumber,
        firstName: tenant.first_name,
        tenantName,
        tenantNumber: tenant.tenant_number ?? undefined,
        location,
        period: periodDisplay,
        amount: money(p.amount),
        method: isCredit ? 'Credit' : prettyMethod(p.payment_method),
        datePaid,
        notes: receiptNotes,
        heading: isCredit ? 'Rent credit' : isLateFee ? 'Late fee receipt' : isMixed ? 'Rent and late fee receipt' : undefined,
        periodFieldLabel: isLateFee ? 'Late fee for' : undefined,
        badgeLabel: isCredit ? 'CREDIT' : undefined,
        amountLabel: isCredit ? 'CREDIT AMOUNT' : undefined,
        confirmationText,
        breakdown,
      };
      const subjectKind = isCredit ? 'rent credit' : isLateFee ? 'late fee receipt' : isMixed ? 'rent and late fee receipt' : 'rent receipt';
      await sendEmail(env, {
        to: tenant.email,
        subject: `Your ${subjectKind}${periodDisplay ? ` for ${periodDisplay}` : ''} from ${company.companyName}`,
        html: receiptEmailHtml(emailData),
        text: receiptEmailText(emailData),
      });
    } catch {
      // Best-effort: the receipt is already filed regardless of email.
    }
  }

  // Push notification to every occupant on the lease so all housemates know the
  // payment landed, not just the payer. Best-effort, never blocks the receipt.
  try {
    const pushTitle = isCredit
      ? `Rent credit applied${periodDisplay ? ` for ${periodDisplay}` : ''}`
      : isLateFee
        ? `Late fee payment received${periodDisplay ? ` for ${periodDisplay}` : ''}`
        : `Payment received${periodDisplay ? ` for ${periodDisplay}` : ''}`;
    const pushBody = isCredit
      ? `A ${money(p.amount)} credit has been applied to your account.`
      : isLateFee
        ? `We have received your ${money(p.amount)} late fee payment. Thank you!`
        : isMixed && split
          ? `We have received your ${money(p.amount)} payment: ${money(split.rent)} rent and ${money(split.lateFee)} late fee. Thank you!`
          : `We have received your ${money(p.amount)} payment. Thank you for your prompt payment!`;
    const occupants = await env.DB.prepare(
      'SELECT tenant_id FROM lease_tenants WHERE lease_id = ?'
    ).bind(p.lease_id).all<{ tenant_id: string }>();
    for (const occ of (occupants.results || [])) {
      await sendPushToTenant(env, occ.tenant_id, {
        title: pushTitle,
        body: pushBody,
        url: '/portal/payments',
      });
    }
  } catch {
    // Push is best-effort.
  }

  return docId;
}

// ---------------------------------------------------------------------------
// Vendor payment confirmation
// ---------------------------------------------------------------------------

interface MaintenancePayJoin {
  id: string;
  title: string;
  cost: number;
  paid_at: string | null;
  property_id: string | null;
  unit_id: string | null;
  assigned_handyman_id: string | null;
  vendor: string | null;
  receipt_document_id: string | null;
  property_name: string | null;
  property_address: string | null;
  property_city: string | null;
  property_state: string | null;
  property_zip: string | null;
  unit_number: string | null;
}

interface HandymanRow {
  name: string;
  email: string | null;
  company_name: string | null;
}

function vendorConfirmationEmailHtml(d: {
  companyName: string;
  contact: string;
  refNumber: string;
  vendorName: string;
  service: string;
  property: string;
  amount: string;
  datePaid: string;
}): string {
  const row = (label: string, value: string) =>
    `<tr><td style="padding:7px 0;color:#75726b;font-size:13px;">${label}</td>` +
    `<td style="padding:7px 0;text-align:right;font-size:13px;color:#1c1a17;font-weight:500;">${value || '—'}</td></tr>`;
  return `
<div style="background:#f4f5f3;padding:24px 12px;font-family:Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">${d.companyName}</div>
        ${d.contact ? `<div style="font-size:12px;color:#8a887f;margin-top:6px;">${d.contact}</div>` : ''}
      </td></tr>
      <tr><td style="padding:24px 32px 4px;">
        <div style="font-size:16px;font-weight:bold;color:#1c1a17;">Payment confirmation</div>
        <div style="font-size:12px;color:#8a887f;margin-top:4px;">Ref. ${d.refNumber}${d.datePaid ? ` &nbsp;&middot;&nbsp; ${d.datePaid}` : ''}</div>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:16px 0 4px;">Hi ${d.vendorName},<br><br>This confirms that your payment of ${d.amount} has been processed for the service described below. Thank you for your work.</p>
      </td></tr>
      <tr><td style="padding:8px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${row('Paid to', d.vendorName)}
          ${row('Service', d.service)}
          ${row('Property', d.property)}
        </table>
      </td></tr>
      <tr><td style="padding:16px 32px 4px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f4;border:1px solid #e7e5dd;border-radius:8px;"><tr>
          <td style="padding:16px 18px;">
            <div style="font-size:11px;letter-spacing:0.08em;color:#8a887f;font-weight:bold;">AMOUNT PAID</div>
            <div style="font-size:22px;font-weight:bold;color:#1c1a17;margin-top:2px;">${d.amount}</div>
          </td>
          <td style="padding:16px 18px;text-align:right;font-size:16px;font-weight:bold;color:#2b7a59;">PAID</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:16px 32px 24px;">
        <p style="font-size:13px;color:#75726b;line-height:1.6;margin:0;">Please retain this confirmation for your records. If you have any questions, feel free to reach out.</p>
      </td></tr>
      <tr><td style="padding:14px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        ${d.companyName}${d.contact ? ` &nbsp;&middot;&nbsp; ${d.contact}` : ''}
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();
}

function vendorConfirmationEmailText(d: {
  companyName: string;
  vendorName: string;
  service: string;
  property: string;
  amount: string;
  datePaid: string;
  refNumber: string;
}): string {
  return [
    `${d.companyName} — Payment confirmation`,
    `Ref. ${d.refNumber}${d.datePaid ? ` · ${d.datePaid}` : ''}`,
    '',
    `Hi ${d.vendorName},`,
    '',
    `This confirms that your payment of ${d.amount} has been processed for the service described below. Thank you for your work.`,
    '',
    `Paid to: ${d.vendorName}`,
    `Service: ${d.service}`,
    `Property: ${d.property}`,
    `Amount paid: ${d.amount} (PAID)`,
    '',
    'Please retain this confirmation for your records.',
  ].join('\n');
}

/**
 * Generate a payment confirmation when a vendor/handyman is paid for a
 * maintenance request: build the PDF, file it in the property's Expenses
 * folder on Drive, record it as a document, link it on the maintenance
 * request, and best-effort email the handyman.
 */
export async function generateVendorPaymentConfirmation(
  env: Env,
  requestId: string,
  uploadedBy?: string,
): Promise<string | null> {
  const r = await env.DB.prepare(
    `SELECT mr.id, mr.title, mr.cost, mr.paid_at, mr.property_id, mr.unit_id,
            mr.assigned_handyman_id, mr.vendor, mr.receipt_document_id,
            pr.name AS property_name, pr.address AS property_address,
            pr.city AS property_city, pr.state AS property_state, pr.zip_code AS property_zip,
            u.unit_number AS unit_number
       FROM maintenance_requests mr
       LEFT JOIN properties pr ON pr.id = mr.property_id
       LEFT JOIN units u ON u.id = mr.unit_id
      WHERE mr.id = ?`
  ).bind(requestId).first<MaintenancePayJoin>();
  if (!r || !r.paid_at || !r.cost) return null;

  let handyman: HandymanRow | null = null;
  if (r.assigned_handyman_id) {
    handyman = await env.DB.prepare(
      'SELECT name, email, company_name FROM handymen WHERE id = ?'
    ).bind(r.assigned_handyman_id).first<HandymanRow>();
  }
  const vendorName = handyman?.company_name || handyman?.name || r.vendor || 'Vendor';

  const company = await companySettings(env);
  const cityStateZip = [
    [r.property_city, r.property_state].filter(Boolean).join(', '),
    r.property_zip,
  ].filter(Boolean).join(' ');
  const fullAddress = [r.property_address, cityStateZip].filter(Boolean).join(', ');
  const location = [
    fullAddress || r.property_name,
    r.unit_number ? `Unit ${r.unit_number}` : null,
  ].filter(Boolean).join(' · ') || '—';
  const datePaid = r.paid_at ? prettyDate(r.paid_at) : '';
  const refNumber = `VP-${requestId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

  const pdfBytes = await buildReceiptPdf({
    receiptNumber: refNumber,
    datePaid,
    title: 'PAYMENT CONFIRMATION',
    periodFieldLabel: 'Service',
    company: {
      name: company.companyName,
      lines: [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join('  ·  '),
      ],
    },
    tenantName: vendorName,
    location,
    period: r.title || 'Maintenance service',
    amount: money(r.cost),
    method: 'Bank transfer',
  });

  const year = new Date(r.paid_at).getFullYear();
  const folderId = r.property_id
    ? await ensurePropertyExpensesFolder(env, r.property_id, year)
    : null;

  const fileName = `Payment confirmation - ${vendorName} - ${r.title || requestId.slice(0, 6)}.pdf`;
  let driveId: string | null = null;
  if (folderId) {
    const uploaded = await uploadToDrive(
      env, folderId, fileName, 'application/pdf',
      new Blob([pdfBytes], { type: 'application/pdf' }),
    );
    driveId = uploaded.id;
  }

  const docId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO documents (id, name, drive_file_id, content_type, size, property_id, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(docId, fileName, driveId, 'application/pdf', pdfBytes.length, r.property_id, uploadedBy ?? null),
    env.DB.prepare('UPDATE maintenance_requests SET receipt_document_id = ? WHERE id = ?').bind(docId, requestId),
  ]);

  if (r.receipt_document_id && r.receipt_document_id !== docId) {
    try {
      const old = await env.DB.prepare('SELECT drive_file_id FROM documents WHERE id = ?')
        .bind(r.receipt_document_id).first<{ drive_file_id: string | null }>();
      if (old?.drive_file_id) await deleteDriveFile(env, old.drive_file_id);
      await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(r.receipt_document_id).run();
    } catch { /* best-effort cleanup */ }
  }

  const vendorEmail = handyman?.email;
  if (vendorEmail) {
    try {
      const contactLine = [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join(' · '),
      ].filter(Boolean).join(' · ');
      await sendEmail(env, {
        to: vendorEmail,
        subject: `Payment confirmation for ${r.title || 'maintenance service'} — ${company.companyName}`,
        html: vendorConfirmationEmailHtml({
          companyName: company.companyName,
          contact: contactLine,
          refNumber,
          vendorName,
          service: r.title || 'Maintenance service',
          property: location,
          amount: money(r.cost),
          datePaid,
        }),
        text: vendorConfirmationEmailText({
          companyName: company.companyName,
          vendorName,
          service: r.title || 'Maintenance service',
          property: location,
          amount: money(r.cost),
          datePaid,
          refNumber,
        }),
      });
    } catch { /* best-effort */ }
  }

  return docId;
}

// ---------------------------------------------------------------------------
// Realtor commission payment confirmation
// ---------------------------------------------------------------------------

export async function generateRealtorCommissionConfirmation(
  env: Env,
  expenseId: string,
  realtorUserId: string,
  paymentMethod?: string,
  uploadedBy?: string,
): Promise<string | null> {
  const expense = await env.DB.prepare(
    `SELECT e.id, e.amount, e.date, e.description, e.vendor, e.property_id, e.receipt_document_id,
            pr.name AS property_name, pr.address AS property_address,
            pr.city AS property_city, pr.state AS property_state, pr.zip_code AS property_zip
       FROM expenses e
       LEFT JOIN properties pr ON pr.id = e.property_id
      WHERE e.id = ?`
  ).bind(expenseId).first<{
    id: string; amount: number; date: string; description: string; vendor: string | null;
    property_id: string | null; receipt_document_id: string | null;
    property_name: string | null; property_address: string | null;
    property_city: string | null; property_state: string | null; property_zip: string | null;
  }>();
  if (!expense) return null;

  const realtor = await env.DB.prepare(
    'SELECT id, name, email, company_name FROM user WHERE id = ?'
  ).bind(realtorUserId).first<{ id: string; name: string; email: string | null; company_name: string | null }>();
  if (!realtor) return null;

  const realtorLabel = realtor.company_name || realtor.name || 'Realtor';
  const company = await companySettings(env);

  const cityStateZip = [
    [expense.property_city, expense.property_state].filter(Boolean).join(', '),
    expense.property_zip,
  ].filter(Boolean).join(' ');
  const fullAddress = [expense.property_address, cityStateZip].filter(Boolean).join(', ');
  const location = fullAddress || expense.property_name || 'N/A';
  const datePaid = expense.date ? prettyDate(expense.date) : '';
  const refNumber = `RC-${expenseId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

  const pdfBytes = await buildReceiptPdf({
    receiptNumber: refNumber,
    datePaid,
    title: 'COMMISSION PAYMENT CONFIRMATION',
    periodFieldLabel: 'Commission for',
    company: {
      name: company.companyName,
      lines: [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join('  ·  '),
      ],
    },
    tenantName: realtorLabel,
    location,
    period: expense.description || 'Realtor commission',
    amount: money(expense.amount),
    method: prettyMethod(paymentMethod || 'bank_transfer'),
  });

  const folderId = await ensureRealtorFolder(env, realtorUserId);
  const fileName = `Commission confirmation - ${realtorLabel} - ${expense.date || expenseId.slice(0, 6)}.pdf`;
  let driveId: string | null = null;
  if (folderId) {
    const uploaded = await uploadToDrive(
      env, folderId, fileName, 'application/pdf',
      new Blob([pdfBytes], { type: 'application/pdf' }),
    );
    driveId = uploaded.id;
  }

  const docId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO documents (id, name, drive_file_id, content_type, size, property_id, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(docId, fileName, driveId, 'application/pdf', pdfBytes.length, expense.property_id, uploadedBy ?? null),
    env.DB.prepare('UPDATE expenses SET receipt_document_id = ? WHERE id = ?').bind(docId, expenseId),
  ]);

  if (expense.receipt_document_id && expense.receipt_document_id !== docId) {
    try {
      const old = await env.DB.prepare('SELECT drive_file_id FROM documents WHERE id = ?')
        .bind(expense.receipt_document_id).first<{ drive_file_id: string | null }>();
      if (old?.drive_file_id) await deleteDriveFile(env, old.drive_file_id);
      await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(expense.receipt_document_id).run();
    } catch { /* best-effort */ }
  }

  if (realtor.email) {
    try {
      const contactLine = [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join(' · '),
      ].filter(Boolean).join(' · ');
      await sendEmail(env, {
        to: realtor.email,
        subject: `Commission payment confirmation — ${company.companyName}`,
        html: vendorConfirmationEmailHtml({
          companyName: company.companyName,
          contact: contactLine,
          refNumber,
          vendorName: realtorLabel,
          service: expense.description || 'Realtor commission',
          property: location,
          amount: money(expense.amount),
          datePaid,
        }),
        text: vendorConfirmationEmailText({
          companyName: company.companyName,
          vendorName: realtorLabel,
          service: expense.description || 'Realtor commission',
          property: location,
          amount: money(expense.amount),
          datePaid,
          refNumber,
        }),
      });
    } catch { /* best-effort commission email */ }
  }

  return docId;
}
