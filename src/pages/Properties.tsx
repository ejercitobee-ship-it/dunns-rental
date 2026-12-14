import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search, Building2, DoorOpen, Edit2, Trash2, Check, ChevronDown, Droplet, Flame, Zap, Copy, ExternalLink } from 'lucide-react';

import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { PageHeader } from '../components/ui/PageHeader';
import { formatCurrency, formatDate } from '../lib/utils';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import type { Property, Unit, UnitStatus, LeaseStatus, UtilityAccount, UtilityType } from '../types';
import { TextInput, SelectInput, TextareaInput } from '../components/ui/FormField';

const UTILITY_META: Record<UtilityType, { label: string; icon: typeof Droplet }> = {
  water: { label: 'Water', icon: Droplet },
  gas: { label: 'Gas', icon: Flame },
  electric: { label: 'Electric', icon: Zap },
};

const statusColors: Record<UnitStatus, 'success' | 'warning' | 'destructive' | 'secondary'> = {
  occupied: 'success',
  vacant: 'warning',
  maintenance: 'destructive',
  renovation: 'secondary',
  owner_hold: 'secondary',
  unrentable: 'destructive',
};

const statusLabels: Record<UnitStatus, string> = {
  occupied: 'Occupied',
  vacant: 'Vacant',
  maintenance: 'Maintenance',
  renovation: 'Renovation',
  owner_hold: 'Owner hold',
  unrentable: 'Unrentable',
};

/** Statuses the owner can manually set (lease-independent). */
const MANUAL_UNIT_STATUSES: { value: UnitStatus; label: string }[] = [
  { value: 'maintenance', label: 'Under maintenance' },
  { value: 'renovation', label: 'Renovation (not vacancy loss)' },
  { value: 'owner_hold', label: 'Owner hold (not vacancy loss)' },
  { value: 'unrentable', label: 'Unrentable (not vacancy loss)' },
];

const leaseStatusBadge: Record<LeaseStatus, 'success' | 'warning' | 'secondary'> = {
  active: 'success',
  paused: 'warning',
  ended: 'secondary',
};

const leaseStatusLabel: Record<LeaseStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  ended: 'Ended',
};

