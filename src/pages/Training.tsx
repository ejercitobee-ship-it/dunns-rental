import { GraduationCap, FolderOpen, ExternalLink, BookOpen } from 'lucide-react';
// The Operations Manual is authored as a standalone HTML document and embedded
// below in an isolated iframe, so its styling never clashes with the app. It is
// the single source of truth for staff training; keep it in step with features.
import manualHtml from '../content/operations-manual.html?raw';

interface RoleCard {
  title: string;
  who: string;
  points: string[];
  driveUrl: string;
}

const ROLES: RoleCard[] = [
  {
    title: 'Office & admin',
    who: 'Front office, rent, and day to day coordination',
    points: [
      'Record a payment and text the confirmation',
      'Handle a declined or bounced check',
      'Send notices and work collections',
      'Run the reports, Books Health, and the tax packet',
    ],
    driveUrl: 'https://drive.google.com/drive/folders/1hPXFwu1keA0JVKzIfHthrXOkIXMqMkDv',
  },
  {
    title: 'Handymen & vendors',
    who: 'Repairs, invoices, and the maintenance portal',
    points: [
      'Claim, schedule, and complete a job',
      'Submit an invoice for approval',
      'Use the no login vendor form',
    ],
    driveUrl: 'https://drive.google.com/drive/folders/17ssdKsTMbeiHay9E3sHiR8GOZAY9rEdU',
  },
  {
    title: 'Tenants',
    who: 'For staff helping residents use the portal',
    points: [
      'Set up a portal login and pay rent',
      'Submit a maintenance request',
      'Find receipts and the year-end statement',
    ],
    driveUrl: 'https://drive.google.com/drive/folders/1BK7glXhZpoodVXgM4aNQhCIgPsQfQTmR',
  },
];

export function Training() {
  return (
    <div className="space-y-6">
      {/* Hero */}
      <section
        className="relative overflow-hidden rounded-[18px] px-6 sm:px-8 py-7 text-white shadow-[0_18px_40px_-20px_rgba(16,51,42,0.7)]"
        style={{ background: 'linear-gradient(160deg, #123026 0%, #0b1f19 100%)' }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute rounded-full"
          style={{ top: -60, right: -30, width: 260, height: 260, background: 'radial-gradient(circle, rgba(142,230,176,0.32), transparent 68%)', filter: 'blur(26px)' }}
        />
        <div className="relative z-10 flex items-start gap-4">
          <span className="hidden sm:grid place-items-center w-12 h-12 rounded-xl flex-shrink-0 [&_svg]:h-6 [&_svg]:w-6" style={{ background: 'rgba(201,169,110,0.2)', color: '#e8cf9a' }}>
            <GraduationCap />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#e8cf9a]">MH Dunn Property</p>
            <h1 className="font-display text-[30px] sm:text-[34px] font-semibold leading-tight mt-1">Training</h1>
            <p className="text-white/80 mt-1.5 max-w-2xl text-[15px]">
              Everything a team member needs to learn how we run the properties. Start with your area below, then follow the full Operations Manual. It stays current as the app changes.
            </p>
          </div>
        </div>
      </section>

      {/* Role quick-starts */}
      <div className="grid gap-4 md:grid-cols-3">
        {ROLES.map(role => (
          <div key={role.title} className="bg-surface border border-line rounded-2xl p-5 flex flex-col">
            <h2 className="font-display text-lg font-semibold text-ink">{role.title}</h2>
            <p className="text-sm text-muted mt-0.5">{role.who}</p>
            <ul className="mt-3 space-y-1.5 flex-1">
              {role.points.map(p => (
                <li key={p} className="relative pl-4 text-sm text-ink">
                  <span className="absolute left-0 top-[9px] w-1.5 h-1.5 rounded-full bg-gold" />
                  {p}
                </li>
              ))}
            </ul>
            <a
              href={role.driveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
            >
              <FolderOpen className="h-4 w-4" />
              Videos &amp; files
              <ExternalLink className="h-3 w-3 opacity-60" />
            </a>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted -mt-2">
        The Videos &amp; files links open Google Drive. Ask the office if you need access to a training folder.
      </p>

      {/* Operations Manual */}
      <div className="bg-surface border border-line rounded-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-5 py-3.5 border-b border-line">
          <span className="grid place-items-center w-8 h-8 rounded-lg bg-primary-soft text-primary [&_svg]:h-4 [&_svg]:w-4">
            <BookOpen />
          </span>
          <div>
            <h2 className="font-display text-lg font-semibold text-ink leading-tight">Operations Manual</h2>
            <p className="text-xs text-muted">Step by step procedures for every part of the app.</p>
          </div>
        </div>
        <iframe
          title="MH Dunn Property Operations Manual"
          srcDoc={manualHtml}
          sandbox="allow-scripts allow-same-origin allow-popups allow-modals"
          className="w-full block"
          style={{ height: '82vh', border: 0, background: '#f6f5f1' }}
        />
      </div>
    </div>
  );
}
