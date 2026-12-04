import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Vendor } from '../types';

/**
 * The name a vendor is recorded under on an expense: the business/company name
 * when there is one (what you'd put on a 1099), otherwise the person's name.
 * The person's name stays searchable as the contact behind the business.
 */
export function vendorDisplayName(v: Pick<Vendor, 'name' | 'companyName'>): string {
  return v.companyName?.trim() || v.name;
}

interface VendorComboboxProps {
  value: string;
  onChange: (value: string) => void;
  vendors: Vendor[];
  placeholder?: string;
  /** Form field name, so the value is picked up by FormData on submit. */
  name?: string;
  /**
   * When provided, each roster suggestion shows a delete control that calls
   * this with the vendor. Used to remove a name added by mistake. The caller
   * handles confirmation and the actual removal; passing it is how the owner-
   * only gate is applied (undefined for everyone else, so no delete shows).
   */
  onDelete?: (vendor: Vendor) => void;
}

/**
 * A searchable vendor picker. Type to filter the roster by business OR contact
 * name; choosing an entry fills the business name. Free text is allowed too, so
 * a brand-new vendor is just typed in (and saved to the roster on submit by the
 * caller). Unlike a native <datalist>, this reliably searches the contact name
 * while still recording the business name, in every browser.
 */
export function VendorCombobox({ value, onChange, vendors, placeholder, name = 'vendor', onDelete }: VendorComboboxProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const q = value.trim().toLowerCase();
  const matches = vendors
    .filter(v => !q || vendorDisplayName(v).toLowerCase().includes(q) || v.name.toLowerCase().includes(q))
    .slice(0, 8);

  const select = (v: Vendor) => {
    onChange(vendorDisplayName(v));
    setOpen(false);
  };

  return (
    <div className="relative" ref={wrapRef}>
      <input
        type="text"
        name={name}
        autoComplete="off"
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { setOpen(false); return; }
          if (e.key === 'Enter' && open && matches.length > 0) {
            const exact = matches.find(m => vendorDisplayName(m).toLowerCase() === q);
            if (!exact) { e.preventDefault(); select(matches[0]); }
          }
        }}
        placeholder={placeholder}
        className="w-full px-3 py-2 border rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary"
      />
      {open && matches.length > 0 && (
        <ul className="absolute z-20 mt-1 w-full max-h-60 overflow-auto rounded-lg border border-line bg-surface shadow-lg py-1">
          {matches.map(v => {
            const display = vendorDisplayName(v);
            const showContact = !!v.companyName?.trim() && !!v.name && v.name.toLowerCase() !== display.toLowerCase();
            return (
              <li key={v.id} className="flex items-center hover:bg-canvas transition-colors">
                <button
                  type="button"
                  // mousedown (not click) so selection fires before the input
                  // blurs; preventDefault keeps focus and stops the outside-click
                  // handler from closing first.
                  onMouseDown={(e) => { e.preventDefault(); select(v); }}
                  className="flex-1 min-w-0 text-left px-3 py-2"
                >
                  <span className="block text-sm text-ink truncate">{display}</span>
                  {showContact && <span className="block text-xs text-muted truncate">{v.name}</span>}
                </button>
                {onDelete && (
                  <button
                    type="button"
                    onMouseDown={(e) => { e.preventDefault(); onDelete(v); setOpen(false); }}
                    className="flex-shrink-0 px-2.5 py-2 text-faint hover:text-danger transition-colors"
                    title={`Remove ${display} from the vendor list`}
                    aria-label={`Remove ${display} from the vendor list`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