export function Properties() {
  const {
    properties, units,
    addProperty, updateProperty, deleteProperty,
    addUnit, updateUnit, deleteUnit,
    getPropertyUnits, getUnitLease, getLeaseTenants,
    utilityAccounts, addUtilityAccount, updateUtilityAccount, deleteUtilityAccount,
    refreshData,
  } = useApp();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  // Action buttons only appear when the signed-in role is allowed to do them,
  // so what a role can access on screen matches what the server enforces.
  const canCreateProperty = hasPermission('properties_create');
  const canEditProperty = hasPermission('properties_edit');
  const canDeleteProperty = hasPermission('properties_delete');
  const canCreateUnit = hasPermission('units_create');
  const canEditUnit = hasPermission('units_edit');
  const canDeleteUnit = hasPermission('units_delete');

  const [searchTerm, setSearchTerm] = useState('');
  // Each property collapses so the page stays tidy as more are added. Collapsed
  // by default; the header still shows the unit summary and all property actions.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleProperty = (id: string) =>
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  const [isAddPropertyOpen, setIsAddPropertyOpen] = useState(false);
  const [isEditPropertyOpen, setIsEditPropertyOpen] = useState(false);
  const [isAddUnitOpen, setIsAddUnitOpen] = useState(false);
  const [isEditUnitOpen, setIsEditUnitOpen] = useState(false);
  const [propertyToDelete, setPropertyToDelete] = useState<Property | null>(null);
  const [unitToDelete, setUnitToDelete] = useState<Unit | null>(null);
  const [selectedProperty, setSelectedProperty] = useState<Property | null>(null);
  const [selectedUnit, setSelectedUnit] = useState<Unit | null>(null);
  const [propertyForUnit, setPropertyForUnit] = useState<Property | null>(null);

  // Utility accounts (water/gas/electric per property).
  const [utilityModalOpen, setUtilityModalOpen] = useState(false);
  const [utilityProperty, setUtilityProperty] = useState<Property | null>(null);
  const [editingUtility, setEditingUtility] = useState<UtilityAccount | null>(null);
  const [utilityToDelete, setUtilityToDelete] = useState<UtilityAccount | null>(null);
  const [utilityForm, setUtilityForm] = useState({
    type: 'electric' as UtilityType,
    provider: '',
    accountNumber: '',
    unitId: '',
    loginUrl: '',
    notes: '',
  });
  const [copiedAccount, setCopiedAccount] = useState<string | null>(null);

  const openAddUtility = (property: Property) => {
    setUtilityProperty(property);
    setEditingUtility(null);
    setUtilityForm({ type: 'electric', provider: '', accountNumber: '', unitId: '', loginUrl: '', notes: '' });
    setUtilityModalOpen(true);
  };

  const openEditUtility = (property: Property, account: UtilityAccount) => {
    setUtilityProperty(property);
    setEditingUtility(account);
    setUtilityForm({
      type: account.type,
      provider: account.provider || '',
      accountNumber: account.accountNumber || '',
      unitId: account.unitId || '',
      loginUrl: account.loginUrl || '',
      notes: account.notes || '',
    });
    setUtilityModalOpen(true);
  };

  const handleSaveUtility = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!utilityProperty) return;
    const payload = {
      propertyId: utilityProperty.id,
      type: utilityForm.type,
      provider: utilityForm.provider.trim() || undefined,
      accountNumber: utilityForm.accountNumber.trim() || undefined,
      unitId: utilityForm.unitId || undefined,
      loginUrl: utilityForm.loginUrl.trim() || undefined,
      notes: utilityForm.notes.trim() || undefined,
    };
    try {
      if (editingUtility) {
        await updateUtilityAccount({ ...editingUtility, ...payload });
        showToast('Utility account updated.', 'success');
      } else {
        await addUtilityAccount(payload);
        showToast('Utility account added.', 'success');
      }
      setUtilityModalOpen(false);
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
  };

  const handleDeleteUtility = async () => {
    if (!utilityToDelete) return;
    try {
      await deleteUtilityAccount(utilityToDelete.id);
      showToast('Utility account removed.', 'success');
      setUtilityToDelete(null);
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
  };

  const copyAccountNumber = async (account: UtilityAccount) => {
    if (!account.accountNumber) return;
    try {
      await navigator.clipboard.writeText(account.accountNumber);
      setCopiedAccount(account.id);
      setTimeout(() => setCopiedAccount(null), 1800);
    } catch { /* clipboard blocked; the number is visible to copy by hand */ }
  };

  // Synchronous re-entry guards for the two submits that create a new record
  // (a property, a unit). A useState-based "isSubmitting" flag only takes
  // effect after a render, so a fast double click or double Enter can start
  // a second overlapping submit before that render lands and create a
  // duplicate record. These refs are set the instant the first submit
  // starts, so a second invocation sees it immediately and bails out.
  const isAddingPropertyRef = useRef(false);
  const isAddingUnitRef = useRef(false);

  // Form states
  const [propertyForm, setPropertyForm] = useState({
    name: '',
    address: '',
    city: '',
    state: '',
    zipCode: '',
    type: 'apartment' as Property['type'],
    description: '',
    // Purchase + tax details (drive the Tax Report's depreciation schedule).
    purchasePrice: '',
    purchaseDate: '',
    landValue: '',
    priorDepreciation: '',
    // Late fee policy (per property).
    lateFeeAmount: '',
    lateFeeType: 'flat' as 'flat' | 'percent',
    lateFeeGraceDays: '5',
    lateFeeJurisdiction: '',
    lateFeeEffectiveDate: '',
  });

  const [unitForm, setUnitForm] = useState({
    unitNumber: '',
    bedrooms: 1,
    bathrooms: 1,
    squareFeet: 0,
    monthlyRent: 0,
    description: '',
    status: 'vacant' as Unit['status'],
  });

  const filteredProperties = properties.filter(property => {
    const matchesSearch = 
      property.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      property.address.toLowerCase().includes(searchTerm.toLowerCase()) ||
      property.city.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesSearch;
  });

  const resetPropertyForm = () => {
    setPropertyForm({
      name: '',
      address: '',
      city: '',
      state: '',
      zipCode: '',
      type: 'apartment',
      description: '',
      purchasePrice: '',
      purchaseDate: '',
      landValue: '',
      priorDepreciation: '',
      lateFeeAmount: '',
      lateFeeType: 'flat' as 'flat' | 'percent',
      lateFeeGraceDays: '5',
      lateFeeJurisdiction: '',
      lateFeeEffectiveDate: '',
    });
  };

  // Convert the string-based form into the numeric payload the API expects.
  const propertyPayload = () => ({
    name: propertyForm.name,
    address: propertyForm.address,
    city: propertyForm.city,
    state: propertyForm.state,
    zipCode: propertyForm.zipCode,
    type: propertyForm.type,
    description: propertyForm.description,
    purchasePrice: propertyForm.purchasePrice ? Number(propertyForm.purchasePrice) : undefined,
    purchaseDate: propertyForm.purchaseDate || undefined,
    landValue: propertyForm.landValue ? Number(propertyForm.landValue) : undefined,
    priorDepreciation: propertyForm.priorDepreciation ? Number(propertyForm.priorDepreciation) : undefined,
    lateFeeAmount: propertyForm.lateFeeAmount ? Number(propertyForm.lateFeeAmount) : undefined,
    lateFeeType: propertyForm.lateFeeType,
    lateFeeGraceDays: Number(propertyForm.lateFeeGraceDays) || 5,
    lateFeeJurisdiction: propertyForm.lateFeeJurisdiction || undefined,
    lateFeeEffectiveDate: propertyForm.lateFeeEffectiveDate || undefined,
  });

  const resetUnitForm = () => {
    setUnitForm({
      unitNumber: '',
      bedrooms: 1,
      bathrooms: 1,
      squareFeet: 0,
      monthlyRent: 0,
      description: '',
      status: 'vacant',
    });
  };

  const handleAddProperty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingPropertyRef.current) return;
    isAddingPropertyRef.current = true;
    try {
      await addProperty(propertyPayload());
      showToast('Property added successfully!', 'success');
      setIsAddPropertyOpen(false);
      resetPropertyForm();
    } catch (error) {
      showToast((error as Error).message, 'error');
    } finally {
      isAddingPropertyRef.current = false;
    }
  };

  const handleEditProperty = (property: Property) => {
    setSelectedProperty(property);
    setPropertyForm({
      name: property.name,
      address: property.address,
      city: property.city,
      state: property.state,
      zipCode: property.zipCode,
      type: property.type,
      description: property.description || '',
      purchasePrice: property.purchasePrice != null ? String(property.purchasePrice) : '',
      purchaseDate: property.purchaseDate || '',
      landValue: property.landValue != null ? String(property.landValue) : '',
      priorDepreciation: property.priorDepreciation != null ? String(property.priorDepreciation) : '',
      lateFeeAmount: property.lateFeeAmount != null ? String(property.lateFeeAmount) : '',
      lateFeeType: (property.lateFeeType || 'flat') as 'flat' | 'percent',
      lateFeeGraceDays: String(property.lateFeeGraceDays ?? 5),
      lateFeeJurisdiction: property.lateFeeJurisdiction || '',
      lateFeeEffectiveDate: property.lateFeeEffectiveDate || '',
    });
    setIsEditPropertyOpen(true);
  };

  const handleUpdateProperty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedProperty) {
      try {
        await updateProperty({ ...selectedProperty, ...propertyPayload() });
        showToast('Property updated successfully!', 'success');
        setIsEditPropertyOpen(false);
        setSelectedProperty(null);
        resetPropertyForm();
      } catch (error) {
        showToast((error as Error).message, 'error');
      }
    }
  };

  const handleDeleteProperty = async () => {
    if (propertyToDelete) {
      try {
        await deleteProperty(propertyToDelete.id);
        showToast('Property deleted successfully!', 'success');
        setPropertyToDelete(null);
      } catch (error) {
        showToast((error as Error).message, 'error');
      }
    }
  };

  const handleAddUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingUnitRef.current) return;
    if (propertyForUnit) {
      isAddingUnitRef.current = true;
      try {
        await addUnit({ ...unitForm, propertyId: propertyForUnit.id });
        showToast('Unit added successfully!', 'success');
        setIsAddUnitOpen(false);
        setPropertyForUnit(null);
        resetUnitForm();
      } catch (error) {
        showToast((error as Error).message, 'error');
      } finally {
        isAddingUnitRef.current = false;
      }
    }
  };

  const handleEditUnit = (unit: Unit) => {
    setSelectedUnit(unit);
    setUnitForm({
      unitNumber: unit.unitNumber,
      bedrooms: unit.bedrooms,
      bathrooms: unit.bathrooms,
      squareFeet: unit.squareFeet,
      monthlyRent: unit.monthlyRent,
      description: unit.description || '',
      status: unit.status,
    });
    setIsEditUnitOpen(true);
  };

  const handleUpdateUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedUnit) {
      try {
        // Occupied and vacant are derived from whether the unit has a
        // tenancy, never stored by hand, so every save re-derives them here
        // instead of trusting whatever the form last held. That keeps a
        // stale stored value from ever disagreeing with what the page
        // displays. Manual hold statuses (maintenance, renovation,
        // owner_hold, unrentable) are the states a lease can't express, so
        // they are the only pieces of unitForm.status the owner chose.
        const isFormManualHold = unitForm.status === 'maintenance'
          || unitForm.status === 'renovation'
          || unitForm.status === 'owner_hold'
          || unitForm.status === 'unrentable';
        const status: Unit['status'] = isFormManualHold
          ? unitForm.status
          : (getUnitLease(selectedUnit.id) ? 'occupied' : 'vacant');
        await updateUnit({ ...selectedUnit, ...unitForm, status });
        showToast('Unit updated successfully!', 'success');
        setIsEditUnitOpen(false);
        setSelectedUnit(null);
        resetUnitForm();
      } catch (error) {
        showToast((error as Error).message, 'error');
      }
    }
  };

  const handleDeleteUnit = async () => {
    if (unitToDelete) {
      try {
        await deleteUnit(unitToDelete.id);
        // The server clears unitId on any lease that pointed at this unit
        // (ON DELETE SET NULL) so lease and payment history survive, but the
        // in-memory DELETE_UNIT reducer only removes the unit itself: it
        // does not touch leases. Without this refresh, a lease that used to
        // point here would keep showing a unitId for a unit that no longer
        // exists until the next full reload.
        await refreshData();
        showToast('Unit deleted successfully!', 'success');
        setUnitToDelete(null);
      } catch (error) {
        showToast((error as Error).message, 'error');
      }
    }
  };

  // Manual hold statuses (maintenance, renovation, owner_hold, unrentable) are
  // the only states the owner sets by hand. Occupied and vacant are always
  // derived from whether the unit currently has a lease. Setting "none" clears
  // the manual hold and falls back to the lease-derived status.
  const handleSetUnitStatus = async (unit: Unit, nextStatus: UnitStatus | 'none') => {
    const resolved: Unit['status'] = nextStatus === 'none'
      ? (getUnitLease(unit.id) ? 'occupied' : 'vacant')
      : nextStatus;
    try {
      await updateUnit({ ...unit, status: resolved });
      showToast(
        resolved === 'occupied' || resolved === 'vacant'
          ? 'Unit status cleared.'
          : `Unit marked as ${statusLabels[resolved].toLowerCase()}.`,
        'success'
      );
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
  };

  const totalUnits = units.length;
  const occupiedUnits = units.filter(u => !!getUnitLease(u.id)).length;
  const totalMonthlyRent = units.reduce((sum, u) => sum + u.monthlyRent, 0);

  const occupancyPct = totalUnits > 0 ? ((occupiedUnits / totalUnits) * 100).toFixed(0) : '0';

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Portfolio"
        title="Properties"
        actions={
          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-faint" />
              <input
                type="text"
                placeholder="Search..."
                className="w-48 sm:w-56 pl-10 pr-4 py-2 border border-line rounded-lg bg-surface text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-primary/10 focus:border-primary-line"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            {canCreateProperty && (
              <Button onClick={() => setIsAddPropertyOpen(true)}>
                <Plus className="h-4 w-4 mr-2" />
                Add Property
              </Button>
            )}
          </div>
        }
      />

      {/* Portfolio Summary — deep evergreen strip matching the dashboard hero. */}
      <div
        className="relative overflow-hidden rounded-2xl px-5 sm:px-7 py-5 shadow-[0_18px_40px_-20px_rgba(16,51,42,0.7)]"
        style={{ background: 'radial-gradient(120% 160% at 100% 0%, rgba(201,169,110,0.18) 0%, transparent 46%), linear-gradient(160deg, #123026 0%, #0b1f19 100%)' }}
      >
        <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
          <span className="absolute rounded-full" style={{ top: -60, right: -30, width: 240, height: 240, background: 'radial-gradient(circle, rgba(142,230,176,0.32) 0%, transparent 68%)', filter: 'blur(18px)' }} />
          <span className="absolute rounded-full" style={{ bottom: -80, left: '14%', width: 260, height: 260, background: 'radial-gradient(circle, rgba(45,160,140,0.24) 0%, transparent 70%)', filter: 'blur(20px)' }} />
        </div>
        <div className="relative z-10 grid grid-cols-2 lg:grid-cols-4 gap-5 lg:gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Properties</p>
            <p className="font-display text-[26px] leading-none font-semibold text-white tnum mt-1.5">{properties.length}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Total units</p>
            <p className="font-display text-[26px] leading-none font-semibold text-white tnum mt-1.5">{totalUnits}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Occupancy</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: '#8ee6b0' }}>{occupancyPct}%</p>
            <span className="mt-1.5 block text-[11px] text-white/50">{occupiedUnits} of {totalUnits} occupied</span>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Monthly revenue</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: '#e8cf9a' }}>{formatCurrency(totalMonthlyRent)}</p>
            <span className="mt-1.5 block text-[11px] text-white/50">Potential rent</span>
          </div>
        </div>
      </div>

      {/* Properties */}
      <div className="space-y-6">
        {filteredProperties.map(property => {
          const propertyUnits = getPropertyUnits(property.id);
          const occupiedCount = propertyUnits.filter(u => !!getUnitLease(u.id)).length;
          const vacantCount = propertyUnits.length - occupiedCount;
          const propUtilTypes = [...new Set(utilityAccounts.filter(u => u.propertyId === property.id).map(u => u.type))];
          const open = expanded.has(property.id);
          const propRent = propertyUnits.reduce((s, u) => s + u.monthlyRent, 0);

          return (
            <div key={property.id} className="rounded-2xl overflow-hidden shadow-sm hover:shadow-lg transition-shadow">
              {/* Property Header — rich gradient */}
              <div className="bg-gradient-to-br from-[#1e4a3a] via-[#24503f] to-[#2d6350] px-5 sm:px-6 py-5 sm:py-6 relative">
                {/* Subtle pattern overlay */}
                <div className="absolute inset-0 opacity-[0.04]" style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, white 1px, transparent 0)', backgroundSize: '24px 24px' }} />

                <div className="relative flex items-start justify-between gap-4">
                  {/* Property info */}
                  <button
                    type="button"
                    onClick={() => toggleProperty(property.id)}
                    aria-expanded={open}
                    className="flex items-start gap-3 sm:gap-4 min-w-0 text-left"
                  >
                    <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-white/15 backdrop-blur-sm grid place-items-center flex-shrink-0">
                      <Building2 className="h-6 w-6 sm:h-7 sm:w-7 text-white/90" />
                    </div>
                    <div className="min-w-0 pt-0.5">
                      <div className="flex items-center gap-2">
                        <h3 className="text-xl sm:text-2xl font-display font-semibold text-white truncate">{property.name}</h3>
                        <ChevronDown className={`h-4 w-4 text-white/50 flex-shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
                      </div>
                      <p className="text-sm text-white/70 truncate mt-0.5">{property.address}, {property.city}, {property.state} {property.zipCode}</p>
                      <div className="flex items-center gap-2 mt-3 flex-wrap">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-white bg-white/15 rounded-full px-2.5 py-1">
                          <DoorOpen className="h-3 w-3" />
                          {propertyUnits.length} {propertyUnits.length === 1 ? 'unit' : 'units'}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-200 bg-emerald-400/20 rounded-full px-2.5 py-1">
                          {occupiedCount} occupied
                        </span>
                        {vacantCount > 0 && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-200 bg-amber-400/20 rounded-full px-2.5 py-1">
                            {vacantCount} vacant
                          </span>
                        )}
                        {propRent > 0 && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-white/90 bg-white/10 rounded-full px-2.5 py-1 tnum">
                            {formatCurrency(propRent)}/mo
                          </span>
                        )}
                        {propUtilTypes.length > 0 && (
                          <span className="inline-flex items-center gap-1 text-white/60 bg-white/10 rounded-full px-2 py-1">
                            {propUtilTypes.map(t => { const M = UTILITY_META[t]; return M ? <M.icon key={t} className="h-3 w-3" /> : null; })}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  {/* Actions */}
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <Link to={`/properties/${property.id}`}>
                      <Button size="sm" variant="secondary" className="text-xs bg-white/15 border-white/20 text-white hover:bg-white/25">
                        <ExternalLink className="h-3 w-3 mr-1" />
                        Profile
                      </Button>
                    </Link>
                    {canCreateUnit && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="text-xs bg-white/15 border-white/20 text-white hover:bg-white/25"
                        onClick={() => {
                          setPropertyForUnit(property);
                          setIsAddUnitOpen(true);
                        }}
                      >
                        <Plus className="h-3 w-3 mr-1" />
                        Unit
                      </Button>
                    )}
                    {canEditProperty && (
                      <button
                        onClick={() => handleEditProperty(property)}
                        className="p-1.5 rounded-lg text-white/60 hover:text-white hover:bg-white/15 transition-colors"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canDeleteProperty && (
                      <button
                        onClick={() => setPropertyToDelete(property)}
                        className="p-1.5 rounded-lg text-white/60 hover:text-red-300 hover:bg-white/15 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {open && (
              <div className="bg-surface p-5 sm:p-6">
                {/* Units */}
                <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {propertyUnits.map(unit => {
                    const lease = getUnitLease(unit.id);
                    const occupants = lease ? getLeaseTenants(lease.id) : [];
                    // Derive display status: manual hold states are stored; occupied/vacant derived from lease.
                    const isManualHold = unit.status === 'maintenance' || unit.status === 'renovation'
                      || unit.status === 'owner_hold' || unit.status === 'unrentable';
                    const displayStatus: UnitStatus = isManualHold
                      ? unit.status
                      : (lease ? 'occupied' : 'vacant');
                    const accentColor = displayStatus === 'occupied'
                      ? 'border-l-positive'
                      : displayStatus === 'maintenance' || displayStatus === 'unrentable'
                        ? 'border-l-danger'
                        : displayStatus === 'renovation' || displayStatus === 'owner_hold'
                          ? 'border-l-[#94a3b8]'
                          : 'border-l-warning';
                    return (
                      <div
                        key={unit.id}
                        className={`border border-line border-l-[3px] ${accentColor} rounded-xl bg-white hover:shadow-md transition-all group`}
                      >
                        <div className="p-4">
                          {/* Unit header */}
                          <div className="flex items-center justify-between mb-3">
                            <div>
                              <span className="text-base font-semibold text-ink">Unit {unit.unitNumber}</span>
                              <div className="flex items-center gap-2 mt-0.5 text-xs text-muted">
                                <span>{unit.bedrooms} bed</span>
                                <span className="text-line">·</span>
                                <span>{unit.bathrooms} bath</span>
                                {unit.squareFeet > 0 && <>
                                  <span className="text-line">·</span>
                                  <span>{unit.squareFeet.toLocaleString()} sqft</span>
                                </>}
                              </div>
                            </div>
                            <div className="flex items-center gap-1">
                              <Badge variant={statusColors[displayStatus]} className="text-[10px] px-2">
                                {statusLabels[displayStatus]}
                              </Badge>
                              <div className="opacity-0 group-hover:opacity-100 transition-opacity flex gap-0.5">
                                {canEditUnit && (
                                  <button onClick={() => handleEditUnit(unit)} className="p-1 hover:bg-canvas rounded">
                                    <Edit2 className="h-3 w-3 text-muted" />
                                  </button>
                                )}
                                {canDeleteUnit && (
                                  <button onClick={() => setUnitToDelete(unit)} className="p-1 hover:bg-danger-soft rounded">
                                    <Trash2 className="h-3 w-3 text-danger" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Rent + Tenant */}
                          <div className="flex items-end justify-between pt-3 border-t border-line/60">
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-muted font-medium">Rent</p>
                              <p className="text-lg font-display font-semibold text-ink tnum">{formatCurrency(unit.monthlyRent)}</p>
                            </div>
                            <div className="text-right max-w-[150px]">
                              {lease ? (
                                <div className="flex items-center gap-1 text-xs justify-end flex-wrap">
                                  {occupants.length > 0 ? (
                                    occupants.map((t, i) => (
                                      <span key={t.id} className="whitespace-nowrap">
                                        <Link to={`/tenants/${t.id}`} className="text-primary hover:underline font-medium">
                                          {t.firstName} {t.lastName}
                                        </Link>{i < occupants.length - 1 ? ',' : ''}
                                      </span>
                                    ))
                                  ) : (
                                    <span className="text-muted italic">Occupant unknown</span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-xs text-faint italic">Available</span>
                              )}
                            </div>
                          </div>

                          {/* Lease details */}
                          {lease && (
                            <div className="mt-3 pt-3 border-t border-line/60 flex items-center justify-between text-xs">
                              <div className="flex items-center gap-1.5">
                                <Badge variant={leaseStatusBadge[lease.status]} className="text-[10px]">
                                  {leaseStatusLabel[lease.status]}
                                </Badge>
                                <span className="text-muted tnum">
                                  {lease.startDate ? formatDate(lease.startDate) : '—'} to {lease.endDate ? formatDate(lease.endDate) : '—'}
                                </span>
                              </div>
                              {lease.monthlyRent !== unit.monthlyRent && (
                                <span className="font-medium text-ink tnum">{formatCurrency(lease.monthlyRent)}</span>
                              )}
                            </div>
                          )}

                          {/* Unit status selector */}
                          {canEditUnit && (
                          <div className="mt-3 pt-2 border-t border-line/60">
                            <select
                              value={isManualHold ? unit.status : 'none'}
                              onChange={(e) => handleSetUnitStatus(unit, e.target.value as UnitStatus | 'none')}
                              className="w-full py-1.5 px-2 text-xs rounded-lg bg-canvas border border-line text-ink transition-colors cursor-pointer hover:bg-black/[0.03] focus:outline-none focus:ring-1 focus:ring-primary/10"
                            >
                              <option value="none">No hold (auto from lease)</option>
                              {MANUAL_UNIT_STATUSES.map(s => (
                                <option key={s.value} value={s.value}>{s.label}</option>
                              ))}
                            </select>
                          </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Utility accounts the landlord pays on this property */}
                <div className="mt-6 pt-6 border-t border-line">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-semibold flex items-center gap-2 text-ink text-sm">
                      <Zap className="h-4 w-4" />
                      Utilities
                    </h3>
                    {canEditProperty && (
                      <Button variant="outline" size="sm" onClick={() => openAddUtility(property)}>
                        <Plus className="h-4 w-4 mr-1.5" /> Add utility
                      </Button>
                    )}
                  </div>
                  {(() => {
                    const accts = utilityAccounts.filter(u => u.propertyId === property.id);
                    if (accts.length === 0) {
                      return <p className="text-sm text-muted">No utility accounts yet. Add the water, gas, and electric accounts you pay so the bills are quick to encode as expenses.</p>;
                    }
                    return (
                      <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                        {accts.map(acct => {
                          const meta = UTILITY_META[acct.type];
                          const Icon = meta.icon;
                          const unit = acct.unitId ? propertyUnits.find(u => u.id === acct.unitId) : undefined;
                          return (
                            <div key={acct.id} className="border border-line rounded-xl p-3.5 bg-white">
                              <div className="flex items-start justify-between">
                                <div className="flex items-center gap-2">
                                  <span className="w-8 h-8 rounded-lg bg-primary-soft text-primary grid place-items-center flex-shrink-0"><Icon className="h-4 w-4" /></span>
                                  <div>
                                    <p className="text-sm font-medium text-ink leading-tight">{meta.label}</p>
                                    {acct.provider && <p className="text-xs text-muted">{acct.provider}</p>}
                                  </div>
                                </div>
                                {canEditProperty && (
                                  <div className="flex gap-1">
                                    <button onClick={() => openEditUtility(property, acct)} className="p-1 hover:bg-black/[0.05] rounded" title="Edit"><Edit2 className="h-3.5 w-3.5 text-muted" /></button>
                                    <button onClick={() => setUtilityToDelete(acct)} className="p-1 hover:bg-danger-soft rounded" title="Remove"><Trash2 className="h-3.5 w-3.5 text-danger" /></button>
                                  </div>
                                )}
                              </div>
                              {acct.accountNumber && (
                                <div className="mt-2.5 flex items-center justify-between gap-2 bg-canvas rounded-lg px-2.5 py-1.5">
                                  <div className="min-w-0">
                                    <p className="text-[10px] uppercase tracking-wide text-faint">Account #</p>
                                    <p className="text-sm text-ink truncate tnum">{acct.accountNumber}</p>
                                  </div>
                                  <button onClick={() => copyAccountNumber(acct)} className="p-1.5 text-faint hover:text-primary hover:bg-primary-soft rounded-md flex-shrink-0" title="Copy account number">
                                    {copiedAccount === acct.id ? <Check className="h-3.5 w-3.5 text-positive" /> : <Copy className="h-3.5 w-3.5" />}
                                  </button>
                                </div>
                              )}
                              {(unit || acct.loginUrl || acct.notes) && (
                                <div className="mt-2 space-y-1 text-xs text-muted">
                                  {unit && <p>Serves Unit {unit.unitNumber}</p>}
                                  {acct.notes && <p className="whitespace-pre-wrap">{acct.notes}</p>}
                                  {acct.loginUrl && (
                                    <a href={acct.loginUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                                      <ExternalLink className="h-3 w-3" /> Pay online
                                    </a>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add Property Modal */}
      <Modal isOpen={isAddPropertyOpen} onClose={() => setIsAddPropertyOpen(false)} title="Add New Property">
        <form onSubmit={handleAddProperty} className="space-y-4">
          <TextInput label="Property Name" name="addPropName" required placeholder="e.g., Sunset Apartments"
            value={propertyForm.name} onChange={(e) => setPropertyForm({...propertyForm, name: e.target.value})} />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TextInput label="Address" name="addPropAddress" required placeholder="Street address"
              value={propertyForm.address} onChange={(e) => setPropertyForm({...propertyForm, address: e.target.value})} />
            <TextInput label="City" name="addPropCity" required placeholder="City"
              value={propertyForm.city} onChange={(e) => setPropertyForm({...propertyForm, city: e.target.value})} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TextInput label="State" name="addPropState" required placeholder="CA"
              value={propertyForm.state} onChange={(e) => setPropertyForm({...propertyForm, state: e.target.value})} />
            <TextInput label="ZIP Code" name="addPropZip" required placeholder="90001"
              value={propertyForm.zipCode} onChange={(e) => setPropertyForm({...propertyForm, zipCode: e.target.value})} />
          </div>

          <SelectInput label="Property Type" name="addPropType" required
            value={propertyForm.type} onChange={(e) => setPropertyForm({...propertyForm, type: e.target.value as Property['type']})}>
            <option value="apartment">Apartment</option>
            <option value="house">House</option>
            <option value="condo">Condo</option>
            <option value="townhouse">Townhouse</option>
            <option value="multi-family">Multi-Family</option>
          </SelectInput>

          <TextareaInput label="Description" name="addPropDesc" rows={3} placeholder="Brief description..."
            value={propertyForm.description} onChange={(e) => setPropertyForm({...propertyForm, description: e.target.value})} />

          <div className="pt-2 border-t border-line space-y-4">
            <div>
              <p className="text-sm font-medium text-ink">Purchase &amp; tax details</p>
              <p className="text-xs text-muted mt-0.5">Used to calculate depreciation on the Tax Report.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1">Purchase price</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">$</span>
                  <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                    value={propertyForm.purchasePrice} onChange={(e) => setPropertyForm({...propertyForm, purchasePrice: e.target.value})} placeholder="0.00" />
                </div>
              </div>
              <TextInput label="Purchase date" name="addPropPurchaseDate" type="date"
                value={propertyForm.purchaseDate} onChange={(e) => setPropertyForm({...propertyForm, purchaseDate: e.target.value})} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Land value (not depreciable)</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">$</span>
                <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                  value={propertyForm.landValue} onChange={(e) => setPropertyForm({...propertyForm, landValue: e.target.value})} placeholder="Leave blank to estimate 20% of price" />
              </div>
              <p className="text-xs text-muted mt-1">Land does not depreciate. Enter its assessed value from your county tax bill so only the building is depreciated. Blank assumes 20% of the price.</p>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Prior depreciation claimed</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">$</span>
                <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                  value={propertyForm.priorDepreciation} onChange={(e) => setPropertyForm({...propertyForm, priorDepreciation: e.target.value})} placeholder="0.00" />
              </div>
              <p className="text-xs text-muted mt-1">Total depreciation already claimed on prior tax returns before using this app. Leave blank or zero if none.</p>
            </div>
          </div>

          <div className="pt-2 border-t border-line space-y-4">
            <div>
              <p className="text-sm font-medium text-ink">Late fee policy</p>
              <p className="text-xs text-muted mt-0.5">Configure automatic late fees for this property. Tenants must also have late fees enabled on their lease.</p>
            </div>
            <SelectInput label="Jurisdiction" name="addPropJurisdiction"
              value={propertyForm.lateFeeJurisdiction} onChange={(e) => {
                const v = e.target.value;
                const updates: Partial<typeof propertyForm> = { lateFeeJurisdiction: v };
                if (v === 'chicago_rlto') updates.lateFeeGraceDays = '5';
                else if (v === 'cook_county_rtlo') updates.lateFeeGraceDays = '5';
                setPropertyForm({...propertyForm, ...updates});
              }}>
              <option value="">No jurisdiction (manual amount)</option>
              <option value="chicago_rlto">Chicago, IL (RLTO)</option>
              <option value="cook_county_rtlo">Cook County, IL (RTLO)</option>
              <option value="">Other / no local cap</option>
            </SelectInput>
            {propertyForm.lateFeeJurisdiction === 'chicago_rlto' && (
              <p className="text-xs text-muted -mt-2">Legal max per RLTO sec. 5-12-140: $10 + 5% of rent above $500. Grace period minimum 5 days.</p>
            )}
            {propertyForm.lateFeeJurisdiction === 'cook_county_rtlo' && (
              <p className="text-xs text-muted -mt-2">Legal max per Cook County RTLO: $10 + 5% of rent above $1,000. Grace period minimum 5 days.</p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1">Late fee amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">{propertyForm.lateFeeType === 'flat' ? '$' : '%'}</span>
                  <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                    value={propertyForm.lateFeeAmount} onChange={(e) => setPropertyForm({...propertyForm, lateFeeAmount: e.target.value})} placeholder="0.00" />
                </div>
                {propertyForm.lateFeeJurisdiction && (
                  <p className="text-xs text-muted mt-1">Set your contract amount here. Leave blank to use the legal maximum.</p>
                )}
              </div>
              <SelectInput label="Fee type" name="addPropLateFeeType"
                value={propertyForm.lateFeeType} onChange={(e) => setPropertyForm({...propertyForm, lateFeeType: e.target.value as 'flat' | 'percent'})}>
                <option value="flat">Flat ($)</option>
                <option value="percent">Percent of rent (%)</option>
              </SelectInput>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Grace period (days)</label>
              <input type="number" min="0" max="30" step="1" className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                value={propertyForm.lateFeeGraceDays} onChange={(e) => setPropertyForm({...propertyForm, lateFeeGraceDays: e.target.value})} />
              {(propertyForm.lateFeeJurisdiction === 'chicago_rlto' || propertyForm.lateFeeJurisdiction === 'cook_county_rtlo') && (
                <p className="text-xs text-muted mt-1">Minimum 5 days required by ordinance.</p>
              )}
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Effective date (auto assessment starts this month)</label>
            <input type="month" className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
              value={propertyForm.lateFeeEffectiveDate ? propertyForm.lateFeeEffectiveDate.slice(0, 7) : ''}
              onChange={(e) => setPropertyForm({...propertyForm, lateFeeEffectiveDate: e.target.value ? e.target.value + '-01' : ''})} />
            <p className="text-xs text-muted mt-1">Leave blank to assess immediately once enabled on a lease.</p>
          </div>

          <div className="flex gap-3 pt-4">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setIsAddPropertyOpen(false)}>Cancel</Button>
            <Button type="submit" className="flex-1">Add Property</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Property Modal */}
      <Modal isOpen={isEditPropertyOpen} onClose={() => setIsEditPropertyOpen(false)} title="Edit Property">
        <form onSubmit={handleUpdateProperty} className="space-y-4">
          <TextInput label="Property Name" name="editPropName" required
            value={propertyForm.name} onChange={(e) => setPropertyForm({...propertyForm, name: e.target.value})} />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TextInput label="Address" name="editPropAddress" required
              value={propertyForm.address} onChange={(e) => setPropertyForm({...propertyForm, address: e.target.value})} />
            <TextInput label="City" name="editPropCity" required
              value={propertyForm.city} onChange={(e) => setPropertyForm({...propertyForm, city: e.target.value})} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TextInput label="State" name="editPropState" required
              value={propertyForm.state} onChange={(e) => setPropertyForm({...propertyForm, state: e.target.value})} />
            <TextInput label="ZIP Code" name="editPropZip" required
              value={propertyForm.zipCode} onChange={(e) => setPropertyForm({...propertyForm, zipCode: e.target.value})} />
          </div>

          <SelectInput label="Property Type" name="editPropType" required
            value={propertyForm.type} onChange={(e) => setPropertyForm({...propertyForm, type: e.target.value as Property['type']})}>
            <option value="apartment">Apartment</option>
            <option value="house">House</option>
            <option value="condo">Condo</option>
            <option value="townhouse">Townhouse</option>
            <option value="multi-family">Multi-Family</option>
          </SelectInput>

          <TextareaInput label="Description" name="editPropDesc" rows={3}
            value={propertyForm.description} onChange={(e) => setPropertyForm({...propertyForm, description: e.target.value})} />

          <div className="pt-2 border-t border-line space-y-4">
            <div>
              <p className="text-sm font-medium text-ink">Purchase &amp; tax details</p>
              <p className="text-xs text-muted mt-0.5">Used to calculate depreciation on the Tax Report.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1">Purchase price</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">$</span>
                  <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                    value={propertyForm.purchasePrice} onChange={(e) => setPropertyForm({...propertyForm, purchasePrice: e.target.value})} placeholder="0.00" />
                </div>
              </div>
              <TextInput label="Purchase date" name="editPropPurchaseDate" type="date"
                value={propertyForm.purchaseDate} onChange={(e) => setPropertyForm({...propertyForm, purchaseDate: e.target.value})} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Land value (not depreciable)</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">$</span>
                <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                  value={propertyForm.landValue} onChange={(e) => setPropertyForm({...propertyForm, landValue: e.target.value})} placeholder="Leave blank to estimate 20% of price" />
              </div>
              <p className="text-xs text-muted mt-1">Land does not depreciate. Enter its assessed value from your county tax bill so only the building is depreciated. Blank assumes 20% of the price.</p>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Prior depreciation claimed</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">$</span>
                <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                  value={propertyForm.priorDepreciation} onChange={(e) => setPropertyForm({...propertyForm, priorDepreciation: e.target.value})} placeholder="0.00" />
              </div>
              <p className="text-xs text-muted mt-1">Total depreciation already claimed on prior tax returns before using this app. Leave blank or zero if none.</p>
            </div>
          </div>

          <div className="pt-2 border-t border-line space-y-4">
            <div>
              <p className="text-sm font-medium text-ink">Late fee policy</p>
              <p className="text-xs text-muted mt-0.5">Configure automatic late fees for this property. Tenants must also have late fees enabled on their lease.</p>
            </div>
            <SelectInput label="Jurisdiction" name="editPropJurisdiction"
              value={propertyForm.lateFeeJurisdiction} onChange={(e) => {
                const v = e.target.value;
                const updates: Partial<typeof propertyForm> = { lateFeeJurisdiction: v };
                if (v === 'chicago_rlto') updates.lateFeeGraceDays = '5';
                else if (v === 'cook_county_rtlo') updates.lateFeeGraceDays = '5';
                setPropertyForm({...propertyForm, ...updates});
              }}>
              <option value="">No jurisdiction (manual amount)</option>
              <option value="chicago_rlto">Chicago, IL (RLTO)</option>
              <option value="cook_county_rtlo">Cook County, IL (RTLO)</option>
              <option value="">Other / no local cap</option>
            </SelectInput>
            {propertyForm.lateFeeJurisdiction === 'chicago_rlto' && (
              <p className="text-xs text-muted -mt-2">Legal max per RLTO sec. 5-12-140: $10 + 5% of rent above $500. Grace period minimum 5 days.</p>
            )}
            {propertyForm.lateFeeJurisdiction === 'cook_county_rtlo' && (
              <p className="text-xs text-muted -mt-2">Legal max per Cook County RTLO: $10 + 5% of rent above $1,000. Grace period minimum 5 days.</p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1">Late fee amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">{propertyForm.lateFeeType === 'flat' ? '$' : '%'}</span>
                  <input type="number" min="0" step="0.01" className="w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                    value={propertyForm.lateFeeAmount} onChange={(e) => setPropertyForm({...propertyForm, lateFeeAmount: e.target.value})} placeholder="0.00" />
                </div>
                {propertyForm.lateFeeJurisdiction && (
                  <p className="text-xs text-muted mt-1">Set your contract amount here. Leave blank to use the legal maximum.</p>
                )}
              </div>
              <SelectInput label="Fee type" name="editPropLateFeeType"
                value={propertyForm.lateFeeType} onChange={(e) => setPropertyForm({...propertyForm, lateFeeType: e.target.value as 'flat' | 'percent'})}>
                <option value="flat">Flat ($)</option>
                <option value="percent">Percent of rent (%)</option>
              </SelectInput>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Grace period (days)</label>
              <input type="number" min="0" max="30" step="1" className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
                value={propertyForm.lateFeeGraceDays} onChange={(e) => setPropertyForm({...propertyForm, lateFeeGraceDays: e.target.value})} />
              {(propertyForm.lateFeeJurisdiction === 'chicago_rlto' || propertyForm.lateFeeJurisdiction === 'cook_county_rtlo') && (
                <p className="text-xs text-muted mt-1">Minimum 5 days required by ordinance.</p>
              )}
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Effective date (auto assessment starts this month)</label>
            <input type="month" className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-primary/10"
              value={propertyForm.lateFeeEffectiveDate ? propertyForm.lateFeeEffectiveDate.slice(0, 7) : ''}
              onChange={(e) => setPropertyForm({...propertyForm, lateFeeEffectiveDate: e.target.value ? e.target.value + '-01' : ''})} />
            <p className="text-xs text-muted mt-1">Leave blank to assess immediately once enabled on a lease.</p>
          </div>

          <div className="flex gap-3 pt-4">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setIsEditPropertyOpen(false)}>Cancel</Button>
            <Button type="submit" className="flex-1">Update Property</Button>
          </div>
        </form>
      </Modal>

      {/* Add Unit Modal */}
      <Modal isOpen={isAddUnitOpen} onClose={() => setIsAddUnitOpen(false)} title={propertyForUnit ? `Add Unit to ${propertyForUnit.name}` : 'Add Unit'}>
        <form onSubmit={handleAddUnit} className="space-y-4">
          <TextInput label="Unit Number" name="addUnitNumber" required placeholder="e.g., 101, A, 2B"
            value={unitForm.unitNumber} onChange={(e) => setUnitForm({...unitForm, unitNumber: e.target.value})} />

          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Bedrooms" name="addUnitBed" type="number" required min={0}
              value={unitForm.bedrooms} onChange={(e) => setUnitForm({...unitForm, bedrooms: parseInt(e.target.value)})} />
            <TextInput label="Bathrooms" name="addUnitBath" type="number" required min={0} step={0.5}
              value={unitForm.bathrooms} onChange={(e) => setUnitForm({...unitForm, bathrooms: parseFloat(e.target.value)})} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Square Feet" name="addUnitSqft" type="number" required min={0}
              value={unitForm.squareFeet} onChange={(e) => setUnitForm({...unitForm, squareFeet: parseInt(e.target.value)})} />
            <TextInput label="Monthly Rent" name="addUnitRent" type="number" required min={0}
              value={unitForm.monthlyRent} onChange={(e) => setUnitForm({...unitForm, monthlyRent: parseInt(e.target.value)})} />
          </div>

          <TextareaInput label="Description" name="addUnitDesc" rows={2} placeholder="Unit description..."
            value={unitForm.description} onChange={(e) => setUnitForm({...unitForm, description: e.target.value})} />
          
          <div className="flex gap-3 pt-4">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setIsAddUnitOpen(false)}>Cancel</Button>
            <Button type="submit" className="flex-1">Add Unit</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Unit Modal */}
      <Modal isOpen={isEditUnitOpen} onClose={() => setIsEditUnitOpen(false)} title="Edit Unit">
        <form onSubmit={handleUpdateUnit} className="space-y-4">
          <TextInput label="Unit Number" name="editUnitNumber" required
            value={unitForm.unitNumber} onChange={(e) => setUnitForm({...unitForm, unitNumber: e.target.value})} />

          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Bedrooms" name="editUnitBed" type="number" required min={0}
              value={unitForm.bedrooms} onChange={(e) => setUnitForm({...unitForm, bedrooms: parseInt(e.target.value)})} />
            <TextInput label="Bathrooms" name="editUnitBath" type="number" required min={0} step={0.5}
              value={unitForm.bathrooms} onChange={(e) => setUnitForm({...unitForm, bathrooms: parseFloat(e.target.value)})} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Square Feet" name="editUnitSqft" type="number" required min={0}
              value={unitForm.squareFeet} onChange={(e) => setUnitForm({...unitForm, squareFeet: parseInt(e.target.value)})} />
            <TextInput label="Monthly Rent" name="editUnitRent" type="number" required min={0}
              value={unitForm.monthlyRent} onChange={(e) => setUnitForm({...unitForm, monthlyRent: parseInt(e.target.value)})} />
          </div>

          <SelectInput label="Unit Hold Status" name="editUnitHoldStatus"
            hint="Occupied and vacant are set automatically from the unit's current tenancy. Hold statuses override that."
            value={
              unitForm.status === 'maintenance' || unitForm.status === 'renovation'
                || unitForm.status === 'owner_hold' || unitForm.status === 'unrentable'
                ? unitForm.status
                : 'none'
            }
            onChange={(e) => {
              const v = e.target.value;
              setUnitForm({
                ...unitForm,
                status: v === 'none'
                  ? (selectedUnit && getUnitLease(selectedUnit.id) ? 'occupied' : 'vacant')
                  : v as UnitStatus,
              });
            }}>
            <option value="none">None (auto from lease)</option>
            {MANUAL_UNIT_STATUSES.map(s => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </SelectInput>

          <div className="flex gap-3 pt-4">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setIsEditUnitOpen(false)}>Cancel</Button>
            <Button type="submit" className="flex-1">Update Unit</Button>
          </div>
        </form>
      </Modal>

      {/* Delete Property Confirmation */}
      <ConfirmDialog
        isOpen={!!propertyToDelete}
        onClose={() => setPropertyToDelete(null)}
        onConfirm={handleDeleteProperty}
        title="Delete Property"
        message={`Are you sure you want to delete "${propertyToDelete?.name}"? This will also delete all associated units and cannot be undone.`}
        confirmText="Delete"
        variant="danger"
      />

      {/* Delete Unit Confirmation */}
      <ConfirmDialog
        isOpen={!!unitToDelete}
        onClose={() => setUnitToDelete(null)}
        onConfirm={handleDeleteUnit}
        title="Delete Unit"
        message={
          unitToDelete && getUnitLease(unitToDelete.id)
            ? `Unit ${unitToDelete.unitNumber} has a current tenancy. Deleting the unit will not end that tenancy: the lease and its payment history will remain, but they will no longer be linked to a unit. This cannot be undone. Continue?`
            : `Are you sure you want to delete Unit ${unitToDelete?.unitNumber}? This action cannot be undone.`
        }
        confirmText="Delete"
        variant="danger"
      />

      {/* Add/Edit Utility Account Modal */}
      <Modal
        isOpen={utilityModalOpen}
        onClose={() => setUtilityModalOpen(false)}
        title={editingUtility ? 'Edit Utility Account' : `Add Utility${utilityProperty ? ` to ${utilityProperty.name}` : ''}`}
      >
        <form onSubmit={handleSaveUtility} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <SelectInput label="Type" name="utilityType" required
              value={utilityForm.type} onChange={(e) => setUtilityForm({ ...utilityForm, type: e.target.value as UtilityType })}>
              <option value="electric">Electric</option>
              <option value="water">Water</option>
              <option value="gas">Gas</option>
            </SelectInput>
            <SelectInput label="Serves unit (optional)" name="utilityUnit"
              value={utilityForm.unitId} onChange={(e) => setUtilityForm({ ...utilityForm, unitId: e.target.value })}>
              <option value="">Whole property</option>
              {utilityProperty && getPropertyUnits(utilityProperty.id).map(u => (
                <option key={u.id} value={u.id}>Unit {u.unitNumber}</option>
              ))}
            </SelectInput>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TextInput label="Provider" name="utilityProvider" placeholder="e.g., ComEd, Nicor Gas"
              value={utilityForm.provider} onChange={(e) => setUtilityForm({ ...utilityForm, provider: e.target.value })} />
            <TextInput label="Account number" name="utilityAccount" placeholder="Account #"
              value={utilityForm.accountNumber} onChange={(e) => setUtilityForm({ ...utilityForm, accountNumber: e.target.value })} />
          </div>
          <TextInput label="Pay-online URL (optional)" name="utilityUrl" type="url" placeholder="https://"
            value={utilityForm.loginUrl} onChange={(e) => setUtilityForm({ ...utilityForm, loginUrl: e.target.value })} />
          <TextareaInput label="Notes (optional)" name="utilityNotes" rows={2} placeholder="Meter number, autopay, etc."
            value={utilityForm.notes} onChange={(e) => setUtilityForm({ ...utilityForm, notes: e.target.value })} />
          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setUtilityModalOpen(false)}>Cancel</Button>
            <Button type="submit" className="flex-1">{editingUtility ? 'Save Changes' : 'Add Utility'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={!!utilityToDelete}
        onClose={() => setUtilityToDelete(null)}
        onConfirm={handleDeleteUtility}
        title="Remove utility account"
        message={`Remove the ${utilityToDelete ? UTILITY_META[utilityToDelete.type].label.toLowerCase() : ''} account${utilityToDelete?.provider ? ` (${utilityToDelete.provider})` : ''}? This only removes the reference details, not any expenses.`}
        confirmText="Remove"
        variant="danger"
      />
    </div>
  );
}
