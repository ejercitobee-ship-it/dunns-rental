import { describe, it, expect } from 'vitest';
import { buildConfirmationSms } from './confirmationSms';

describe('buildConfirmationSms', () => {
  it('tenant with no arrears, single full month', () => {
    const msg = buildConfirmationSms({
      names: ['Evilio'],
      amount: 1000,
      method: 'zelle',
      applied: [{ month: 12, year: 2026, amount: 1000, clearedMonth: true }],
      remaining: [],
    });
    expect(msg).toContain('Hi Evilio,');
    expect(msg).toContain('rent payment of $1,000.00 via Zelle');
    expect(msg).toContain('recorded toward your December 2026 rent.');
    // No arrears: warm closing, no remaining-balance sentence.
    expect(msg).toContain('thank you for being a valued tenant!');
    expect(msg).not.toContain('remaining balance');
    expect(msg).toContain('Tenant Portal at mhdunnproperty.net');
    expect(msg).toContain('please feel free to message us here.');
  });

  it('two payers with arrears still owing', () => {
    const msg = buildConfirmationSms({
      names: ['Karen', 'Bertha'],
      amount: 1230,
      method: 'zelle',
      applied: [{ month: 11, year: 2026, amount: 1230, clearedMonth: true }],
      remaining: [{ month: 12, year: 2026, balance: 1230 }],
    });
    expect(msg).toContain('Hi Karen and Bertha,');
    expect(msg).toContain('recorded toward your November 2026 rent.');
    expect(msg).toContain('Your remaining balance is $1,230.00 across 1 month (December 2026 · $1,230.00).');
    // Arrears: plain closing, not the valued-tenant one.
    expect(msg).not.toContain('valued tenant');
    expect(msg).toContain('Thank you for your payment!');
  });

  it('partial payment split across months, balance remains', () => {
    const msg = buildConfirmationSms({
      names: ['Carmen'],
      amount: 1110,
      method: 'zelle',
      applied: [
        { month: 10, year: 2026, amount: 650, clearedMonth: false },
        { month: 12, year: 2026, amount: 450, clearedMonth: true },
      ],
      remaining: [
        { month: 10, year: 2026, balance: 240 },
        { month: 11, year: 2026, balance: 1300 },
      ],
    });
    expect(msg).toContain('Hi Carmen,');
    expect(msg).toContain('a partial payment for October 2026 ($650.00)');
    expect(msg).toContain('payment in full for December 2026 ($450.00)');
    expect(msg).toContain(
      'Your remaining balance is $1,540.00 across 2 months (October 2026 · $240.00, November 2026 · $1,300.00).'
    );
  });

  it('falls back gracefully with no names', () => {
    const msg = buildConfirmationSms({
      names: [],
      amount: 500,
      method: 'check',
      applied: [{ month: 1, year: 2027, amount: 500, clearedMonth: true }],
      remaining: [],
    });
    expect(msg).toContain('Hi there,');
    expect(msg).toContain('via Check');
  });

  it('mentions a late fee paid in the same payment', () => {
    const text = buildConfirmationSms({
      names: ['Griselda'], amount: 1250, method: 'zelle',
      applied: [{ month: 12, year: 2026, amount: 1225, clearedMonth: true }],
      remaining: [], lateFeePaid: 25,
    });
    expect(text).toContain('payment of $1,250.00 via Zelle');
    expect(text).toContain('your December 2026 rent and your late fee of $25.00');
  });

  it('calls it a late fee payment when the whole payment was the fee', () => {
    const text = buildConfirmationSms({
      names: ['Griselda'], amount: 25, method: 'zelle', applied: [], remaining: [], lateFeePaid: 25,
    });
    expect(text).toContain('late fee payment of $25.00');
    expect(text).toContain('recorded toward your late fee of $25.00');
  });
});
