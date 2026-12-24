import { describe, it, expect } from 'vitest';
import { featureFromPath, scrub } from './error-log';

describe('featureFromPath', () => {
  it('maps known areas to friendly names', () => {
    expect(featureFromPath('/api/payment-plans/abc/installments/1')).toBe('Payment plans');
    expect(featureFromPath('/api/payments')).toBe('Rent payments');
    expect(featureFromPath('/api/handymen/9/statement')).toBe('Vendors');
  });
  it('labels portal routes by their feature', () => {
    expect(featureFromPath('/api/portal/handyman/statement')).toBe('Portal: Handyman');
    expect(featureFromPath('/api/portal/payments')).toBe('Portal: Rent payments');
  });
  it('falls back to a readable name', () => {
    expect(featureFromPath('/api/some-new-thing/1')).toBe('Some new thing');
    expect(featureFromPath('/api/')).toBe('App');
  });
});

describe('scrub', () => {
  it('hides secrets and caps length', () => {
    expect(scrub('Authorization Bearer abc.def.ghi failed')).toBe('Authorization Bearer [hidden] failed');
    expect(scrub('cookie session=xyz123; other')).toContain('session=[hidden]');
    expect(scrub('x'.repeat(5000), 100)?.length).toBe(100);
    expect(scrub(null)).toBeNull();
  });
});
