import { VendorStatement } from '../../components/VendorStatement';
import { portalApi } from '../../lib/api';

/** A handyman's own payment statement: what the office has paid them, printable. */
export function HandymanStatement() {
  return (
    <div className="space-y-4">
      <div data-no-print>
        <h1 className="font-display text-2xl font-semibold text-ink">Payment statement</h1>
        <p className="text-sm text-muted mt-1">Everything you have been paid, by year. Print it or save it as a PDF.</p>
      </div>
      <VendorStatement load={portalApi.vendorStatement} />
    </div>
  );
}
