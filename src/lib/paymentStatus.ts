import type { PaymentMethod } from '../types';

// The *settlement* status of a recorded payment, shown to both the office and
// the tenant. This is deliberately separate in meaning from the rent math's
// "collected vs owed" rule: only `paid` counts as rent collected (see rent.ts),
// so a Pending check or a Declined card is NOT collected until it clears. These
// are the stored `rent_payments.status` values the backend already writes, both
// from manual records and from the Stripe webhook (processing/failed/etc.).

export type SettlementBadgeVariant = 'success' | 'warning' | 'destructive' | 'secondary';

export interface SettlementDisplay {
  label: string;
  variant: SettlementBadgeVariant;
}

// Friendly label + badge colour for a payment's settlement status. The office
// and the tenant see the same three words Belle asked for — Pending, Succeeded,
// Declined — plus Disputed/Refunded for the Stripe states that can occur.
export function settlementDisplay(status: string | undefined | null): SettlementDisplay {
  switch (status) {
    case 'paid':
      return { label: 'Succeeded', variant: 'success' };
    case 'pending':
    case 'processing':
      // `pending` = a check/money order not yet cleared; `processing` = a Stripe
      // payment link awaiting the card or bank to settle. Both read "Pending".
      return { label: 'Pending', variant: 'warning' };
    case 'failed':
      return { label: 'Declined', variant: 'destructive' };
    case 'disputed':
      return { label: 'Disputed', variant: 'destructive' };
    case 'refunded':
      return { label: 'Refunded', variant: 'secondary' };
    default:
      return { label: 'Pending', variant: 'warning' };
  }
}

// Zelle, cash, bank transfer, and card are confirmed the moment they're recorded
// (or settled by Stripe), so their status is never hand-edited. Only a paper
// check or money order clears through a bank on its own schedule, so the office
// moves those between Pending / Succeeded / Declined by hand "according to the
// bank". This is the one rule that decides which rows get an editable status.
export function isManuallySettled(method: PaymentMethod | undefined | null): boolean {
  return method === 'check' || method === 'money_order';
}

// A newly recorded check or money order starts Pending (it has not cleared the
// bank yet). Everything else (Zelle, cash, bank transfer, card) is confirmed on
// record and goes straight to Succeeded.
export function defaultStatusForMethod(method: PaymentMethod | undefined | null): 'paid' | 'pending' {
  return isManuallySettled(method) ? 'pending' : 'paid';
}

// The states the office can move a check / money order through, in order.
export const MANUAL_STATUS_OPTIONS: { value: 'pending' | 'paid' | 'failed'; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'paid', label: 'Succeeded' },
  { value: 'failed', label: 'Declined' },
];
