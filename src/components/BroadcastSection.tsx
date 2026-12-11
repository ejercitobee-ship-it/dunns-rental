import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { Megaphone, Send, Mail } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';

/**
 * Shared tab bar for the Broadcast area: Announcements (posted to the tenant
 * portal) plus email Campaigns and Templates. Each tab is its own route, so
 * deep links and the back button keep working; this just renders the
 * navigation above the active page. All three require announcements_send.
 */
export function BroadcastSection({ children }: { children: ReactNode }) {
  const { hasPermission } = useAuth();
  if (!hasPermission('announcements_send')) return <>{children}</>;

  const tabs: { to: string; label: string; icon: LucideIcon }[] = [
    { to: '/announcements', label: 'Announcements', icon: Megaphone },
    { to: '/email/campaigns', label: 'Campaigns', icon: Send },
    { to: '/email/templates', label: 'Email Templates', icon: Mail },
  ];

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
