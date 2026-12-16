import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Send, AtSign, Pencil, Trash2, Check } from 'lucide-react';
import { Button } from './ui/Button';
import { staffApi, type StaffMessage, type StaffScope, type StaffUser } from '../lib/api';

/** A real instant (unix seconds) -> short local date and time. */
function formatWhen(createdAt: number): string {
  return new Date(createdAt * 1000).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Render a body, styling each "@Name" that matches a real mention. */
function renderBody(body: string, mentions: StaffUser[]): React.ReactNode {
  const names = mentions.map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
  if (names.length === 0) return body;
  const pattern = new RegExp(`@(?:${names.map(escapeRegExp).join('|')})`, 'g');
  const out: React.ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(body)) !== null) {
    if (match.index > last) out.push(body.slice(last, match.index));
    out.push(
      <span key={`m${key++}`} className="font-semibold text-primary">{match[0]}</span>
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
 */
export function StaffThread({
  scope,
  recordId,
  emptyText = 'No messages yet. Start the conversation.',
  heightClass = 'max-h-[55vh]',
  onRead,
}: {
  scope: StaffScope;
  recordId?: string | null;
  emptyText?: string;
  heightClass?: string;
  /** Called after a load marks the viewer's mentions read, so a nav badge can refresh. */
  onRead?: () => void;
}) {
  const [messages, setMessages] = useState<StaffMessage[]>([]);
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const [draft, setDraft] = useState('');
  // Users the picker has inserted into the current draft, by name.
  const [picked, setPicked] = useState<ActiveMention[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState('');
  const [menuIndex, setMenuIndex] = useState(0);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editPicked, setEditPicked] = useState<ActiveMention[]>([]);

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

  /** Detect an in-progress "@token" just before the caret. */
  const detectMention = (value: string, caret: number) => {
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

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const msg = await staffApi.post({ scope, recordId, body, mentions: mentionsIn(body, picked) });
      setMessages((prev) => [...prev, msg]);
      setDraft('');
      setPicked([]);
      setMenuOpen(false);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    } catch {
      setError('Could not send that message.');
    } finally {
      setSending(false);
    }
  };

  const beginEdit = (m: StaffMessage) => {
    setEditingId(m.id);
    setEditDraft(m.body);
    setEditPicked(m.mentions.map((u) => ({ id: u.id, name: u.name })));
  };

  const saveEdit = async (id: string) => {
    const body = editDraft.trim();
    if (!body) return;
    try {
      const updated = await staffApi.edit(id, body, mentionsIn(body, editPicked));
      setMessages((prev) => prev.map((m) => (m.id === id ? updated : m)));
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
    } catch {
      setError('Could not delete that message.');
    }
  };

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
        ) : (
          messages.map((m) => (
            <div key={m.id} className={m.mine ? 'flex justify-end' : 'flex justify-start'}>
              <div className={`max-w-[85%] flex flex-col ${m.mine ? 'items-end' : 'items-start'}`}>
                {editingId === m.id ? (
                  <div className="w-full min-w-[260px]">
                    <textarea
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      rows={2}
                      maxLength={4000}
                      className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary/10"
                    />
                    <div className="mt-1.5 flex items-center gap-2">
                      <Button size="sm" onClick={() => saveEdit(m.id)}><Check className="h-3.5 w-3.5 mr-1" />Save</Button>
                      <button type="button" onClick={() => setEditingId(null)} className="text-xs text-muted hover:text-ink">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap break-words ${
                      m.mine ? 'bg-primary text-white rounded-br-sm' : 'bg-canvas border border-line text-ink rounded-bl-sm'
                    }`}
                  >
                    {renderBody(m.body, m.mentions)}
                  </div>
                )}
                <span className="text-[11px] text-faint mt-1 px-1 flex items-center gap-1.5">
                  {!m.mine && <span className="font-medium text-muted">{m.authorName}</span>}
                  {!m.mine && <span>·</span>}
                  <span>{formatWhen(m.createdAt)}</span>
                  {m.edited && <span className="italic">(edited)</span>}
                  {m.mine && editingId !== m.id && (
                    <>
                      <button type="button" onClick={() => beginEdit(m)} title="Edit" className="ml-1 hover:text-primary">
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button type="button" onClick={() => remove(m.id)} title="Delete" className="hover:text-danger">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </>
                  )}
                </span>
              </div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); send(); }}
        className="mt-4 border-t border-line pt-4 relative"
      >
        {menuOpen && menuMatches.length > 0 && (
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
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (menuOpen && menuMatches.length > 0) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setMenuIndex((i) => (i + 1) % menuMatches.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setMenuIndex((i) => (i - 1 + menuMatches.length) % menuMatches.length); return; }
                if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(menuMatches[menuIndex]); return; }
                if (e.key === 'Escape') { setMenuOpen(false); return; }
              }
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
            }}
            rows={2}
            maxLength={4000}
            placeholder="Write a message. Type @ to mention a teammate."
            className="flex-1 resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary/10"
            style={{ minHeight: '2.75rem', maxHeight: '40vh' }}
          />
          <Button type="submit" disabled={sending || !draft.trim()}>
            <Send className="h-4 w-4 mr-2" />
            {sending ? 'Sending...' : 'Send'}
          </Button>
        </div>
      </form>
    </div>
  );
}
