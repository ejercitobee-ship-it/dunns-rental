import { useState, useEffect } from 'react';
import {
  Settings as SettingsIcon,
  Building2,
  DollarSign,
  Bell,
  Save,
  Mail,
  Smartphone,
  CreditCard,
  Users,
  Check,
  Plus,
  Trash2,
  Edit2,
  ChevronDown,
  ChevronRight,
  Cloud,
  FileSpreadsheet,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
  Receipt,
  FileText,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';
import { settingsApi, googleApi, rentSheetApi, adminApi, authApi } from '../lib/api';
import { SYSTEM_PERMISSIONS } from '../types/auth';
import { DocumentTemplatesSection } from '../components/DocumentTemplatesSection';
import type { Role } from '../types/auth';
import { QRCodeSVG } from 'qrcode.react';
import { formatPhone } from '../lib/utils';
import { EmailInput } from '../components/ui/EmailInput';

export function Settings() {
  const { showToast } = useToast();
  const { roles, updateRole, addRole, deleteRole, hasPermission } = useAuth();
  const [activeTab, setActiveTab] = useState('company');
  const [expandedRole, setExpandedRole] = useState<string | null>(null);
  const [isRoleModalOpen, setIsRoleModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<Role | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ type: 'migrateDocs' | 'deleteRole'; roleId?: string } | null>(null);
  const [driveConnected, setDriveConnected] = useState<boolean | null>(null);
  const [isDriveWorking, setIsDriveWorking] = useState(false);
  const [rentSheetUrl, setRentSheetUrl] = useState<string | null>(null);
  const [isSyncingSheet, setIsSyncingSheet] = useState(false);

  const [companySettings, setCompanySettings] = useState({
    companyName: 'MH Dunn Property',
    address: '',
    city: '',
    state: '',
    zipCode: '',
    phone: '',
    email: 'info@mhdunnproperty.net',
    taxId: '',
  });

  const [rentSettings, setRentSettings] = useState({
    lateFeeAmount: 75,
    lateFeeDay: 5,
    gracePeriod: 3,
    defaultLeaseTerm: 12,
    securityDepositMultiplier: 2,
    paymentInstructions: '',
    pastDueMonths: 2,
    rentDueDay: 1,
  });

  const [notificationSettings, setNotificationSettings] = useState({
    emailNotifications: true,
    smsNotifications: false,
    rentReminders: true,
    leaseExpiryAlerts: true,
    maintenanceAlerts: true,
    paymentConfirmations: true,
    smsPaymentPrompt: true,
  });

  const [financeSettings, setFinanceSettings] = useState({
    capitalThreshold: 2500,
  });

  const [roleForm, setRoleForm] = useState({
    name: '',
    description: '',
    permissions: [] as string[],
  });

  const [isSaving, setIsSaving] = useState(false);

  // Load saved settings from the server on mount.
  useEffect(() => {
    let active = true;
    settingsApi
      .get()
      .then((data) => {
        if (!active || !data) return;
        if (data.company) setCompanySettings(data.company);
        if (data.rent) setRentSettings(data.rent);
        if (data.notifications) setNotificationSettings(n => ({ ...n, ...data.notifications }));
        if (data.finances) setFinanceSettings(data.finances);
      })
      .catch(() => {
        // Leave defaults in place if the load fails.
      });
    return () => {
      active = false;
    };
  }, []);

  // Load whether Google Drive is connected.
  useEffect(() => {
    let active = true;
    googleApi
      .status()
      .then((data) => {
        if (!active || !data) return;
        setDriveConnected(Boolean(data.connected));
      })
      .catch(() => {
        // Leave the state unknown if the check fails.
      });
    return () => {
      active = false;
    };
  }, []);

  // Load the master rent spreadsheet's link (if it exists yet). Gated on
  // finances_view like the endpoint; a user without it just won't see the row.
  useEffect(() => {
    if (!hasPermission('finances_view')) return;
    let active = true;
    rentSheetApi
      .get()
      .then((data) => {
        if (!active || !data) return;
        setRentSheetUrl(data.url);
      })
      .catch(() => {
        // Leave the link hidden if the check fails.
      });
    return () => {
      active = false;
    };
  }, [hasPermission]);

  // The Google OAuth callback redirects back here with ?drive=connected,
  // ?drive=cancelled, or ?drive=failed. Toast it once, then clear the query
  // param so a refresh does not toast again.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('drive');
    if (!result) return;

    if (result === 'connected') {
      showToast('Connected to Google Drive.', 'success');
      // A one-time reaction to the OAuth redirect param on mount, not a render
      // loop; the rule is conservative here.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDriveConnected(true);
    } else if (result === 'cancelled') {
      showToast('Google Drive connection was cancelled.', 'info');
    } else if (result === 'failed') {
      showToast('Could not connect to Google Drive. Please try again.', 'error');
    }

    params.delete('drive');
    const query = params.toString();
    const newUrl = `${window.location.pathname}${query ? `?${query}` : ''}`;
    window.history.replaceState({}, '', newUrl);
  }, [showToast]);

  const handleConnectDrive = () => {
    // Full page navigation on purpose: this is an OAuth flow and has to
    // leave the app to reach Google. A fetch would follow the redirect
    // itself and fail silently.
    window.location.href = '/api/google/connect';
  };

  const handleDisconnectDrive = async () => {
    setIsDriveWorking(true);
    try {
      await googleApi.disconnect();
      setDriveConnected(false);
      showToast('Disconnected from Google Drive.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to disconnect Google Drive', 'error');
    } finally {
      setIsDriveWorking(false);
    }
  };

  const [isMigratingDocs, setIsMigratingDocs] = useState(false);
  const handleMigrateDocFolders = async () => {
    setIsMigratingDocs(true);
    try {
      const { moved, foldersNested } = await adminApi.migrateDocFolders();
      showToast(`Done. Organized ${moved} document${moved === 1 ? '' : 's'} into ${foldersNested} tenant folder${foldersNested === 1 ? '' : 's'} under their units.`, 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not reorganize document folders.', 'error');
    } finally {
      setIsMigratingDocs(false);
    }
  };

  const handleSyncSheet = async () => {
    setIsSyncingSheet(true);
    try {
      const { url } = await rentSheetApi.sync();
      setRentSheetUrl(url);
      showToast('Rent spreadsheet updated.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to sync the rent spreadsheet', 'error');
    } finally {
      setIsSyncingSheet(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await settingsApi.update({
        company: companySettings,
        rent: rentSettings,
        notifications: notificationSettings,
        finances: financeSettings,
      });
      showToast('Settings saved successfully!', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to save settings', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleTogglePermission = async (roleId: string, permissionId: string) => {
    // Super admin always has every permission; its list is not editable.
    if (roleId === 'super_admin') return;
    const role = roles.find(r => r.id === roleId);
    if (!role) return;

    const hadPermission = role.permissions.includes(permissionId);
    const newPermissions = hadPermission
      ? role.permissions.filter(p => p !== permissionId)
      : [...role.permissions, permissionId];

    try {
      await updateRole({ ...role, permissions: newPermissions });
      showToast(`Permission ${hadPermission ? 'removed' : 'added'}`, 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to update permission', 'error');
    }
  };

  const handleAddRole = async () => {
    if (!roleForm.name.trim()) return;
    try {
      await addRole({
        name: roleForm.name,
        description: roleForm.description,
        permissions: roleForm.permissions,
      });
      setRoleForm({ name: '', description: '', permissions: [] });
      setIsRoleModalOpen(false);
      showToast('Role created successfully!', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to create role', 'error');
    }
  };

  const handleDeleteRole = async (roleId: string) => {
    try {
      await deleteRole(roleId);
      showToast('Role deleted!', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to delete role', 'error');
    }
  };

  const handleEditRole = (role: Role) => {
    setEditingRole(role);
    setRoleForm({
      name: role.name,
      description: role.description,
      permissions: [...role.permissions],
    });
    setIsRoleModalOpen(true);
  };

  const handleUpdateRole = async () => {
    if (!editingRole || !roleForm.name.trim()) return;
    try {
      await updateRole({
        ...editingRole,
        name: roleForm.name,
        description: roleForm.description,
        permissions: roleForm.permissions,
      });
      setEditingRole(null);
      setRoleForm({ name: '', description: '', permissions: [] });
      setIsRoleModalOpen(false);
      showToast('Role updated successfully!', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Failed to update role', 'error');
    }
  };

  const toggleRolePermission = (permissionId: string) => {
    setRoleForm(prev => ({
      ...prev,
      permissions: prev.permissions.includes(permissionId)
        ? prev.permissions.filter(p => p !== permissionId)
        : [...prev.permissions, permissionId],
    }));
  };

  const tabs = [
    { id: 'company', label: 'Company', icon: Building2 },
    { id: 'rent', label: 'Rent', icon: DollarSign },
    { id: 'finances', label: 'Finances', icon: Receipt },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'security', label: 'Security', icon: ShieldCheck },
    { id: 'team-access', label: 'Team Access', icon: Users },
    { id: 'templates', label: 'Templates', icon: FileText },
  ];

  const moduleColors: Record<string, string> = {
    dashboard: 'bg-primary-soft text-primary',
    properties: 'bg-positive-soft text-emerald-800',
    tenants: 'bg-primary-soft text-violet-800',
    rents: 'bg-warning-soft text-amber-800',
    finances: 'bg-primary-soft text-cyan-800',
    users: 'bg-rose-100 text-rose-800',
    settings: 'bg-[#efece5] text-ink',
  };

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Administration" title="Settings" />

      <div className="rounded-xl border border-line bg-surface p-1 inline-flex overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all flex items-center gap-2 whitespace-nowrap ${
              activeTab === tab.id
                ? 'bg-primary text-white shadow-sm'
                : 'text-muted hover:text-ink'
            }`}
            onClick={() => setActiveTab(tab.id)}
          >
            <tab.icon className="h-4 w-4" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Company Settings */}
      {activeTab === 'company' && (
        <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Building2 className="h-5 w-5" />
              Company Information
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Company Name</label>
                <input
                  type="text"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={companySettings.companyName}
                  onChange={(e) => setCompanySettings({...companySettings, companyName: e.target.value})}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Tax ID (EIN)</label>
                <input
                  type="text"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={companySettings.taxId}
                  onChange={(e) => setCompanySettings({...companySettings, taxId: e.target.value})}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Address</label>
              <input
                type="text"
                className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                value={companySettings.address}
                onChange={(e) => setCompanySettings({...companySettings, address: e.target.value})}
              />
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">City</label>
                <input
                  type="text"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={companySettings.city}
                  onChange={(e) => setCompanySettings({...companySettings, city: e.target.value})}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">State</label>
                <input
                  type="text"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={companySettings.state}
                  onChange={(e) => setCompanySettings({...companySettings, state: e.target.value})}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">ZIP Code</label>
                <input
                  type="text"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={companySettings.zipCode}
                  onChange={(e) => setCompanySettings({...companySettings, zipCode: e.target.value})}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Phone</label>
                <input
                  type="tel"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={formatPhone(companySettings.phone)}
                  onChange={(e) => setCompanySettings({...companySettings, phone: e.target.value.replace(/\D/g, '').slice(0, 10)})}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Email</label>
                <EmailInput
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={companySettings.email}
                  onChange={(e) => setCompanySettings({...companySettings, email: e.target.value})}
                />
              </div>
            </div>

            <Button onClick={handleSave} className="mt-4" disabled={isSaving}>
              <Save className="h-4 w-4 mr-2" />
              {isSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Cloud className="h-5 w-5" />
              Document Storage
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted">
              Tenant documents are stored in your Google Drive, organized as Property &amp; Unit → Tenant name, so each tenant's files stay separate even as tenants come and go. Only files this app creates are visible to it. It cannot see the rest of your Drive.
            </p>

            {driveConnected === null ? (
              <p className="text-sm text-muted">Checking connection.</p>
            ) : driveConnected ? (
              <>
              <div className="flex items-center justify-between gap-4 p-4 border border-line rounded-lg bg-canvas">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-positive-soft flex items-center justify-center flex-shrink-0">
                    <Check className="h-4 w-4 text-positive" />
                  </div>
                  <div>
                    <p className="font-medium text-ink">Connected to Google Drive</p>
                    <p className="text-sm text-muted">Tenant documents are saved to Drive automatically.</p>
                  </div>
                </div>
                {hasPermission('settings_edit') && (
                  <Button variant="outline" onClick={handleDisconnectDrive} disabled={isDriveWorking}>
                    {isDriveWorking ? 'Disconnecting.' : 'Disconnect'}
                  </Button>
                )}
              </div>

              {hasPermission('documents_drive') && (
                <div className="flex items-center justify-between gap-4 p-4 border border-line rounded-lg bg-canvas">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-primary-soft flex items-center justify-center flex-shrink-0">
                      <Cloud className="h-4 w-4 text-primary" />
                    </div>
                    <div>
                      <p className="font-medium text-ink">Organize documents by unit and tenant</p>
                      <p className="text-sm text-muted">Reorganize existing documents into Property/Unit → Tenant folders. Safe to run once.</p>
                    </div>
                  </div>
                  <Button variant="outline" onClick={() => setConfirmAction({ type: 'migrateDocs' })} disabled={isMigratingDocs} className="flex-shrink-0">
                    {isMigratingDocs ? 'Organizing…' : 'Organize now'}
                  </Button>
                </div>
              )}

              {hasPermission('finances_view') && (
                <div className="flex items-center justify-between gap-4 p-4 border border-line rounded-lg bg-canvas">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-primary-soft flex items-center justify-center flex-shrink-0">
                      <FileSpreadsheet className="h-4 w-4 text-primary" />
                    </div>
                    <div>
                      <p className="font-medium text-ink">Master rent spreadsheet</p>
                      <p className="text-sm text-muted">A Google Sheet in your Drive that mirrors every tenant and rent payment. It updates automatically.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {rentSheetUrl && (
                      <Button
                        variant="outline"
                        onClick={() => window.open(rentSheetUrl, '_blank', 'noopener,noreferrer')}
                      >
                        <ExternalLink className="h-4 w-4 mr-2" />
                        Open
                      </Button>
                    )}
                    <Button variant="outline" onClick={handleSyncSheet} disabled={isSyncingSheet}>
                      <RefreshCw className={`h-4 w-4 mr-2 ${isSyncingSheet ? 'animate-spin' : ''}`} />
                      {isSyncingSheet ? 'Syncing.' : 'Sync now'}
                    </Button>
                  </div>
                </div>
              )}
              </>
            ) : (
              <div className="flex items-center justify-between gap-4 p-4 border border-line rounded-lg bg-canvas">
                <div>
                  <p className="font-medium text-ink">Not connected</p>
                  <p className="text-sm text-muted">Connect Google Drive so tenant documents have somewhere to go.</p>
                </div>
                {hasPermission('settings_edit') && (
                  <Button onClick={handleConnectDrive}>
                    Connect Google Drive
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        </div>
      )}

      {/* Rent Settings */}
      {activeTab === 'rent' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <DollarSign className="h-5 w-5" />
              Rent Settings
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Late Fee Amount ($)</label>
                <input
                  type="number"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={rentSettings.lateFeeAmount}
                  onChange={(e) => setRentSettings({...rentSettings, lateFeeAmount: parseInt(e.target.value)})}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Late Fee Applied After (Day)</label>
                <input
                  type="number"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={rentSettings.lateFeeDay}
                  onChange={(e) => setRentSettings({...rentSettings, lateFeeDay: parseInt(e.target.value)})}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Grace Period (Days)</label>
                <input
                  type="number"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={rentSettings.gracePeriod}
                  onChange={(e) => setRentSettings({...rentSettings, gracePeriod: parseInt(e.target.value)})}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Default Lease Term (Months)</label>
                <input
                  type="number"
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                  value={rentSettings.defaultLeaseTerm}
                  onChange={(e) => setRentSettings({...rentSettings, defaultLeaseTerm: parseInt(e.target.value)})}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Rent due day (Day of month)</label>
              <input
                type="number"
                min={1}
                max={31}
                className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                value={rentSettings.rentDueDay}
                onChange={(e) => setRentSettings({...rentSettings, rentDueDay: Math.min(31, Math.max(1, parseInt(e.target.value) || 1))})}
              />
              <p className="text-xs text-muted">Rent is shown to tenants as due on this day each month, and the automatic reminder is sent that morning. Set to 1 for the 1st of the month.</p>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Flag past due after (Months)</label>
              <input
                type="number"
                min={1}
                className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                value={rentSettings.pastDueMonths}
                onChange={(e) => setRentSettings({...rentSettings, pastDueMonths: Math.max(1, parseInt(e.target.value) || 1)})}
              />
              <p className="text-xs text-muted">A tenancy is flagged as past due, on the dashboard, their profile, and their portal, once it owes this many months of rent.</p>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Move-In Fee (Months of Rent)</label>
              <input
                type="number"
                className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                value={rentSettings.securityDepositMultiplier}
                onChange={(e) => setRentSettings({...rentSettings, securityDepositMultiplier: parseInt(e.target.value)})}
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Payment instructions (shown to tenants)</label>
              <textarea
                rows={2}
                className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="Pay rent via Zelle to 773-991-7112, payable to Marlene Dunn."
                value={rentSettings.paymentInstructions}
                onChange={(e) => setRentSettings({ ...rentSettings, paymentInstructions: e.target.value })}
              />
              <p className="text-xs text-muted">
                Shown on the tenant portal under "How to pay." Each tenant also sees their own memo (street, unit, month, and name) automatically.
              </p>
            </div>

            <Button onClick={handleSave} className="mt-4" disabled={isSaving}>
              <Save className="h-4 w-4 mr-2" />
              {isSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Finances Settings */}
      {activeTab === 'finances' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Receipt className="h-5 w-5" />
              Financial Settings
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="space-y-4">
              <h3 className="text-sm font-medium text-ink">Capital Expense Threshold</h3>
              <p className="text-sm text-muted">
                Expenses above this amount may be suggested as capital improvements
                for tax purposes. This is a policy guideline, not an automatic rule.
                Users always choose the final classification when entering an expense.
              </p>
              <div className="max-w-xs">
                <label className="block text-xs text-muted mb-1">Threshold Amount ($)</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
                  <input
                    type="number"
                    min={0}
                    step="100"
                    className="w-full pl-8 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                    value={financeSettings.capitalThreshold}
                    onChange={(e) => setFinanceSettings({ ...financeSettings, capitalThreshold: parseInt(e.target.value) || 0 })}
                  />
                </div>
                <p className="text-xs text-muted mt-1">
                  IRS de minimis safe harbor is $2,500. Adjust based on your
                  accountant's guidance.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Notification Settings */}
      {activeTab === 'notifications' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" />
              Notification Preferences
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-4">
              {[
                { key: 'emailNotifications', label: 'Email Notifications', icon: Mail, desc: 'Receive notifications via email' },
                { key: 'smsNotifications', label: 'SMS Notifications', icon: Smartphone, desc: 'Receive notifications via text message' },
                { key: 'rentReminders', label: 'Rent Reminders', icon: DollarSign, desc: 'Remind tenants before rent is due' },
                { key: 'leaseExpiryAlerts', label: 'Lease Expiry Alerts', icon: Bell, desc: 'Alert when leases are expiring soon' },
                { key: 'maintenanceAlerts', label: 'Maintenance Alerts', icon: SettingsIcon, desc: 'Notify about maintenance requests' },
                { key: 'paymentConfirmations', label: 'Payment Confirmations', icon: CreditCard, desc: 'Send confirmation when rent is paid' },
                { key: 'smsPaymentPrompt', label: 'Text Confirmation Prompt', icon: Smartphone, desc: 'After recording a payment, prompt the office to text the tenant a confirmation through Google Voice' },
              ].map((item) => (
                <div key={item.key} className="flex items-center justify-between p-4 border rounded-lg">
                  <div className="flex items-center gap-3">
                    <item.icon className="h-5 w-5 text-muted" />
                    <div>
                      <p className="font-medium">{item.label}</p>
                      <p className="text-sm text-muted">{item.desc}</p>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={notificationSettings[item.key as keyof typeof notificationSettings]}
                      onChange={(e) => setNotificationSettings({...notificationSettings, [item.key]: e.target.checked})}
                    />
                    <div className="w-11 h-6 bg-[#dcd9d1] peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-primary/10 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-line-strong after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
              ))}
            </div>

            <Button onClick={handleSave} className="mt-4" disabled={isSaving}>
              <Save className="h-4 w-4 mr-2" />
              {isSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Security (two-factor auth) */}
      {activeTab === 'security' && <TwoFactorSection />}

      {/* Team Access Settings */}
      {activeTab === 'team-access' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold">Team Access Control</h2>
              <p className="text-muted">Manage roles and permissions for your team members</p>
            </div>
            <Button onClick={() => {
              setEditingRole(null);
              setRoleForm({ name: '', description: '', permissions: [] });
              setIsRoleModalOpen(true);
            }}>
              <Plus className="h-4 w-4 mr-2" />
              Add Role
            </Button>
          </div>

          <div className="space-y-4">
            {roles.map((role) => (
              <Card key={role.id} className="overflow-hidden">
                <CardContent className="p-0">
                  <div
                    className="flex items-center justify-between p-4 cursor-pointer hover:bg-black/[0.02] transition-colors"
                    onClick={() => setExpandedRole(expandedRole === role.id ? null : role.id)}
                  >
                    <div className="flex items-center gap-4">
                      <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                        <Users className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold">{role.name}</h3>
                          {role.isSystem && (
                            <Badge variant="secondary" className="text-xs">System</Badge>
                          )}
                        </div>
                        <p className="text-sm text-muted">{role.description}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge>{role.permissions.length} permissions</Badge>
                      {!role.isSystem && (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleEditRole(role);
                            }}
                          >
                            <Edit2 className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmAction({ type: 'deleteRole', roleId: role.id });
                            }}
                          >
                            <Trash2 className="h-4 w-4 text-danger" />
                          </Button>
                        </>
                      )}
                      {expandedRole === role.id ? (
                        <ChevronDown className="h-5 w-5 text-muted" />
                      ) : (
                        <ChevronRight className="h-5 w-5 text-muted" />
                      )}
                    </div>
                  </div>

                  {expandedRole === role.id && (
                    <div className="border-t px-4 py-4">
                      <h4 className="text-sm font-medium mb-3">Permissions</h4>
                      {role.id === 'super_admin' && (
                        <p className="text-xs text-muted mb-3">
                          Super Admin always has full access. These cannot be changed, so you can never lock yourself out.
                        </p>
                      )}
                      <div className="space-y-2">
                        {SYSTEM_PERMISSIONS.map((permission) => {
                          const locked = role.id === 'super_admin';
                          const isChecked = locked || role.permissions.includes(permission.id);
                          return (
                            <div
                              key={permission.id}
                              className={`flex items-center justify-between p-2 rounded-lg ${locked ? 'opacity-60' : 'hover:bg-black/[0.02] cursor-pointer'}`}
                              onClick={() => {
                                if (locked) return;
                                handleTogglePermission(role.id, permission.id);
                              }}
                            >
                              <div className="flex items-center gap-3">
                                <div className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
                                  isChecked
                                    ? 'bg-primary border-primary'
                                    : 'border-line-strong bg-surface'
                                }`}>
                                  {isChecked && <Check className="h-3.5 w-3.5 text-white stroke-[3]" />}
                                </div>
                                <div>
                                  <p className="text-sm font-medium">{permission.name}</p>
                                  <p className="text-xs text-muted">{permission.description}</p>
                                </div>
                              </div>
                              <Badge variant="outline" className={`text-xs ${moduleColors[permission.module] || ''}`}>
                                {permission.module}
                              </Badge>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'templates' && <DocumentTemplatesSection />}

      {/* Role Modal */}
      <Modal
        isOpen={isRoleModalOpen}
        onClose={() => {
          setIsRoleModalOpen(false);
          setEditingRole(null);
          setRoleForm({ name: '', description: '', permissions: [] });
        }}
        title={editingRole ? 'Edit Role' : 'Create New Role'}
        size="lg"
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="text-sm font-medium">Role Name *</label>
            <input
              type="text"
              className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
              value={roleForm.name}
              onChange={(e) => setRoleForm({...roleForm, name: e.target.value})}
              placeholder="e.g., Property Manager"
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Description</label>
            <textarea
              className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
              rows={2}
              value={roleForm.description}
              onChange={(e) => setRoleForm({...roleForm, description: e.target.value})}
              placeholder="Describe what this role can do..."
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Permissions</label>
            <div className="border rounded-lg max-h-96 overflow-y-auto">
              {SYSTEM_PERMISSIONS.map((permission) => {
                const isChecked = roleForm.permissions.includes(permission.id);
                return (
                  <div
                    key={permission.id}
                    className="flex items-center justify-between p-3 hover:bg-black/[0.02] cursor-pointer border-b last:border-0"
                    onClick={() => toggleRolePermission(permission.id)}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
                        isChecked
                          ? 'bg-primary border-primary'
                          : 'border-line-strong bg-surface'
                      }`}
                      >
                        {isChecked && <Check className="h-3.5 w-3.5 text-white stroke-[3]" />}
                      </div>
                      <div>
                        <p className="text-sm font-medium">{permission.name}</p>
                        <p className="text-xs text-muted">{permission.description}</p>
                      </div>
                    </div>
                    <Badge variant="outline" className={`text-xs ${moduleColors[permission.module] || ''}`}>
                      {permission.module}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex gap-3 pt-4">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => {
                setIsRoleModalOpen(false);
                setEditingRole(null);
                setRoleForm({ name: '', description: '', permissions: [] });
              }}
            >
              Cancel
            </Button>
            <Button
              className="flex-1"
              disabled={!roleForm.name.trim()}
              onClick={editingRole ? handleUpdateRole : handleAddRole}
            >
              <Save className="h-4 w-4 mr-2" />
              {editingRole ? 'Update Role' : 'Create Role'}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={!!confirmAction}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => {
          if (!confirmAction) return;
          if (confirmAction.type === 'migrateDocs') handleMigrateDocFolders();
          else if (confirmAction.type === 'deleteRole' && confirmAction.roleId) handleDeleteRole(confirmAction.roleId);
          setConfirmAction(null);
        }}
        title={confirmAction?.type === 'migrateDocs' ? 'Reorganize Documents' : 'Delete Role'}
        message={confirmAction?.type === 'migrateDocs'
          ? 'Reorganize existing documents into Property/Unit folders by tenant? This is safe to run once.'
          : 'Delete this role permanently? Users assigned to it will lose those permissions.'}
        confirmText={confirmAction?.type === 'migrateDocs' ? 'Reorganize' : 'Delete'}
        variant={confirmAction?.type === 'migrateDocs' ? 'warning' : 'danger'}
      />
    </div>
  );
}

/**
 * Two-factor authentication for the signed-in user's own account. Enable with an
 * authenticator app (scan the QR), confirm a code, then save one-time backup
 * codes. Disable requires a current code. Uses TOTP; tenants are unaffected.
 */
function TwoFactorSection() {
  const { user, updateCurrentUser } = useAuth();
  const { showToast } = useToast();
  const enabled = !!user?.twoFactorEnabled;
  const [phase, setPhase] = useState<'idle' | 'setup' | 'backup'>('idle');
  const [secret, setSecret] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [code, setCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [disabling, setDisabling] = useState(false);

  const startSetup = async () => {
    setBusy(true);
    try {
      const res = await authApi.twoFactorSetup();
      setSecret(res.secret);
      setOtpauthUrl(res.otpauthUrl);
      setCode('');
      setPhase('setup');
    } catch (err) {
      showToast((err as Error).message || 'Could not start setup.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmEnable = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await authApi.twoFactorEnable(code.trim());
      setBackupCodes(res.backupCodes);
      setPhase('backup');
      updateCurrentUser({ twoFactorEnabled: true });
      showToast('Two-factor authentication is on.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'That code was not valid.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (disabling) return;
    setDisabling(true);
    try {
      await authApi.twoFactorDisable(disableCode.trim());
      updateCurrentUser({ twoFactorEnabled: false });
      setDisableCode('');
      showToast('Two-factor authentication turned off.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'That code was not valid.', 'error');
    } finally {
      setDisabling(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> Two-Factor Authentication</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted max-w-xl">
          Every sign-in already asks for a code emailed to you. For the strongest protection you can switch
          your own account to an authenticator app (Google Authenticator, Authy, 1Password) instead, so the
          code comes from the app rather than email.
        </p>

        {enabled ? (
          <div className="space-y-4">
            <div className="inline-flex items-center gap-2 rounded-lg bg-positive-soft text-positive px-3 py-1.5 text-sm font-medium">
              <Check className="h-4 w-4" /> Two-factor is ON
            </div>
            <div className="rounded-xl border border-line p-4 space-y-3 max-w-md">
              <p className="text-sm font-medium text-ink">Turn it off</p>
              <p className="text-xs text-muted">Enter a current code (or a backup code) to disable it.</p>
              <div className="flex gap-2">
                <input value={disableCode} onChange={(e) => setDisableCode(e.target.value)} placeholder="123456" className="flex-1 px-3 py-2 border border-line rounded-lg bg-surface text-sm" />
                <Button variant="destructive" onClick={disable} disabled={disabling || !disableCode.trim()}>{disabling ? 'Disabling...' : 'Disable'}</Button>
              </div>
            </div>
          </div>
        ) : phase === 'idle' ? (
          <Button onClick={startSetup} disabled={busy}>{busy ? 'Preparing...' : 'Enable two-factor'}</Button>
        ) : phase === 'setup' ? (
          <div className="space-y-4 max-w-md">
            <p className="text-sm text-ink">1. Scan this with your authenticator app:</p>
            <div className="bg-white p-3 rounded-xl border border-line inline-block"><QRCodeSVG value={otpauthUrl} size={168} /></div>
            <p className="text-xs text-muted">Can't scan? Enter this key manually: <span className="font-mono text-ink break-all">{secret}</span></p>
            <div>
              <label className="block text-sm text-ink mb-1.5">2. Enter the 6-digit code it shows:</label>
              <div className="flex gap-2">
                <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" placeholder="123456" className="flex-1 px-3 py-2 border border-line rounded-lg bg-surface text-sm tracking-widest text-center" />
                <Button onClick={confirmEnable} disabled={busy || code.trim().length < 6}>{busy ? 'Verifying...' : 'Verify & enable'}</Button>
              </div>
            </div>
            <button type="button" onClick={() => setPhase('idle')} className="text-sm text-muted hover:text-ink">Cancel</button>
          </div>
        ) : (
          <div className="space-y-3 max-w-md">
            <div className="inline-flex items-center gap-2 rounded-lg bg-positive-soft text-positive px-3 py-1.5 text-sm font-medium">
              <Check className="h-4 w-4" /> Enabled
            </div>
            <p className="text-sm text-ink font-medium">Save your backup codes</p>
            <p className="text-xs text-muted">Each works once if you lose your authenticator. Keep them somewhere safe. They will not be shown again.</p>
            <div className="grid grid-cols-2 gap-2 bg-canvas rounded-lg p-3 font-mono text-sm">
              {backupCodes.map((c) => <span key={c} className="text-ink">{c}</span>)}
            </div>
            <Button variant="outline" onClick={() => { navigator.clipboard?.writeText(backupCodes.join('\n')); showToast('Backup codes copied.', 'success'); }}>Copy codes</Button>
            <div><Button onClick={() => setPhase('idle')}>Done</Button></div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
