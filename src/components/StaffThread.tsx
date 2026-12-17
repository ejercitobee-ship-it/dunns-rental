import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Send, AtSign, Pencil, Trash2, Check, Megaphone, Pin, PinOff, X } from 'lucide-react';
import { Button } from './ui/Button';
import { staffApi, type StaffMessage, type StaffScope, type StaffUser, type StaffSeenBy } from '../lib/api';
import { orderTeamFeed, toggleReaction, STAFF_REACTION_EMOJI } from '../lib/staffAnnouncements';
import { useAuth } from '../context/AuthContext';

/** A real instant (unix seconds) -> short local date and time. */
function formatWhen(createdAt: number): string {
  return new Date(createdAt * 1000).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Render a body, styling each "@Name" that matches a real mention. On a dark
 * bubble (the viewer's own green message) the mention inherits the white text
 * and is underlined instead of tinted, so it stays readable; elsewhere it uses
 * the primary accent on the light background.
 */
function renderBody(body: string, mentions: StaffUser[], onDark = false): React.ReactNode {
  const names = mentions.map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
  if (names.length === 0) return body;
  const pattern = new RegExp(`@(?:${names.map(escapeRegExp).join('|')})`, 'g');
  const mentionClass = onDark
    ? 'font-semibold text-white underline underline-offset-2'
    : 'font-semibold text-primary';
  const out: React.ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(body)) !== null) {
    if (match.index > last) out.push(body.slice(last, match.index));
    out.push(
      <span key={`m${key++}`} className={mentionClass}>{match[0]}</span>
    );
    last = match.index + match[0].length;
  }
  if (last < body.length) out.push(body.slice(last));
  return out;
}

interface ActiveMention { id: string; name: string }

/**
 * A staff-internal discussion thread. Reused on record detail pages (a tenant,
 * property, maintenance request, or task) and on the shared Team channel.
 * Staff post messages, @mention teammates, and edit or delete their own posts.
 * Mirrors the styling of the tenant MessageThread. Never shown to tenants.
 *
 * In `channel` mode (the Team channel) it doubles as an announcements board:
 * posts can be marked as announcements, which pin to the top, notify everyone,
 * collect "Got it" acknowledgments, and carry emoji reactions.
 */
