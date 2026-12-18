import { describe, it, expect } from 'vitest';
import {
  orderTeamFeed,
  toggleReaction,
  STAFF_REACTION_EMOJI,
  validateAttachmentFile,
  formatBytes,
  MAX_ATTACHMENT_BYTES,
} from './staffAnnouncements';
import type { StaffMessage, StaffReaction } from './api';

/** Minimal StaffMessage factory for ordering tests. */
function msg(partial: Partial<StaffMessage> & { id: string; createdAt: number }): StaffMessage {
  return {
    scope: 'team',
    recordId: null,
    authorId: 'a',
    authorName: 'A',
    authorImage: null,
    body: 'x',
    updatedAt: null,
    edited: false,
    mine: false,
    mentions: [],
    isAnnouncement: false,
    pinned: false,
    reactions: [],
    ack: null,
    attachments: [],
    ...partial,
  };
}

describe('orderTeamFeed', () => {
  it('pins pinned announcements on top, newest first', () => {
    const messages = [
      msg({ id: 'a1', createdAt: 10, isAnnouncement: true, pinned: true }),
      msg({ id: 'p1', createdAt: 20 }),
      msg({ id: 'a2', createdAt: 30, isAnnouncement: true, pinned: true }),
    ];
    const { pinned, feed } = orderTeamFeed(messages);
    expect(pinned.map((m) => m.id)).toEqual(['a2', 'a1']);
    expect(feed.map((m) => m.id)).toEqual(['p1']);
  });

  it('keeps unpinned announcements in the chronological feed', () => {
    const messages = [
      msg({ id: 'p1', createdAt: 10 }),
      msg({ id: 'a1', createdAt: 20, isAnnouncement: true, pinned: false }),
      msg({ id: 'p2', createdAt: 30 }),
    ];
    const { pinned, feed } = orderTeamFeed(messages);
    expect(pinned).toEqual([]);
    expect(feed.map((m) => m.id)).toEqual(['p1', 'a1', 'p2']);
  });

  it('orders the feed oldest first regardless of input order', () => {
    const messages = [
      msg({ id: 'p2', createdAt: 30 }),
      msg({ id: 'p1', createdAt: 10 }),
    ];
    expect(orderTeamFeed(messages).feed.map((m) => m.id)).toEqual(['p1', 'p2']);
  });
});

describe('toggleReaction', () => {
  const groups = (gs: StaffReaction[]) => gs;

  it('adds a brand new reaction as mine', () => {
    expect(toggleReaction([], '👍')).toEqual([{ emoji: '👍', count: 1, mine: true }]);
  });

  it('adds the viewer to an existing reaction', () => {
    const out = toggleReaction(groups([{ emoji: '👍', count: 1, mine: false }]), '👍');
    expect(out).toEqual([{ emoji: '👍', count: 2, mine: true }]);
  });

  it('removes the viewer and drops the group when it reaches zero', () => {
    const out = toggleReaction(groups([{ emoji: '👍', count: 1, mine: true }]), '👍');
    expect(out).toEqual([]);
  });

  it('removes the viewer but keeps the group when others remain', () => {
    const out = toggleReaction(groups([{ emoji: '👍', count: 2, mine: true }]), '👍');
    expect(out).toEqual([{ emoji: '👍', count: 1, mine: false }]);
  });

  it('keeps the result in the canonical emoji order', () => {
    // Add in reverse order, expect canonical order out.
    let out: StaffReaction[] = [];
    out = toggleReaction(out, '✅');
    out = toggleReaction(out, '👍');
    expect(out.map((r) => r.emoji)).toEqual(
      STAFF_REACTION_EMOJI.filter((e) => e === '👍' || e === '✅')
    );
  });
});

describe('validateAttachmentFile', () => {
  it('accepts a PDF and common images within the cap', () => {
    for (const type of ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      expect(validateAttachmentFile({ type, size: 2048 }).ok).toBe(true);
    }
  });

  it('rejects a disallowed type', () => {
    const r = validateAttachmentFile({ type: 'text/plain', size: 10 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not allowed/i);
  });

  it('rejects an empty file and one over the cap', () => {
    expect(validateAttachmentFile({ type: 'image/png', size: 0 }).ok).toBe(false);
    expect(validateAttachmentFile({ type: 'image/png', size: MAX_ATTACHMENT_BYTES + 1 }).ok).toBe(false);
    expect(validateAttachmentFile({ type: 'image/png', size: MAX_ATTACHMENT_BYTES }).ok).toBe(true);
  });
});

describe('formatBytes', () => {
  it('formats megabytes and kilobytes readably', () => {
    expect(formatBytes(2.4 * 1024 * 1024)).toBe('2.4 MB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15 MB');
    expect(formatBytes(640 * 1024)).toBe('640 KB');
  });
  it('handles zero and negative sizes', () => {
    expect(formatBytes(0)).toBe('0 KB');
    expect(formatBytes(-10)).toBe('0 KB');
  });
});
