import { describe, it, expect } from 'vitest';
import {
  isStaffScope,
  isReactionEmoji,
  mentionDeepLink,
  scopeLabel,
  serializeStaffMessage,
  groupReactions,
  computeSeenBy,
  unreadTotal,
  STAFF_REACTION_EMOJI,
} from './staff-messages';

describe('isStaffScope', () => {
  it('accepts the five known scopes', () => {
    for (const s of ['tenant', 'property', 'maintenance', 'task', 'team']) {
      expect(isStaffScope(s)).toBe(true);
    }
  });
  it('rejects anything else', () => {
    expect(isStaffScope('realtor')).toBe(false);
    expect(isStaffScope('')).toBe(false);
    expect(isStaffScope(null)).toBe(false);
    expect(isStaffScope(5)).toBe(false);
  });
});

describe('mentionDeepLink', () => {
  it('deep-links records with ids to their own page', () => {
    expect(mentionDeepLink('tenant', 't1')).toBe('/tenants/t1');
    expect(mentionDeepLink('property', 'p9')).toBe('/properties/p9');
  });
  it('sends maintenance and task to their list pages', () => {
    expect(mentionDeepLink('maintenance', 'm1')).toBe('/maintenance');
    expect(mentionDeepLink('task', 'k1')).toBe('/tasks');
  });
  it('sends the team channel to /team', () => {
    expect(mentionDeepLink('team', null)).toBe('/team');
  });
  it('falls back to /team when a record scope has no id', () => {
    expect(mentionDeepLink('tenant', null)).toBe('/team');
    expect(mentionDeepLink('property', undefined)).toBe('/team');
  });
});

describe('scopeLabel', () => {
  it('gives a readable label per scope', () => {
    expect(scopeLabel('tenant')).toBe('tenant');
    expect(scopeLabel('maintenance')).toBe('maintenance request');
    expect(scopeLabel('team')).toBe('Team channel');
  });
});

describe('serializeStaffMessage', () => {
  const base = {
    id: 'm1', scope: 'team', record_id: null, author_id: 'u1',
    author_name: 'Belle Dunn', author_image: 'img1', body: 'hi',
    created_at: 100, updated_at: null,
  };

  it('marks a message mine when the viewer is the author', () => {
    const out = serializeStaffMessage(base, 'u1', []);
    expect(out.mine).toBe(true);
    expect(out.edited).toBe(false);
    expect(out.authorImage).toBe('/api/photo/img1');
    expect(out.recordId).toBeNull();
  });

  it('marks a message not mine for another viewer', () => {
    expect(serializeStaffMessage(base, 'u2', []).mine).toBe(false);
  });

  it('flags edited when updated_at is set and carries mentions', () => {
    const out = serializeStaffMessage({ ...base, updated_at: 200 }, 'u1', [{ id: 'u2', name: 'Sam' }]);
    expect(out.edited).toBe(true);
    expect(out.updatedAt).toBe(200);
    expect(out.mentions).toEqual([{ id: 'u2', name: 'Sam' }]);
  });

  it('falls back to a placeholder name and null image when the author is gone', () => {
    const out = serializeStaffMessage({ ...base, author_name: null, author_image: null }, 'u1', []);
    expect(out.authorName).toBe('Removed user');
    expect(out.authorImage).toBeNull();
  });

  it('defaults the announcement board fields for a plain message', () => {
    const out = serializeStaffMessage(base, 'u1', []);
    expect(out.isAnnouncement).toBe(false);
    expect(out.pinned).toBe(false);
    expect(out.reactions).toEqual([]);
    expect(out.ack).toBeNull();
  });

  it('surfaces announcement flags and the passed reactions and ack', () => {
    const out = serializeStaffMessage(
      { ...base, is_announcement: 1, pinned: 1 },
      'u1',
      [],
      { reactions: [{ emoji: '👍', count: 2, mine: true }], ack: { acknowledgedByMe: true, seenCount: 2, total: 5 } }
    );
    expect(out.isAnnouncement).toBe(true);
    expect(out.pinned).toBe(true);
    expect(out.reactions).toEqual([{ emoji: '👍', count: 2, mine: true }]);
    expect(out.ack).toEqual({ acknowledgedByMe: true, seenCount: 2, total: 5 });
  });
});

describe('isReactionEmoji', () => {
  it('accepts the fixed reaction set', () => {
    for (const e of STAFF_REACTION_EMOJI) expect(isReactionEmoji(e)).toBe(true);
  });
  it('rejects anything outside the set', () => {
    expect(isReactionEmoji('🤡')).toBe(false);
    expect(isReactionEmoji('')).toBe(false);
    expect(isReactionEmoji(null)).toBe(false);
    expect(isReactionEmoji(42)).toBe(false);
  });
});

describe('groupReactions', () => {
  it('tallies per emoji in the canonical order and drops unused ones', () => {
    const rows = [
      { emoji: '❤️', userId: 'a' },
      { emoji: '👍', userId: 'a' },
      { emoji: '👍', userId: 'b' },
    ];
    expect(groupReactions(rows, 'z')).toEqual([
      { emoji: '👍', count: 2, mine: false },
      { emoji: '❤️', count: 1, mine: false },
    ]);
  });

  it('marks the viewer\'s own reactions as mine', () => {
    const rows = [
      { emoji: '👍', userId: 'me' },
      { emoji: '👍', userId: 'b' },
      { emoji: '🎉', userId: 'b' },
    ];
    const out = groupReactions(rows, 'me');
    expect(out).toEqual([
      { emoji: '👍', count: 2, mine: true },
      { emoji: '🎉', count: 1, mine: false },
    ]);
  });

  it('returns an empty list when there are no reactions', () => {
    expect(groupReactions([], 'me')).toEqual([]);
  });
});

describe('computeSeenBy', () => {
  const team = [
    { id: 'author', name: 'Belle' },
    { id: 'u2', name: 'Sam' },
    { id: 'u3', name: 'Dana' },
  ];

  it('always counts the author as having seen it', () => {
    const out = computeSeenBy(team, [], 'author');
    expect(out.seenCount).toBe(1);
    expect(out.total).toBe(3);
    expect(out.seen.map((u) => u.id)).toEqual(['author']);
    expect(out.notYet.map((u) => u.id)).toEqual(['u2', 'u3']);
  });

  it('adds acknowledgers to the seen list', () => {
    const out = computeSeenBy(team, ['u2'], 'author');
    expect(out.seenCount).toBe(2);
    expect(out.seen.map((u) => u.id).sort()).toEqual(['author', 'u2']);
    expect(out.notYet.map((u) => u.id)).toEqual(['u3']);
  });

  it('ignores acks from people no longer on the team', () => {
    const out = computeSeenBy(team, ['gone', 'u3'], 'author');
    expect(out.seenCount).toBe(2);
    expect(out.total).toBe(3);
    expect(out.notYet.map((u) => u.id)).toEqual(['u2']);
  });
});

describe('unreadTotal', () => {
  it('sums the two independent sources', () => {
    expect(unreadTotal(3, 2)).toBe(5);
    expect(unreadTotal(0, 0)).toBe(0);
  });
  it('never goes negative on odd input', () => {
    expect(unreadTotal(-4, -1)).toBe(0);
    expect(unreadTotal(2, -1)).toBe(2);
  });
});
