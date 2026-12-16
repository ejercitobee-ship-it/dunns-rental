import { describe, it, expect } from 'vitest';
import { isStaffScope, mentionDeepLink, scopeLabel, serializeStaffMessage } from './staff-messages';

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
});
