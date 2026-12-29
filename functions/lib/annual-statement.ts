import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { Env } from './session';
import { companySettings, type CompanySettings } from './receipts';

// A tenant-facing, tax-ready summary of rent PAID in one calendar year: the
// total plus a line per payment, on the company letterhead. Built fresh on
// demand (not filed in Drive like a receipt) so it always matches the ledger.
//
// "Rent paid in the year" matches the rest of the app: paid, non-credit
// rent_payments, bucketed by the date the money was RECEIVED (the collection
// convention), with the security deposit and move-in fee deliberately left out
// (they are not rent). Dates are stored as local calendar strings, so the year
// is read off the 'YYYY-MM-DD' text, never through a UTC Date.

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function money(amount: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount || 0);
}

function prettyMethod(method: string | null | undefined): string {
  if (!method) return '';
  return method.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** "2026-07-01" -> "Jul 1, 2026"; leaves anything unexpected as-is. */
function prettyDate(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) return dateStr;
  const short = MONTHS[Number(m[2]) - 1]?.slice(0, 3) ?? '';
  return `${short} ${Number(m[3])}, ${m[1]}`.trim();
}

const money2 = (n: number) => Math.round((n || 0) * 100) / 100;

const UNSAFE_RE = new RegExp(
  // Intentional: strip control and invisible characters from text.
  // eslint-disable-next-line no-control-regex
  '[\u0000-\u001F\u007F-\u009F​-‏ - ﻿]', 'g',
);
const safeText = (s: string) => s.replace(UNSAFE_RE, '');

export interface AnnualStatementRow {
  month: number;
  year: number;
  periodLabel: string;
  receivedLabel: string;
  amount: number;
  method: string;
}

export interface AnnualStatementData {
  company: CompanySettings;
  tenantName: string;
  tenantNumber?: string;
  propertyLabel: string;
  leaseTermLabel: string | null;
  year: number;
  rows: AnnualStatementRow[];
  total: number;
  generatedOnLabel: string;
}

interface TenantRow {
  id: string;
  tenant_number: string | null;
  first_name: string | null;
  last_name: string | null;
}

interface LeaseRow {
  id: string;
  start_date: string | null;
  end_date: string | null;
  lease_type: string | null;
  prop_name: string | null;
  prop_addr: string | null;
  prop_city: string | null;
  prop_state: string | null;
  prop_zip: string | null;
  unit_number: string | null;
}

interface PayRow {
  month: number;
  year: number;
  amount: number;
  payment_method: string | null;
  received: string | null;
}

