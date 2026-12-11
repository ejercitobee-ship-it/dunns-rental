import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { Receipt, ClipboardList, FileText, FolderKanban, FileSpreadsheet } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';

/**
 * Shared tab bar for the Finances area. Each tab is its own route (so deep
 * links and the browser back button keep working); this just renders the
 * navigation above whichever finance page is active. Tabs are permission-gated
 * to match the route guards exactly.
 */
export function FinancesSection({ children }: { children: ReactNode }) {
  const { hasModuleAccess, hasPermission } = useAuth();

  const tabs = ([
    hasModuleAccess('finances') && { to: '/finances', label: 'Expenses & Income', icon: Receipt },
    hasModuleAccess('finances') && { to: '/reports', label: 'Reports', icon: ClipboardList },
    hasModuleAccess('finances') && { to: '/tax-report', label: 'Tax Report', icon: FileText },
    hasPermission('finances_capital_projects') && { to: '/capital-projects', label: 'Capital Projects', icon: FolderKanban },
    hasPermission('finances_import') && { to: '/expense-imports', label: 'Expense Imports', icon: FileSpreadsheet },
  ].filter(Boolean)) as { to: string; label: string; icon: LucideIcon }[];

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-line bg-surface p-1 flex gap-1 overflow-x-auto">
        {tabs.map(t => {
          const Icon = t.icon;
          return (
            <NavLink
              key={t.to}
              to={t.to}
              end
              className={({ isActive }) => cn(
                'flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors',
                isActive ? 'bg-primary text-white' : 'text-muted hover:text-ink hover:bg-canvas',
              )}
            >
              <Icon className="h-4 w-4 flex-shrink-0" />
              {t.label}
            </NavLink>
          );
        })}
      </div>
      {children}
    </div>
  );
}