export function StaffThread({
  scope,
  recordId,
  channel = false,
  emptyText = 'No messages yet. Start the conversation.',
  heightClass = 'max-h-[55vh]',
  onRead,
}: {
  scope: StaffScope;
  recordId?: string | null;
  /** Team channel mode: enables announcements and reactions. */
  channel?: boolean;
  emptyText?: string;
  heightClass?: string;
  /** Called after a load marks the viewer's mentions read, so a nav badge can refresh. */
  onRead?: () => void;
}) {
  const { user, hasPermission } = useAuth();
  // A moderator (super admin, or anyone granted staff_messaging_moderate) can
  // delete any staff message, not only their own.
  const canModerate = user?.roleId === 'super_admin' || hasPermission('staff_messaging_moderate');

  const [messages, setMessages] = useState<StaffMessage[]>([]);
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const [draft, setDraft] = useState('');
  const [announcementDraft, setAnnouncementDraft] = useState(false);
  // Users the picker has inserted into the current draft, by name.
  const [picked, setPicked] = useState<ActiveMention[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState('');
  const [menuIndex, setMenuIndex] = useState(0);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editPicked, setEditPicked] = useState<ActiveMention[]>([]);

  // Seen by modal: which announcement, and its loaded breakdown.
  const [seenForId, setSeenForId] = useState<string | null>(null);
  const [seenData, setSeenData] = useState<StaffSeenBy | null>(null);
  const [seenLoading, setSeenLoading] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await staffApi.thread(scope, recordId);
      setMessages(res.messages);
      // Opening a thread marks the viewer's mentions in it read, so ask any
      // unread badge to refresh (the sidebar Team badge listens for this).
      window.dispatchEvent(new Event('staff-unread-changed'));
      onRead?.();
    } catch {
      setError('Could not load the discussion.');
    } finally {
      setLoading(false);
    }
  }, [scope, recordId, onRead]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    staffApi.users().then((r) => setUsers(r.users)).catch(() => {});
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const menuMatches = useMemo(() => {
    const q = menuQuery.toLowerCase();
    return users.filter((u) => u.name.toLowerCase().includes(q)).slice(0, 6);
  }, [users, menuQuery]);

  // Announcements carry no @mentions, so the picker is off while composing one.
  const mentionsEnabled = !(channel && announcementDraft);

  /** Detect an in-progress "@token" just before the caret. */
  const detectMention = (value: string, caret: number) => {
    if (!mentionsEnabled) { setMenuOpen(false); return; }
    const upto = value.slice(0, caret);
    const m = /@([^\s@]*)$/.exec(upto);
    if (m) {
      setMenuQuery(m[1]);
      setMenuOpen(true);
      setMenuIndex(0);
    } else {
      setMenuOpen(false);
    }
  };

  const onDraftChange = (value: string) => {
    setDraft(value);
    const caret = textareaRef.current?.selectionStart ?? value.length;
    detectMention(value, caret);
  };

  /** Replace the active "@token" with "@Full Name " and record the mention. */
  const choose = (user: StaffUser) => {
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? draft.length;
    const upto = draft.slice(0, caret);
    const rest = draft.slice(caret);
    const replaced = upto.replace(/@([^\s@]*)$/, `@${user.name} `);
    const next = replaced + rest;
    setDraft(next);
    setPicked((prev) => (prev.some((p) => p.id === user.id) ? prev : [...prev, { id: user.id, name: user.name }]));
    setMenuOpen(false);
    requestAnimationFrame(() => {
      ta?.focus();
      const pos = replaced.length;
      ta?.setSelectionRange(pos, pos);
    });
  };

  /** Only mentions whose "@Name" still appears in the text count. */
  const mentionsIn = (text: string, pool: ActiveMention[]): string[] =>
    pool.filter((p) => text.includes(`@${p.name}`)).map((p) => p.id);

  /** Replace one message in place with a fresh copy from the server. */
  const replaceMessage = (updated: StaffMessage) =>
    setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    const asAnnouncement = channel && announcementDraft;
    setSending(true);
    try {
      const msg = await staffApi.post({
        scope,
        recordId,
        body,
        mentions: asAnnouncement ? [] : mentionsIn(body, picked),
        isAnnouncement: asAnnouncement,
      });
      setMessages((prev) => [...prev, msg]);
      setDraft('');
      setPicked([]);
      setAnnouncementDraft(false);
      setMenuOpen(false);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      if (asAnnouncement) window.dispatchEvent(new Event('staff-unread-changed'));
    } catch {
      setError(asAnnouncement ? 'Could not post that announcement.' : 'Could not send that message.');
    } finally {
      setSending(false);
    }
  };

  const beginEdit = (m: StaffMessage) => {
    setEditingId(m.id);
    setEditDraft(m.body);
    setEditPicked(m.mentions.map((u) => ({ id: u.id, name: u.name })));
  };

  const saveEdit = async (id: string, isAnnouncement: boolean) => {
    const body = editDraft.trim();
    if (!body) return;
    try {
      const updated = await staffApi.edit(id, body, isAnnouncement ? [] : mentionsIn(body, editPicked));
      replaceMessage(updated);
      setEditingId(null);
    } catch {
      setError('Could not save that edit.');
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm('Delete this message? This cannot be undone.')) return;
    try {
      await staffApi.remove(id);
      setMessages((prev) => prev.filter((m) => m.id !== id));
      window.dispatchEvent(new Event('staff-unread-changed'));
    } catch {
      setError('Could not delete that message.');
    }
  };

  const acknowledge = async (id: string) => {
    try {
      const updated = await staffApi.acknowledge(id);
      replaceMessage(updated);
      window.dispatchEvent(new Event('staff-unread-changed'));
    } catch {
      setError('Could not record that. Please try again.');
    }
  };

  const togglePin = async (m: StaffMessage) => {
    try {
      const updated = await staffApi.setPinned(m.id, !m.pinned);
      replaceMessage(updated);
    } catch {
      setError('Could not update the pin. Please try again.');
    }
  };

  const react = async (m: StaffMessage, emoji: string) => {
    // Optimistic: reflect the toggle immediately, then reconcile with the server.
    replaceMessage({ ...m, reactions: toggleReaction(m.reactions, emoji) });
    try {
      const updated = await staffApi.react(m.id, emoji);
      replaceMessage(updated);
    } catch {
      replaceMessage(m);
      setError('Could not save that reaction.');
    }
  };

  const openSeenBy = async (id: string) => {
    setSeenForId(id);
    setSeenData(null);
    setSeenLoading(true);
    try {
      setSeenData(await staffApi.seenBy(id));
    } catch {
      setError('Could not load who has seen this.');
      setSeenForId(null);
    } finally {
      setSeenLoading(false);
    }
  };

  const ordered = useMemo(() => (channel ? orderTeamFeed(messages) : null), [channel, messages]);

  /** The compact reaction row shown under a Team message. */
  const reactionRow = (m: StaffMessage) => (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {STAFF_REACTION_EMOJI.map((emoji) => {
        const group = m.reactions.find((r) => r.emoji === emoji);
        const active = group?.mine;
        return (
          <button
            key={emoji}
            type="button"
            onClick={() => react(m, emoji)}
            title="React"
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
              active
                ? 'border-primary-line bg-primary-soft text-primary'
                : 'border-line bg-surface text-muted hover:border-line-strong'
            }`}
          >
            <span className="leading-none">{emoji}</span>
            {group && group.count > 0 && <span className="tabular-nums">{group.count}</span>}
          </button>
        );
      })}
    </div>
  );

  const editor = (m: StaffMessage) => (
    <div className="w-full min-w-[260px]">
      <textarea
        value={editDraft}
        onChange={(e) => setEditDraft(e.target.value)}
        rows={2}
        maxLength={4000}
        className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary/10"
      />
      <div className="mt-1.5 flex items-center gap-2">
        <Button size="sm" onClick={() => saveEdit(m.id, m.isAnnouncement)}><Check className="h-3.5 w-3.5 mr-1" />Save</Button>
        <button type="button" onClick={() => setEditingId(null)} className="text-xs text-muted hover:text-ink">Cancel</button>
      </div>
    </div>
  );

  /** A full-width announcement card: badge, accent, acknowledgment, reactions. */
  const renderAnnouncement = (m: StaffMessage) => (
    <div
      key={m.id}
      className="rounded-xl border border-gold-line bg-gold-soft/60 px-4 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-gold-soft px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-warning">
          <Megaphone className="h-3 w-3" /> Announcement
        </span>
        <div className="flex items-center gap-2 text-faint">
          <button
            type="button"
            onClick={() => togglePin(m)}
            title={m.pinned ? 'Unpin from the top' : 'Pin to the top'}
            className="hover:text-primary"
          >
            {m.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
          </button>
          {editingId !== m.id && m.mine && (
            <button type="button" onClick={() => beginEdit(m)} title="Edit" className="hover:text-primary">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          {editingId !== m.id && (m.mine || canModerate) && (
            <button
              type="button"
              onClick={() => remove(m.id)}
              title={m.mine ? 'Delete' : 'Delete as super admin'}
              className="hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {editingId === m.id ? (
        <div className="mt-2">{editor(m)}</div>
      ) : (
        <p className="mt-2 text-sm text-ink whitespace-pre-wrap break-words">{renderBody(m.body, m.mentions)}</p>
      )}

      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-faint">
        <span className="font-medium text-muted">{m.authorName}</span>
        <span>·</span>
        <span>{formatWhen(m.createdAt)}</span>
        {m.edited && <span className="italic">(edited)</span>}
      </div>

      {reactionRow(m)}

      {m.ack && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-gold-line pt-2.5">
          {m.ack.acknowledgedByMe ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-positive">
              <Check className="h-3.5 w-3.5" /> You said you got it
            </span>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => acknowledge(m.id)}>
              <Check className="h-3.5 w-3.5 mr-1" /> Got it
            </Button>
          )}
          <button
            type="button"
            onClick={() => openSeenBy(m.id)}
            className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
          >
            Seen by {m.ack.seenCount} of {m.ack.total}
          </button>
        </div>
      )}
    </div>
  );

  /** The standard chat bubble for a plain post. */
  const renderBubble = (m: StaffMessage) => (
    <div key={m.id} className={m.mine ? 'flex flex-col items-end' : 'flex flex-col items-start'}>
      <div className={`max-w-[85%] flex flex-col ${m.mine ? 'items-end' : 'items-start'}`}>
        {editingId === m.id ? (
          editor(m)
        ) : (
          <div
            className={`rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap break-words ${
              m.mine ? 'bg-primary text-white rounded-br-sm' : 'bg-canvas border border-line text-ink rounded-bl-sm'
            }`}
          >
            {renderBody(m.body, m.mentions, m.mine)}
          </div>
        )}
        <span className="text-[11px] text-faint mt-1 px-1 flex items-center gap-1.5">
          {!m.mine && <span className="font-medium text-muted">{m.authorName}</span>}
          {!m.mine && <span>·</span>}
          <span>{formatWhen(m.createdAt)}</span>
          {m.edited && <span className="italic">(edited)</span>}
          {editingId !== m.id && m.mine && (
            <button type="button" onClick={() => beginEdit(m)} title="Edit" className="ml-1 hover:text-primary">
              <Pencil className="h-3 w-3" />
            </button>
          )}
          {editingId !== m.id && (m.mine || canModerate) && (
            <button
              type="button"
              onClick={() => remove(m.id)}
              title={m.mine ? 'Delete' : 'Delete as super admin'}
              className={`${m.mine ? '' : 'ml-1 '}hover:text-danger`}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </span>
      </div>
      {channel && <div className="px-1">{reactionRow(m)}</div>}
    </div>
  );

  const renderMessage = (m: StaffMessage) =>
    m.isAnnouncement ? renderAnnouncement(m) : renderBubble(m);

  return (
    <div>
      {error && (
        <div className="mb-3 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>
      )}

      <div className={`space-y-3 ${heightClass} overflow-y-auto pr-1`}>
        {loading ? (
          <p className="text-sm text-muted py-6 text-center">Loading the discussion...</p>
        ) : messages.length === 0 ? (
          <p className="text-sm text-muted py-6 text-center">{emptyText}</p>
        ) : channel && ordered ? (
          <>
            {ordered.pinned.length > 0 && (
              <div className="space-y-3">
                {ordered.pinned.map(renderAnnouncement)}
                <div className="flex items-center gap-2 pt-1">
                  <div className="h-px flex-1 bg-line" />
                  <span className="text-[11px] uppercase tracking-wide text-faint">Recent posts</span>
                  <div className="h-px flex-1 bg-line" />
                </div>
              </div>
            )}
            {ordered.feed.map(renderMessage)}
          </>
        ) : (
          messages.map(renderBubble)
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); send(); }}
        className="mt-4 border-t border-line pt-4 relative"
      >
        {menuOpen && mentionsEnabled && menuMatches.length > 0 && (
          <div className="absolute bottom-full mb-1 left-0 z-20 w-64 rounded-lg border border-line bg-surface shadow-lg overflow-hidden">
            <div className="px-3 py-1.5 text-[11px] uppercase tracking-wide text-faint border-b border-line flex items-center gap-1">
              <AtSign className="h-3 w-3" /> Mention a teammate
            </div>
            {menuMatches.map((u, i) => (
              <button
                key={u.id}
                type="button"
                onMouseDown={(e) => { e.preventDefault(); choose(u); }}
                className={`w-full text-left px-3 py-2 text-sm ${i === menuIndex ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-black/[0.03]'}`}
              >
                {u.name}
              </button>
            ))}
          </div>
        )}

        {channel && (
          <label className="mb-2.5 flex items-center gap-2 text-sm text-ink select-none">
            <input
              type="checkbox"
              checked={announcementDraft}
              onChange={(e) => { setAnnouncementDraft(e.target.checked); if (e.target.checked) setMenuOpen(false); }}
              className="h-4 w-4 rounded border-line text-primary focus:ring-primary/20"
            />
            <Megaphone className="h-4 w-4 text-warning" />
            <span className="font-medium">Post as an announcement</span>
            <span className="text-muted">pins to the top and notifies the whole team</span>
          </label>
        )}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (menuOpen && mentionsEnabled && menuMatches.length > 0) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setMenuIndex((i) => (i + 1) % menuMatches.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setMenuIndex((i) => (i - 1 + menuMatches.length) % menuMatches.length); return; }
                if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(menuMatches[menuIndex]); return; }
                if (e.key === 'Escape') { setMenuOpen(false); return; }
              }
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
            }}
            rows={2}
            maxLength={4000}
            placeholder={
              channel && announcementDraft
                ? 'Write an announcement for the whole team.'
                : 'Write a message. Type @ to mention a teammate.'
            }
            className="flex-1 resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary/10"
            style={{ minHeight: '2.75rem', maxHeight: '40vh' }}
          />
          <Button type="submit" disabled={sending || !draft.trim()}>
            {channel && announcementDraft ? <Megaphone className="h-4 w-4 mr-2" /> : <Send className="h-4 w-4 mr-2" />}
            {sending
              ? (channel && announcementDraft ? 'Posting...' : 'Sending...')
              : (channel && announcementDraft ? 'Post announcement' : 'Send')}
          </Button>
        </div>
      </form>

      {seenForId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          onClick={() => setSeenForId(null)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-line bg-surface shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="text-sm font-semibold text-ink">
                Seen by {seenData ? `${seenData.seenCount} of ${seenData.total}` : ''}
              </h3>
              <button type="button" onClick={() => setSeenForId(null)} className="text-faint hover:text-ink">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-4">
              {seenLoading || !seenData ? (
                <p className="py-4 text-center text-sm text-muted">Loading...</p>
              ) : (
                <div className="space-y-4">
                  <div>
                    <p className="mb-1.5 text-[11px] uppercase tracking-wide text-faint">Got it</p>
                    {seenData.seen.length === 0 ? (
                      <p className="text-sm text-muted">No one yet.</p>
                    ) : (
                      <ul className="space-y-1">
                        {seenData.seen.map((u) => (
                          <li key={u.id} className="flex items-center gap-2 text-sm text-ink">
                            <Check className="h-3.5 w-3.5 text-positive" /> {u.name}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <p className="mb-1.5 text-[11px] uppercase tracking-wide text-faint">Not yet</p>
                    {seenData.notYet.length === 0 ? (
                      <p className="text-sm text-muted">Everyone has seen it.</p>
                    ) : (
                      <ul className="space-y-1">
                        {seenData.notYet.map((u) => (
                          <li key={u.id} className="text-sm text-muted">{u.name}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
