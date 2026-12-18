import type { StaffMessage, StaffReaction } from './api';

/** The fixed reaction set, in render order. Mirrors STAFF_REACTION_EMOJI on the
 * server (functions/lib/staff-messages.ts). */
export const STAFF_REACTION_EMOJI = ['👍', '❤️', '🎉', '👀', '✅'] as const;

/** Attachment limits, mirrored from the server so the picker can reject a file
 * before uploading it. The server is still the real gate. */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
] as const;
/** The file input `accept` value for the attachment picker. */
export const ATTACHMENT_ACCEPT = '.pdf,image/png,image/jpeg,image/gif,image/webp';

export interface AttachmentCheck {
  ok: boolean;
  error?: string;
}

/**
 * Validate a chosen file by type and size before uploading, for quick feedback.
 * Pure, so it is unit tested.
 */
export function validateAttachmentFile(file: { type: string; size: number }): AttachmentCheck {
  if (!(ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, error: 'That file type is not allowed. Attach a PDF or an image (PNG, JPG, GIF, or WebP).' };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: 'That file looks empty.' };
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: 'That file is too large. The limit is 15 MB.' };
  }
  return { ok: true };
}

/** A short human size like "2.4 MB" or "640 KB". Pure, so it is unit tested. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(mb >= 10 ? 0 : 1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

export interface OrderedTeamFeed {
  /** Pinned announcements, newest first, shown above the feed. */
  pinned: StaffMessage[];
  /** Everything else (plain posts and unpinned announcements), oldest first. */
  feed: StaffMessage[];
}

/**
 * Split the Team channel into the pinned announcement area and the normal
 * chronological feed. A pinned announcement sits on top (newest first); an
 * unpinned announcement keeps its badge but falls back into the feed in time
 * order. Pure, so it is unit tested.
 */
export function orderTeamFeed(messages: StaffMessage[]): OrderedTeamFeed {
  const pinned = messages
    .filter((m) => m.isAnnouncement && m.pinned)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt);
  const feed = messages
    .filter((m) => !(m.isAnnouncement && m.pinned))
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);
  return { pinned, feed };
}

/**
 * Apply the viewer toggling one emoji to a grouped reaction list, matching what
 * the server returns, for an optimistic update. Toggling an emoji the viewer
 * already used removes their reaction (and drops the group when it hits zero);
 * otherwise it adds it. The result stays in the canonical emoji order. Pure, so
 * it is unit tested.
 */
export function toggleReaction(
  reactions: StaffReaction[],
  emoji: string,
  order: readonly string[] = STAFF_REACTION_EMOJI
): StaffReaction[] {
  const existing = reactions.find((r) => r.emoji === emoji);
  let next: StaffReaction[];
  if (existing) {
    if (existing.mine) {
      const count = existing.count - 1;
      next = count <= 0
        ? reactions.filter((r) => r.emoji !== emoji)
        : reactions.map((r) => (r.emoji === emoji ? { ...r, count, mine: false } : r));
    } else {
      next = reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r));
    }
  } else {
    next = [...reactions, { emoji, count: 1, mine: true }];
  }
  return next.slice().sort((a, b) => order.indexOf(a.emoji) - order.indexOf(b.emoji));
}
