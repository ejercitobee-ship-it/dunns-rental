import { cn } from '../../lib/utils';
import { NotificationBell } from '../NotificationBell';

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}

export function PageHeader({ eyebrow, title, description, actions, className }: PageHeaderProps) {
  return (
    <div className={cn('relative', className)}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-stretch gap-3.5 min-w-0">
          {/* Champagne-gold accent rule, echoing the dashboard's gold card edges.
              Stretches to the height of the title block via items-stretch. */}
          <span
            aria-hidden
            className="w-1 rounded-full flex-shrink-0"
            style={{ background: 'linear-gradient(180deg, #e8cf9a, #c2a05e)' }}
          />
          <div className="min-w-0">
            {eyebrow && <p className="eyebrow tracking-[0.12em]" style={{ color: '#97671c' }}>{eyebrow}</p>}
            <h1 className="font-display text-[28px] sm:text-[34px] text-ink mt-1 font-semibold">{title}</h1>
            {description && <p className="text-sm text-muted mt-1.5 leading-relaxed">{description}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {actions}
          <div className="hidden lg:block"><NotificationBell tone="onLight" /></div>
        </div>
      </div>
      {/* Hairline that fades out, separating the header from page content. */}
      <div
        aria-hidden
        className="mt-4 h-px w-full"
        style={{ background: 'linear-gradient(to right, var(--color-gold-line), transparent)' }}
      />
    </div>
  );
}