/** The years (newest first) in which this tenant has any paid, non-credit rent. */
export async function statementYears(env: Env, tenantId: string): Promise<number[]> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT CAST(substr(COALESCE(rp.received_date, rp.paid_date), 1, 4) AS INTEGER) AS y
       FROM rent_payments rp
       JOIN lease_tenants lt ON lt.lease_id = rp.lease_id
      WHERE lt.tenant_id = ?
        AND rp.status = 'paid'
        AND (rp.type IS NULL OR rp.type != 'credit')
        AND COALESCE(rp.received_date, rp.paid_date) IS NOT NULL
      ORDER BY y DESC`
  ).bind(tenantId).all<{ y: number | null }>();
  return (results || []).map(r => r.y).filter((y): y is number => !!y);
}

/**
 * Build the data for a tenant's annual rent-paid statement, or null when the
 * tenant does not exist. An empty `rows` (total 0) is valid: it means the
 * tenant paid no rent in that year, and the caller can still render a statement
 * that says so.
 */
export async function buildAnnualStatementData(
  env: Env,
  tenantId: string,
  year: number,
): Promise<AnnualStatementData | null> {
  const tenant = await env.DB.prepare(
    'SELECT id, tenant_number, first_name, last_name FROM tenants WHERE id = ?'
  ).bind(tenantId).first<TenantRow>();
  if (!tenant) return null;

  // Every lease this tenant is on, newest first — the latest one names the
  // property and lease term on the statement header.
  const { results: leaseRows } = await env.DB.prepare(
    `SELECT l.id, l.start_date, l.end_date, l.lease_type,
            p.name AS prop_name, p.address AS prop_addr, p.city AS prop_city,
            p.state AS prop_state, p.zip_code AS prop_zip, u.unit_number
       FROM lease_tenants lt
       JOIN leases l ON l.id = lt.lease_id
       LEFT JOIN properties p ON p.id = l.property_id
       LEFT JOIN units u ON u.id = l.unit_id
      WHERE lt.tenant_id = ?
      ORDER BY l.start_date DESC`
  ).bind(tenantId).all<LeaseRow>();
  const leases = leaseRows || [];

  const headLease = leases[0];
  let propertyLabel = 'your unit';
  let leaseTermLabel: string | null = null;
  if (headLease) {
    const cityStateZip = [
      [headLease.prop_city, headLease.prop_state].filter(Boolean).join(', '),
      headLease.prop_zip,
    ].filter(Boolean).join(' ');
    const fullAddress = [headLease.prop_addr, cityStateZip].filter(Boolean).join(', ');
    propertyLabel = [
      fullAddress || headLease.prop_name,
      headLease.unit_number ? `Unit ${headLease.unit_number}` : null,
    ].filter(Boolean).join(', ') || 'your unit';
    if (headLease.lease_type === 'month_to_month') {
      leaseTermLabel = 'Month to month';
    } else if (headLease.start_date) {
      leaseTermLabel = headLease.end_date
        ? `${prettyDate(headLease.start_date)} to ${prettyDate(headLease.end_date)}`
        : `From ${prettyDate(headLease.start_date)}`;
    }
  }

  // Paid, non-credit rent received in the given calendar year, across every
  // lease the tenant holds. Ordered by the received date so the statement reads
  // chronologically.
  const yearStr = String(year);
  const { results: payRows } = await env.DB.prepare(
    `SELECT rp.month, rp.year, rp.amount, rp.payment_method,
            COALESCE(rp.received_date, rp.paid_date) AS received
       FROM rent_payments rp
       JOIN lease_tenants lt ON lt.lease_id = rp.lease_id
      WHERE lt.tenant_id = ?
        AND rp.status = 'paid'
        AND (rp.type IS NULL OR rp.type != 'credit')
        AND substr(COALESCE(rp.received_date, rp.paid_date), 1, 4) = ?
      ORDER BY received, rp.year, rp.month`
  ).bind(tenantId, yearStr).all<PayRow>();

  const rows: AnnualStatementRow[] = (payRows || []).map(p => ({
    month: p.month,
    year: p.year,
    periodLabel: [MONTHS[p.month - 1], p.year].filter(Boolean).join(' '),
    receivedLabel: p.received ? prettyDate(p.received) : '',
    amount: money2(p.amount),
    method: prettyMethod(p.payment_method),
  }));
  const total = money2(rows.reduce((s, r) => s + r.amount, 0));

  const now = new Date();
  const generatedOnLabel = `${MONTHS[now.getMonth()]?.slice(0, 3)} ${now.getDate()}, ${now.getFullYear()}`;

  return {
    company: await companySettings(env),
    tenantName: `${tenant.first_name ?? ''} ${tenant.last_name ?? ''}`.trim() || 'Tenant',
    tenantNumber: tenant.tenant_number ?? undefined,
    propertyLabel,
    leaseTermLabel,
    year,
    rows,
    total,
    generatedOnLabel,
  };
}

/** A safe file name for the downloaded statement. */
export function statementFileName(data: AnnualStatementData): string {
  const who = data.tenantName.replace(/[^\w ]+/g, '').trim() || 'tenant';
  return `Rent statement ${data.year} - ${who}.pdf`;
}

/**
 * Lay out the annual rent statement as a one-page PDF. Pure (no I/O): standard
 * Helvetica so no fontkit is needed in the Workers runtime. A year has at most
 * a dozen-ish rows, so one US Letter page always suffices; if a tenant somehow
 * has more rows than fit, the overflow is summarized in a final line so the
 * total still ties out.
 */
export async function buildAnnualStatementPdf(data: AnnualStatementData): Promise<Uint8Array> {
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
  const rightText = (s: string, xRight: number, yy: number, size: number, f = font, color = ink) =>
    text(s, xRight - f.widthOfTextAtSize(safeText(s), size), yy, size, f, color);

  // Company header
  text(data.company.companyName, left, y, 20, bold, green);
  y -= 20;
  const companyLines = [
    data.company.address,
    [data.company.city, data.company.state, data.company.zipCode].filter(Boolean).join(', '),
    [data.company.phone, data.company.email].filter(Boolean).join('  ·  '),
  ];
  for (const l of companyLines) {
    if (!l) continue;
    text(l, left, y, 10, font, muted);
    y -= 14;
  }

  // Title block, right aligned
  rightText('ANNUAL RENT STATEMENT', right, 740, 15, bold);
  rightText(`Tax year ${data.year}`, right, 722, 11, font, muted);

  y -= 8;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: line });
  y -= 26;

  // Tenant / property info rows (label left, value right).
  const infoRow = (label: string, value: string) => {
    text(label.toUpperCase(), left, y, 9, bold, muted);
    rightText(value || '—', right, y, 11, font, ink);
    y -= 20;
  };
  infoRow('Tenant', data.tenantName);
  if (data.tenantNumber) infoRow('Tenant ID', data.tenantNumber);
  infoRow('Property', data.propertyLabel);
  if (data.leaseTermLabel) infoRow('Lease term', data.leaseTermLabel);

  y -= 6;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: line });
  y -= 22;

  // Table header
  const amountX = right;
  const receivedX = right - 150;
  text('MONTH', left, y, 9, bold, muted);
  text('RECEIVED', receivedX - font.widthOfTextAtSize('RECEIVED', 9) / 2, y, 9, bold, muted);
  rightText('AMOUNT', amountX, y, 9, bold, muted);
  y -= 8;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.5, color: line });
  y -= 18;

  // Rows. Cap to what fits on the page; summarize any overflow so the printed
  // lines plus the summary always equal the total.
  const MAX_ROWS = 26;
  const visible = data.rows.length > MAX_ROWS ? data.rows.slice(0, MAX_ROWS - 1) : data.rows;
  for (const r of visible) {
    text(r.periodLabel, left, y, 11, font, ink);
    const rec = r.receivedLabel || '—';
    text(rec, receivedX - font.widthOfTextAtSize(rec, 11) / 2, y, 11, font, muted);
    rightText(money(r.amount), amountX, y, 11, font, ink);
    y -= 18;
  }
  if (data.rows.length > MAX_ROWS) {
    const rest = data.rows.slice(MAX_ROWS - 1);
    const restTotal = money2(rest.reduce((s, r) => s + r.amount, 0));
    text(`+ ${rest.length} more payments`, left, y, 11, font, muted);
    rightText(money(restTotal), amountX, y, 11, font, muted);
    y -= 18;
  }
  if (data.rows.length === 0) {
    text('No rent payments recorded for this year.', left, y, 11, font, muted);
    y -= 18;
  }

  // Total
  y -= 4;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: green });
  y -= 22;
  text('TOTAL RENT PAID', left, y, 11, bold, ink);
  rightText(money(data.total), amountX, y, 16, bold, green);

  // Footer note
  text(
    `Reflects rent payments received and recorded in the ${data.year} calendar year.`,
    left, 104, 9, font, muted,
  );
  text(
    'The security deposit and any move-in fees are not included, as they are not rent.',
    left, 90, 9, font, muted,
  );
  text(`Issued ${data.generatedOnLabel} by ${data.company.companyName}.`, left, 76, 9, font, muted);

  return pdf.save();
}
