import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { Settings, Shield, Upload, ScrollText, Bug } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';

/**
 * Shared tab bar for the Administration area (Settings, Users, Data Migration,
 * Activity Logs). Each tab is its own route, so deep links and the back button
 * keep working; this just renders the navigation above the active page. Tabs
 * are permission-gated to match the sidebar's old gating exactly.
 */
export function AdminSection({ children }: { children: ReactNode }) {
  const { hasModuleAccess, hasPermission, isSuperAdmin } = useAuth();

  const tabs = ([
    hasModuleAccess('settings') && { to: '/settings', label: 'Settings', icon: Settings },
    hasModuleAccess('users') && { to: '/users', label: 'Users', icon: Shield },
    hasModuleAccess('settings') && { to: '/data-migration', label: 'Data Migration', icon: Upload },
    hasPermission('activity_view') && { to: '/activity', label: 'Activity Logs', icon: ScrollText },
    isSuperAdmin() && { to: '/errors', label: 'Error Log', icon: Bug },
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
