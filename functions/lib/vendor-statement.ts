import type { Env } from './session';
import { companySettings } from './receipts';

/** One paid job on a vendor's statement. */
export interface VendorStatementRow {
  id: string;
  paidAt: string;
  title: string;
  location: string;
  amount: number;
}

export interface VendorStatement {
  vendor: { name: string; companyName: string | null; email: string | null; phone: string | null };
  company: { name: string; lines: string[] };
  from: string;
  to: string;
  rows: VendorStatementRow[];
  total: number;
  count: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Turn the ?from= and ?to= query values into a valid inclusive date range.
 * Anything missing or malformed falls back to the current calendar year, and a
 * reversed range is swapped, so the endpoint never errors on a bad link.
 */
export function resolveStatementRange(
  fromParam: string | null | undefined,
  toParam: string | null | undefined,
  today: string,
): { from: string; to: string } {
  const year = today.slice(0, 4);
  let from = fromParam && DATE_RE.test(fromParam) ? fromParam : `${year}-01-01`;
  let to = toParam && DATE_RE.test(toParam) ? toParam : `${year}-12-31`;
  if (from > to) [from, to] = [to, from];
  return { from, to };
}

/** Sum money in whole cents so $0.10 + $0.20 is exactly $0.30. */
export function sumAmounts(amounts: number[]): number {
  return amounts.reduce((cents, a) => cents + Math.round((Number(a) || 0) * 100), 0) / 100;
}

interface PaidJobRow {
  id: string;
  title: string | null;
  cost: number | null;
  paid_at: string | null;
  prop_address: string | null;
  prop_name: string | null;
  unit_number: string | null;
}

/**
 * Everything one vendor was paid in a date range: their jobs that office marked
 * paid, with the amount actually paid (the job cost). Scoped by handyman id, so
 * a caller can only ever see the vendor they asked for.
 */
export async function loadVendorStatement(
  env: Env,
  handymanId: string,
  from: string,
  to: string,
): Promise<VendorStatement | null> {
  const h = await env.DB.prepare(
    'SELECT name, company_name, email, phone FROM handymen WHERE id = ?'
  ).bind(handymanId).first<{ name: string; company_name: string | null; email: string | null; phone: string | null }>();
  if (!h) return null;

  const { results } = await env.DB.prepare(
    `SELECT m.id, m.title, m.cost, m.paid_at,
            p.address AS prop_address, p.name AS prop_name, u.unit_number AS unit_number
       FROM maintenance_requests m
       LEFT JOIN properties p ON p.id = m.property_id
       LEFT JOIN units u ON u.id = m.unit_id
      WHERE m.assigned_handyman_id = ? AND m.status = 'paid'
        AND m.paid_at >= ? AND m.paid_at <= ?
      ORDER BY m.paid_at, m.created_at`
  ).bind(handymanId, from, to).all<PaidJobRow>();

  const rows: VendorStatementRow[] = (results || []).map((r) => ({
    id: r.id,
    paidAt: r.paid_at as string,
    title: r.title || 'Job',
    location: [r.prop_address || r.prop_name, r.unit_number ? `Unit ${r.unit_number}` : null].filter(Boolean).join(', '),
    amount: Number(r.cost) || 0,
  }));

  const company = await companySettings(env);
  return {
    vendor: { name: h.name, companyName: h.company_name, email: h.email, phone: h.phone },
    company: {
      name: company.companyName,
      lines: [
        company.address,
        [company.city, company.state, company.zipCode].filter(Boolean).join(', '),
        [company.phone, company.email].filter(Boolean).join('  ·  '),
      ].filter(Boolean) as string[],
    },
    from,
    to,
    rows,
    total: sumAmounts(rows.map((r) => r.amount)),
    count: rows.length,
  };
}
