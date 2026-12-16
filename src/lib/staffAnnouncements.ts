import type { StaffMessage, StaffReaction } from './api';

/** The fixed reaction set, in render order. Mirrors STAFF_REACTION_EMOJI on the
 * server (functions/lib/staff-messages.ts). */
export const STAFF_REACTION_EMOJI = ['👍', '❤️', '🎉', '👀', '✅'] as const;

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
