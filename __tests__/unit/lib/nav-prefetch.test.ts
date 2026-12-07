import { describe, expect, it } from 'vitest';
import { navPrefetchEntries } from '@/lib/nav-prefetch';
import { organizationKeys, studentStatsKeys, teacherStatsKeys } from '@/lib/query-keys';

const ORG = 'org-1';
const READY = { orgId: ORG, insights: true };

/**
 * A warm-up only helps when it writes the entry the destination page reads: the
 * same query key, or the page ignores it, and the same URL, or the page refetches
 * what was just fetched. The URLs are spelled out rather than built from the
 * constants so a change to the wire contract shows up here.
 */
describe('navPrefetchEntries', () => {
  it('maps /app to the two student reads its dashboard issues', () => {
    expect(navPrefetchEntries('/app', READY)).toEqual([
      { queryKey: studentStatsKeys.all, url: '/api/v1/stats/student' },
      { queryKey: studentStatsKeys.overview, url: '/api/v1/stats/student/overview' },
    ]);
  });

  it('maps /edu to the overview, group and feed reads under the active org', () => {
    expect(navPrefetchEntries('/edu', READY)).toEqual([
      { queryKey: teacherStatsKeys.overview(ORG), url: '/api/v1/stats/teacher' },
      { queryKey: teacherStatsKeys.groups(ORG, 30), url: '/api/v1/stats/teacher/groups?days=30' },
      { queryKey: teacherStatsKeys.feed(ORG), url: '/api/v1/stats/teacher/feed?limit=10' },
    ]);
  });

  it('leaves the two gated /edu reads out for an unentitled teacher', () => {
    expect(navPrefetchEntries('/edu', { orgId: ORG, insights: false })).toEqual([
      { queryKey: teacherStatsKeys.overview(ORG), url: '/api/v1/stats/teacher' },
    ]);
  });

  it('maps /manage to the roster read of the active org', () => {
    expect(navPrefetchEntries('/manage', READY)).toEqual([
      { queryKey: organizationKeys.members(ORG), url: '/api/v1/organization/members' },
    ]);
  });

  it('maps /manage to nothing while there is no active org', () => {
    expect(navPrefetchEntries('/manage', { orgId: null, insights: true })).toEqual([]);
  });

  it.each(['/', '', '/app/flashcards', '/edu/stats', '/manage/members', '/app/'])(
    'returns no entries for %j, which is not one of the three dashboards',
    (href) => {
      expect(navPrefetchEntries(href, READY)).toEqual([]);
    },
  );
});
