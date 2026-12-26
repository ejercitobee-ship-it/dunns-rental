import { describe, it, expect } from 'vitest';
import { receiptNumber, periodLabel, buildReceiptPdf, splitRentAndLateFee } from './receipts';

describe('receiptNumber', () => {
  it('formats as R-YYYYMM-<short id>, uppercased, dashes stripped', () => {
    expect(receiptNumber('abc123de-4567-89ab', 7, 2026)).toBe('R-202607-ABC123');
    expect(receiptNumber('x', 12, 2026)).toBe('R-202612-X');
  });
});

describe('periodLabel', () => {
  it('names the month and year', () => {
    expect(periodLabel(7, 2026)).toBe('July 2026');
    expect(periodLabel(1, 2025)).toBe('January 2025');
  });
});

describe('buildReceiptPdf', () => {
  it('produces a non-empty PDF', async () => {
    const bytes = await buildReceiptPdf({
      receiptNumber: 'R-202607-ABC123',
      datePaid: '2026-07-01',
      company: { name: "DUNN's Rental", lines: ['1 Main St', 'Chicago, IL 60601', '555-1234'] },
      tenantName: 'Pat Payer',
      location: 'Oakwood · Unit 4B',
      period: 'July 2026',
      amount: '$1,325.00',
      method: 'Check',
    });
    expect(bytes.length).toBeGreaterThan(500);
    // Every PDF file starts with the "%PDF" magic bytes.
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe('%PDF');
  });

  it('wraps a long notes value without erroring', async () => {
    const longNotes =
      'Paid in person by Yenni Blas on behalf of the tenant. This covers the ' +
      'December rent in full plus the outstanding late fee from November, and ' +
      'the balance was confirmed against the master rent spreadsheet before ' +
      'the receipt was issued. Supercalifragilisticexpialidocioussupercalifragilistic';
    const bytes = await buildReceiptPdf({
      receiptNumber: 'R-202612-ABC123',
      datePaid: '2026-12-01',
      company: { name: "DUNN's Rental", lines: ['1 Main St', 'Chicago, IL 60601', '555-1234'] },
      tenantName: 'Pat Payer',
      location: 'Oakwood · Unit 4B',
      period: 'December 2026',
      amount: '$1,325.00',
      method: 'Check',
      notes: longNotes,
    });
    expect(bytes.length).toBeGreaterThan(500);
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe('%PDF');
  });

  it('renders an applied-to breakdown for a multi-month payment', async () => {
    const bytes = await buildReceiptPdf({
      receiptNumber: 'R-202607-ABC123',
      datePaid: '2026-07-01',
      company: { name: "DUNN's Rental", lines: ['1 Main St', 'Chicago, IL 60601'] },
      tenantName: 'Pat Payer',
      location: 'Oakwood · Unit 4B',
      period: 'July 2026 to September 2026',
      amount: '$3,000.00',
      method: 'Check',
      breakdown: [
        { label: 'July 2026', amount: '$1,000.00' },
        { label: 'August 2026', amount: '$1,000.00' },
        { label: 'September 2026', amount: '$1,000.00' },
      ],
    });
    expect(bytes.length).toBeGreaterThan(500);
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe('%PDF');
  });
});

describe('receipt email', () => {
  const data = {
    companyName: 'MH Dunn Property', contact: '5116 North Kolmar · Chicago, IL 60630 · info@mhdunnproperty.net',
    receiptNumber: 'R-202607-ABC123', firstName: 'Pat', tenantName: 'Pat Payer',
    location: 'Oakwood · Unit 4B', period: 'July 2026', amount: '$1,650.00',
    method: 'Zelle', datePaid: 'July 1, 2026',
  };

  it('renders a branded HTML email carrying the key details', async () => {
    const { receiptEmailHtml } = await import('./receipts');
    const html = receiptEmailHtml(data);
    for (const s of ['MH Dunn Property', 'Rent receipt', 'R-202607-ABC123', '$1,650.00', 'Oakwood · Unit 4B', 'July 2026', 'PAID', 'Payments']) {
      expect(html).toContain(s);
    }
  });

  it('renders a plain-text fallback with the same details', async () => {
    const { receiptEmailText } = await import('./receipts');
    const text = receiptEmailText(data);
    expect(text).toContain('MH Dunn Property');
    expect(text).toContain('$1,650.00 (PAID)');
    expect(text).toContain('Rent period: July 2026');
  });

  it('labels a late fee receipt as a late fee, not rent', async () => {
    const { receiptEmailHtml, receiptEmailText } = await import('./receipts');
    const lateFee = {
      ...data,
      amount: '$25.00',
      heading: 'Late fee receipt',
      periodFieldLabel: 'Late fee for',
      confirmationText: 'Hi Pat,\n\nWe have received your $25.00 late fee payment for July 2026.',
    };
    const html = receiptEmailHtml(lateFee);
    expect(html).toContain('Late fee receipt');
    expect(html).toContain('Late fee for');
    expect(html).toContain('late fee payment for July 2026');
    expect(html).not.toContain('Rent period');
    expect(html).not.toContain('>Rent receipt<');
    const text = receiptEmailText(lateFee);
    expect(text).toContain('Late fee for: July 2026');
    expect(text).not.toContain('Rent period');
  });

  it('includes the applied-to breakdown when a payment covers several months', async () => {
    const { receiptEmailHtml, receiptEmailText } = await import('./receipts');
    const multi = {
      ...data,
      amount: '$3,300.00',
      period: 'July 2026 to September 2026',
      breakdown: [
        { label: 'July 2026', amount: '$1,100.00' },
        { label: 'August 2026', amount: '$1,100.00' },
        { label: 'September 2026', amount: '$1,100.00' },
      ],
    };
    const html = receiptEmailHtml(multi);
    expect(html).toContain('Applied to');
    expect(html).toContain('August 2026');
    expect(html).toContain('$1,100.00');
    const text = receiptEmailText(multi);
    expect(text).toContain('Applied to:');
    expect(text).toContain('September 2026: $1,100.00');
  });
});

describe('splitRentAndLateFee', () => {
  it('splits a payment that paid rent and a late fee', () => {
    expect(splitRentAndLateFee([
      { amount: 1225, type: 'rent' }, { amount: 25, type: 'late_fee' },
    ])).toEqual({ rent: 1225, lateFee: 25 });
  });
  it('is null for rent only or late fee only', () => {
    expect(splitRentAndLateFee([{ amount: 1225, type: 'rent' }])).toBeNull();
    expect(splitRentAndLateFee([{ amount: 25, type: 'late_fee' }])).toBeNull();
    expect(splitRentAndLateFee([])).toBeNull();
  });
  it('adds several rent months together', () => {
    expect(splitRentAndLateFee([
      { amount: 1000, type: 'rent' }, { amount: 225, type: 'rent' }, { amount: 25, type: 'late_fee' },
    ])).toEqual({ rent: 1225, lateFee: 25 });
  });
});
