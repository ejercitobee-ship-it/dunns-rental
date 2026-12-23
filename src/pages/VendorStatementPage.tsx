import { useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { VendorStatement } from '../components/VendorStatement';
import { handymenApi } from '../lib/api';

/** Staff view of one vendor's payment statement, for copies and year-end paperwork. */
export function VendorStatementPage() {
  const { id } = useParams<{ id: string }>();
  const load = useCallback(
    (from: string, to: string) => handymenApi.statement(id as string, from, to),
    [id],
  );
  return (
    <div className="space-y-4">
      <div data-no-print>
        <Link to="/users" className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
          <ArrowLeft className="h-4 w-4" /> Back
        </Link>
        <h1 className="font-display text-2xl font-semibold text-ink mt-2">Vendor payment statement</h1>
      </div>
      <VendorStatement load={load} />
    </div>
  );
}
