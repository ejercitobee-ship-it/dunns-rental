import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Users, DoorOpen, ChevronRight } from 'lucide-react';
import { Card, CardContent } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Avatar } from '../../components/ui/Avatar';
import { useToast } from '../../context/ToastContext';
import { portalApi, type RealtorTenantSummary, type AvailableUnit } from '../../lib/api';
import { formatCurrency, formatPhone, isValidEmail } from '../../lib/utils';

// This app has had a React #310 white screen from a hook called after an
// early return, so every hook below runs unconditionally before the
// loading/error branches at the bottom of the component.
//
// Mostly read only, like the rest of the realtor side of the portal: this
// page lists and links out to the detail page. The one write path is adding
// a brand new tenant below, which always creates a fresh record.

const emptyForm = {
  firstName: '', lastName: '', email: '', phone: '',
  emergencyName: '', emergencyPhone: '', emergencyRelationship: '',
  unitId: '', monthlyRent: '', startDate: '', endDate: '',
};

export function RealtorTenants() {
  const { showToast } = useToast();
  const [tenants, setTenants] = useState<RealtorTenantSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [submitting, setSubmitting] = useState(false);
  const [units, setUnits] = useState<AvailableUnit[]>([]);
  // Set when the office needs to link an existing record (email already used).
  const [emailFlag, setEmailFlag] = useState(false);
  const [emailTouched, setEmailTouched] = useState(false);

  const selectedUnit = units.find((u) => u.id === form.unitId);
  const rentFloor = selectedUnit?.monthlyRent ?? 0;
  const rentValue = Number(form.monthlyRent);
  const rentValid = !!form.unitId && Number.isFinite(rentValue) && rentValue > 0 && rentValue >= rentFloor;

  // Expiration must be after the start; it auto-fills to a year out when a start
  // is picked, but the realtor can change it.
  const datesValid = !!form.startDate && (!form.endDate || form.endDate > form.startDate);

  // Name, email, phone, a unit, a valid rent, and a start date are required; the
  // emergency contact is optional.
  const allFieldsFilled =
    !!form.firstName.trim() && !!form.lastName.trim() && !!form.email.trim() && isValidEmail(form.email) && !!form.phone.trim() &&
    !!form.unitId && rentValid && datesValid;

  // When the realtor picks a start date, default the expiration to one year
  // later (only if they have not set one), so every lease has a yearly term.
  const handleStartDate = (startDate: string) => {
    setForm((f) => {
      let endDate = f.endDate;
      if (startDate && (!endDate || endDate <= startDate)) {
        const [y, m, d] = startDate.split('-');
        endDate = `${Number(y) + 1}-${m}-${d}`;
      }
      return { ...f, startDate, endDate };
    });
  };

  const loadTenants = () => portalApi.realtorTenants().then(setTenants);
  const loadUnits = () => portalApi.availableUnits().then(setUnits);

  useEffect(() => {
    let cancelled = false;
    portalApi
      .realtorTenants()
      .then((list) => {
        if (cancelled) return;
        setTenants(list);
      })
      .catch((err) => {
        if (cancelled) return;
        setError((err as Error).message || 'Could not load your tenants.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openForm = () => {
    setShowForm((v) => {
      const next = !v;
      if (next) loadUnits();
      return next;
    });
  };

  const submitNewTenant = async () => {
    if (!allFieldsFilled || submitting) return;
    setSubmitting(true);
    setEmailFlag(false);
    try {
      await portalApi.addRealtorTenant({
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        emergencyName: form.emergencyName.trim() || undefined,
        emergencyPhone: form.emergencyPhone.trim() || undefined,
        emergencyRelationship: form.emergencyRelationship.trim() || undefined,
        unitId: form.unitId,
        monthlyRent: rentValue,
        startDate: form.startDate,
        endDate: form.endDate || undefined,
      });
      await Promise.all([loadTenants(), loadUnits()]);
      setForm(emptyForm);
      setShowForm(false);
      showToast('Tenant added.', 'success');
    } catch (err) {
      const msg = (err as Error).message || '';
      // Duplicate email: flag the realtor to call the office instead of showing
      // a transient toast, since it is an action they must take.
      if (/already in the system/i.test(msg)) {
        setEmailFlag(true);
      } else {
        showToast(msg || 'Could not add tenant.', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3 animate-in fade-in duration-200">
        <Users className="h-8 w-8 text-faint animate-pulse" />
        <p className="text-sm text-muted">Loading your tenants</p>
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p className="text-sm text-danger">{error}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="w-1 self-stretch rounded-full flex-shrink-0" style={{ background: 'linear-gradient(180deg,#e8cf9a,#c2a05e)' }} />
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] font-medium" style={{ color: '#97671c' }}>Your tenants</p>
            <h1 className="font-display text-[26px] text-ink leading-tight">My tenants</h1>
            <p className="text-sm text-muted mt-1">
              People you placed, for the first 30 days after they move in.
            </p>
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={openForm}>
          {showForm ? 'Cancel' : 'New Tenant'}
        </Button>
      </div>

      {showForm && (
        <Card>
          <CardContent className="p-5 space-y-4">
            <h2 className="font-display text-lg font-medium text-ink">New tenant</h2>
            <p className="text-xs text-muted">Name, email, phone, unit, and rent are required.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                className="rounded-lg border border-line px-3 py-2 text-sm"
                placeholder="First name *"
                value={form.firstName}
                onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              />
              <input
                className="rounded-lg border border-line px-3 py-2 text-sm"
                placeholder="Last name *"
                value={form.lastName}
                onChange={(e) => setForm({ ...form, lastName: e.target.value })}
              />
              <div className="w-full">
                <input
                  className={`rounded-lg border px-3 py-2 text-sm w-full ${emailFlag || (emailTouched && form.email.trim() && !isValidEmail(form.email)) ? 'border-danger ring-danger/30' : 'border-line'}`}
                  placeholder="Email *"
                  type="email"
                  value={form.email}
                  onChange={(e) => { setForm({ ...form, email: e.target.value }); setEmailFlag(false); }}
                  onBlur={() => setEmailTouched(true)}
                />
                {emailTouched && form.email.trim() && !isValidEmail(form.email) && (
                  <p className="text-xs text-danger mt-1">Please enter a valid email address</p>
                )}
              </div>
              <input
                className="rounded-lg border border-line px-3 py-2 text-sm"
                placeholder="Phone *"
                value={formatPhone(form.phone)}
                onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
              />
            </div>

            {emailFlag && (
              <div className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">
                This email is already in the system. Please <span className="font-semibold">call the office</span> to link this tenant instead of creating a new record.
              </div>
            )}

            <div className="rounded-lg border border-line p-3 space-y-2">
              <p className="text-xs font-medium text-muted">Emergency contact (optional)</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  className="rounded-lg border border-line px-3 py-2 text-sm"
                  placeholder="Name"
                  value={form.emergencyName}
                  onChange={(e) => setForm({ ...form, emergencyName: e.target.value })}
                />
                <input
                  className="rounded-lg border border-line px-3 py-2 text-sm"
                  placeholder="Phone"
                  value={form.emergencyPhone}
                  onChange={(e) => setForm({ ...form, emergencyPhone: e.target.value })}
                />
                <input
                  className="rounded-lg border border-line px-3 py-2 text-sm"
                  placeholder="Relationship"
                  value={form.emergencyRelationship}
                  onChange={(e) => setForm({ ...form, emergencyRelationship: e.target.value })}
                />
              </div>
            </div>
            <div>
              <select
                className="w-full rounded-lg border border-line px-3 py-2 text-sm"
                value={form.unitId}
                onChange={(e) => setForm({ ...form, unitId: e.target.value })}
              >
                <option value="">Select a unit *</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.address ? `${u.address}, ` : ''}Unit {u.unitNumber} ({formatCurrency(u.monthlyRent)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint text-sm">$</span>
                <input
                  type="number"
                  min={rentFloor}
                  step="0.01"
                  className={`w-full rounded-lg border pl-7 pr-3 py-2 text-sm ${form.unitId && form.monthlyRent && !rentValid ? 'border-danger' : 'border-line'}`}
                  placeholder="Monthly rent *"
                  value={form.monthlyRent}
                  onChange={(e) => setForm({ ...form, monthlyRent: e.target.value })}
                />
              </div>
              {form.unitId && (
                <p className={`text-xs mt-1 ${form.monthlyRent && !rentValid ? 'text-danger' : 'text-muted'}`}>
                  You can set the rent, but not below the unit's current rent of {formatCurrency(rentFloor)}.
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted mb-1">Lease start *</label>
                <input
                  type="date"
                  className="w-full rounded-lg border border-line px-3 py-2 text-sm"
                  value={form.startDate}
                  onChange={(e) => handleStartDate(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Lease expires *</label>
                <input
                  type="date"
                  min={form.startDate || undefined}
                  className={`w-full rounded-lg border px-3 py-2 text-sm ${form.endDate && !datesValid ? 'border-danger' : 'border-line'}`}
                  value={form.endDate}
                  onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                />
              </div>
              <p className="text-xs text-muted sm:col-span-2">
                Expiration fills in one year after the start; change it if the term is different.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                disabled={!allFieldsFilled || submitting}
                onClick={submitNewTenant}
              >
                Save tenant
              </Button>
            </div>
            <p className="text-xs text-muted">
              This creates a new tenant in your list and in the system. If they are already in the system, ask the office to link them instead.
            </p>
            <p className="text-xs text-muted">
              Choosing a unit places this tenant there as a draft for the office to approve. The office reviews the rent and lease dates before it goes active.
            </p>
          </CardContent>
        </Card>
      )}

      {tenants.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center">
            <Users className="h-8 w-8 mx-auto text-faint mb-3" />
            <p className="text-sm text-muted">
              No tenants to show. Access to a tenant ends 30 days after they move in.
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="divide-y divide-line">
              {tenants.map((t) => (
                <Link
                  key={t.id}
                  to={`/portal/tenants/${t.id}`}
                  className="flex items-center justify-between px-5 py-4 hover:bg-black/[0.03] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar
                      photoUrl={t.photoUrl}
                      initials={`${t.firstName?.[0] ?? ''}${t.lastName?.[0] ?? ''}`}
                      className="w-9 h-9 flex-shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium text-ink truncate">
                          {t.firstName} {t.lastName}
                        </p>
                        {t.approval === 'under_review' && (
                          <span className="flex-shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full bg-warning-soft text-warning">
                            Under review
                          </span>
                        )}
                        {t.approval === 'approved' && (
                          <span className="flex-shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full bg-primary-soft text-primary">
                            Approved
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted flex items-center gap-1 mt-0.5">
                        <DoorOpen className="h-3 w-3 text-faint" />
                        {t.unit?.unitNumber ? `Unit ${t.unit.unitNumber}` : 'Unit not on file'}
                      </p>
                      {(() => {
                        const addr = [
                          t.unit?.address,
                          t.unit?.city,
                          [t.unit?.state, t.unit?.zipCode].filter(Boolean).join(' '),
                        ].filter(Boolean).join(', ');
                        return addr ? <p className="text-xs text-muted truncate mt-0.5">{addr}</p> : null;
                      })()}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-faint flex-shrink-0" />
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
