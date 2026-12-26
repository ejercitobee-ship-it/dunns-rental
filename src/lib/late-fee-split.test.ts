import { describe, it, expect } from 'vitest';
import { lateFeeFromPayment } from './late-fee-split';

describe('lateFeeFromPayment', () => {
  it('pays the fee from the overage when rent is covered first', () => {
    expect(lateFeeFromPayment(1250, 0, 1225, 25)).toBe(25);
  });
  it('leaves the fee unpaid when the payment only covers rent', () => {
    expect(lateFeeFromPayment(1225, 0, 1225, 25)).toBe(0);
    expect(lateFeeFromPayment(1000, 0, 1225, 25)).toBe(0);
  });
  it('pays part of the fee when the overage is smaller than the fee', () => {
    expect(lateFeeFromPayment(1240, 0, 1225, 25)).toBe(15);
  });
  it('pays the whole fee when rent is already settled', () => {
    expect(lateFeeFromPayment(25, 0, 0, 25)).toBe(25);
  });
  it('never takes more than the fee, so the rest carries forward', () => {
    expect(lateFeeFromPayment(2000, 0, 1225, 25)).toBe(25);
  });
  it('counts applied credit toward rent but never toward the fee', () => {
    expect(lateFeeFromPayment(100, 1125, 1225, 25)).toBe(0);
    expect(lateFeeFromPayment(125, 1125, 1225, 25)).toBe(25);
    expect(lateFeeFromPayment(10, 1225, 1225, 25)).toBe(10);
  });
  it('handles empty or invalid input', () => {
    expect(lateFeeFromPayment(0, 0, 1225, 25)).toBe(0);
    expect(lateFeeFromPayment(1250, 0, 1225, 0)).toBe(0);
  });
});
