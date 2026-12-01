import { describe, it, expect } from 'vitest';
import {
  settlementDisplay,
  isManuallySettled,
  defaultStatusForMethod,
  MANUAL_STATUS_OPTIONS,
} from './paymentStatus';

describe('settlementDisplay', () => {
  it('maps paid to Succeeded (green)', () => {
    expect(settlementDisplay('paid')).toEqual({ label: 'Succeeded', variant: 'success' });
  });

  it('maps pending and processing to Pending (amber)', () => {
    expect(settlementDisplay('pending')).toEqual({ label: 'Pending', variant: 'warning' });
    expect(settlementDisplay('processing')).toEqual({ label: 'Pending', variant: 'warning' });
  });

  it('maps failed to Declined (red)', () => {
    expect(settlementDisplay('failed')).toEqual({ label: 'Declined', variant: 'destructive' });
  });

  it('maps the Stripe disputed/refunded states', () => {
    expect(settlementDisplay('disputed').label).toBe('Disputed');
    expect(settlementDisplay('refunded').label).toBe('Refunded');
  });

  it('falls back to Pending for unknown/empty status', () => {
    expect(settlementDisplay(undefined)).toEqual({ label: 'Pending', variant: 'warning' });
    expect(settlementDisplay('overdue').label).toBe('Pending');
  });
});

describe('isManuallySettled', () => {
  it('is true only for check and money order', () => {
    expect(isManuallySettled('check')).toBe(true);
    expect(isManuallySettled('money_order')).toBe(true);
  });

  it('is false for Zelle, cash, bank transfer, card, and undefined', () => {
    expect(isManuallySettled('zelle')).toBe(false);
    expect(isManuallySettled('cash')).toBe(false);
    expect(isManuallySettled('bank_transfer')).toBe(false);
    expect(isManuallySettled('card')).toBe(false);
    expect(isManuallySettled(undefined)).toBe(false);
  });
});

describe('defaultStatusForMethod', () => {
  it('starts a check or money order as pending (not yet cleared)', () => {
    expect(defaultStatusForMethod('check')).toBe('pending');
    expect(defaultStatusForMethod('money_order')).toBe('pending');
  });

  it('records Zelle and everything else as paid immediately', () => {
    expect(defaultStatusForMethod('zelle')).toBe('paid');
    expect(defaultStatusForMethod('cash')).toBe('paid');
    expect(defaultStatusForMethod('bank_transfer')).toBe('paid');
    expect(defaultStatusForMethod(undefined)).toBe('paid');
  });
});

describe('MANUAL_STATUS_OPTIONS', () => {
  it('offers Pending, Succeeded, Declined in order', () => {
    expect(MANUAL_STATUS_OPTIONS.map(o => o.value)).toEqual(['pending', 'paid', 'failed']);
    expect(MANUAL_STATUS_OPTIONS.map(o => o.label)).toEqual(['Pending', 'Succeeded', 'Declined']);
  });
});
