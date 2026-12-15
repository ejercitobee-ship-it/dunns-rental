import { GraduationCap, FolderOpen, ExternalLink, BookOpen, Presentation } from 'lucide-react';

// The handbook and the deck are standalone HTML pages served by the app itself
// (from public/training/*.html), so they open full-screen in a new tab with no
// sign-in and no access wall. Cloudflare Pages serves them at these clean,
// extensionless URLs (the .html form 308-redirects here), so link straight to
// these to skip the redirect hop. Keep in step with the files in public/training.
const HANDBOOK_URL = '/training/operations-manual';
const DECK_URL = '/training/operations-manual-deck';

interface RoleCard {
  title: string;
  who: string;
  points: string[];
  slidesUrl: string;
  driveUrl: string;
}

const ROLES: RoleCard[] = [
  {
    title: 'Office & admin',
    who: 'Front office, rent, and day to day coordination',
    points: [
      'Record a rent payment',
      'Handle a declined or bounced check',
      'Add and manage a tenant',
      'Send a notice to a tenant',
      'Run the tax and finance reports',
      'Check Books Health in Reports',
      'Use Tasks and the Calendar',
      'Link a realtor to a tenant',
    ],
    slidesUrl: '/training/role-office-admin',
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
    slidesUrl: '/training/role-handymen-vendors',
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
    slidesUrl: '/training/role-tenants',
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
              Everything a team member needs to learn how we run the properties. Start with the Operations Manual, then dig into your area below.
            </p>
          </div>
        </div>
      </section>

      {/* Start here: the manual and the deck, each opens in a new tab */}
      <div>
        <h2 className="font-display text-xl font-semibold text-ink mb-3">Start here</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <a
            href={HANDBOOK_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="group bg-surface border border-line rounded-2xl p-5 flex flex-col transition hover:border-primary/40 hover:shadow-[0_14px_30px_-20px_rgba(16,51,42,0.5)]"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-gold bg-gold-soft rounded-full px-2.5 py-1">
                <BookOpen className="h-3.5 w-3.5" /> Core guide
              </span>
              <ExternalLink className="h-4 w-4 text-muted opacity-0 group-hover:opacity-100 transition" />
            </div>
            <h3 className="font-display text-lg font-semibold text-ink mt-3">Operations Manual</h3>
            <p className="text-sm text-muted mt-1 flex-1">
              The full step by step handbook. Ten modules covering how every part of the business runs, from rent to maintenance to communication.
            </p>
            <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary">
              Open the handbook <ExternalLink className="h-3.5 w-3.5" />
            </span>
          </a>

          <a
            href={DECK_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="group bg-surface border border-line rounded-2xl p-5 flex flex-col transition hover:border-primary/40 hover:shadow-[0_14px_30px_-20px_rgba(16,51,42,0.5)]"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-gold bg-gold-soft rounded-full px-2.5 py-1">
                <Presentation className="h-3.5 w-3.5" /> Slides
              </span>
              <ExternalLink className="h-4 w-4 text-muted opacity-0 group-hover:opacity-100 transition" />
            </div>
            <h3 className="font-display text-lg font-semibold text-ink mt-3">Operations Manual Deck</h3>
            <p className="text-sm text-muted mt-1 flex-1">
              The same material as a slide deck. Good for a walkthrough on a first day, or a quick refresher one screen at a time.
            </p>
            <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary">
              Open the deck <ExternalLink className="h-3.5 w-3.5" />
            </span>
          </a>
        </div>
      </div>

      {/* By role */}
      <div>
        <h2 className="font-display text-xl font-semibold text-ink mb-3">By role</h2>
        <div className="grid gap-4 md:grid-cols-3">
          {ROLES.map(role => (
            <div key={role.title} className="bg-surface border border-line rounded-2xl p-5 flex flex-col">
              <h3 className="font-display text-lg font-semibold text-ink">{role.title}</h3>
              <p className="text-sm text-muted mt-0.5">{role.who}</p>
              <ul className="mt-3 space-y-1.5 flex-1">
                {role.points.map(p => (
                  <li key={p} className="relative pl-4 text-sm text-ink">
                    <span className="absolute left-0 top-[9px] w-1.5 h-1.5 rounded-full bg-gold" />
                    {p}
                  </li>
                ))}
              </ul>
              <div className="mt-4 pt-3 border-t border-line flex items-center justify-between gap-2">
                <a
                  href={role.slidesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline whitespace-nowrap"
                >
                  <Presentation className="h-4 w-4" />
                  Role slides
                  <ExternalLink className="h-3 w-3 opacity-60" />
                </a>
                <a
                  href={role.driveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline whitespace-nowrap"
                >
                  <FolderOpen className="h-4 w-4" />
                  Videos &amp; files
                  <ExternalLink className="h-3 w-3 opacity-60" />
                </a>
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted mt-2">
          The Videos &amp; files links open Google Drive. Ask the office if you need access to a training folder.
        </p>
      </div>
    </div>
  );
}
