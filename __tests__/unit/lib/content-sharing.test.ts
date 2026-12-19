import { describe, expect, it } from 'vitest';
import {
  mergeRecentGroupIds,
  planQuickShare,
  planUnshare,
  RECENT_LIMIT,
  recentStorageKey,
  resolveRecentGroupIds,
  resolveSharedGroups,
} from '@/lib/content-sharing';

const groups = [
  { id: 'g1', name: 'Group One' },
  { id: 'g2', name: 'Group Two' },
  { id: 'g3', name: 'Group Three' },
  { id: 'g4', name: 'Group Four' },
];

describe('content sharing helpers', () => {
  it('scopes the recent store per organization and user', () => {
    expect(recentStorageKey('org-1', 'user-1')).toBe('studiq:recent-shared-groups:org-1:user-1');
    expect(recentStorageKey(null, 'user-1')).toBe('studiq:recent-shared-groups:personal:user-1');
    expect(recentStorageKey(undefined, 'user-1')).toBe(
      'studiq:recent-shared-groups:personal:user-1',
    );
  });

  it('seeds recents from stored ids before item usage, sorted by use count and capped', () => {
    const items = [
      { id: 'd3', name: 'D3', visibility: 'group' as const, groupIds: ['g2'] },
      { id: 'd2', name: 'D2', visibility: 'group' as const, groupIds: ['g3', 'g1'] },
      { id: 'd1', name: 'D1', visibility: 'group' as const, groupIds: ['g1'] },
      { id: 'd0', name: 'D0', visibility: 'personal' as const, groupIds: ['g4'] },
    ];

    expect(resolveRecentGroupIds(['unknown'], groups, items)).toEqual(['g1', 'g2', 'g3']);
    expect(resolveRecentGroupIds(['g4'], groups, items)).toEqual(['g4', 'g1', 'g2', 'g3']);
    expect(resolveRecentGroupIds(['g4', 'g3'], groups, items)).toHaveLength(RECENT_LIMIT);
    expect(RECENT_LIMIT).toBe(4);
  });

  it('merges quick-shared ids to the front without duplicates and keeps the cap', () => {
    expect(mergeRecentGroupIds(['g1', 'g2', 'g3'], ['g2', 'g4'])).toEqual(['g2', 'g4', 'g1', 'g3']);
    expect(mergeRecentGroupIds(['g2', 'g1', 'g3'], ['g4', 'g3'])).toEqual(['g4', 'g3', 'g2', 'g1']);
  });

  it('plans unsharing with the last group making the item private', () => {
    const shared = {
      id: 'd1',
      name: 'Deck',
      visibility: 'group' as const,
      groupIds: ['g2', 'g1'],
    };

    expect(planUnshare(shared, 'g2')).toEqual({
      id: 'd1',
      visibility: 'group',
      groupIds: ['g1'],
    });
    expect(planUnshare({ ...shared, groupIds: ['g1'] }, 'g1')).toEqual({
      id: 'd1',
      visibility: 'personal',
      groupIds: [],
    });
    expect(planUnshare({ id: 'd2', name: 'Empty' }, 'g1')).toEqual({
      id: 'd2',
      visibility: 'personal',
      groupIds: [],
    });
  });

  it('plans a quick share as the union of existing and new groups', () => {
    expect(
      planQuickShare({ id: 'd1', name: 'Deck', visibility: 'group', groupIds: ['g2'] }, 'g1'),
    ).toEqual({ id: 'd1', visibility: 'group', groupIds: ['g1', 'g2'] });
    expect(
      planQuickShare({ id: 'd2', name: 'Private', visibility: 'personal', groupIds: ['g3'] }, 'g1'),
    ).toEqual({ id: 'd2', visibility: 'group', groupIds: ['g1'] });
  });

  it('resolves shared groups from the directory and marks ones the caller cannot unshare', () => {
    expect(resolveSharedGroups(['g2', 'g1'], groups, [groups[0]!, groups[2]!])).toEqual({
      sharedGroups: [groups[0]!, groups[1]!],
      unshareableGroupIds: ['g2'],
    });
    expect(resolveSharedGroups(undefined, groups, groups)).toEqual({
      sharedGroups: [],
      unshareableGroupIds: [],
    });
  });
});
