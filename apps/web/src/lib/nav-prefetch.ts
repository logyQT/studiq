import type { QueryKey } from '@tanstack/react-query';
import { organizationKeys, studentStatsKeys, teacherStatsKeys } from '@/lib/query-keys';
import { TEACHER_FEED_LIMIT, TEACHER_RESULT_DAYS } from '@/lib/stats';

/**
 * The reads the `/app` and `/manage` dashboards issue. The pages import these
 * too, so a page cannot change its URL and leave the warm-up on the old one.
 */
export const STUDENT_STATS_URL = '/api/v1/stats/student';
export const STUDENT_OVERVIEW_URL = '/api/v1/stats/student/overview';
export const ORG_MEMBERS_URL = '/api/v1/organization/members';

/** One read a destination dashboard issues on mount, addressed the way that page addresses it. */
export interface NavPrefetchEntry {
  queryKey: QueryKey;
  url: string;
}

export interface NavPrefetchContext {
  /** The active org the destination reads, as `useOrgs()` resolves it for the page. */
  orgId: string | null;
  /**
   * The destination's own entitlement gate. `/edu` keeps its two insights reads
   * disabled for an unentitled teacher, so the warm-up must not fire them either.
   */
  insights: boolean;
}

/**
 * The API reads a dashboard route issues when it mounts, or no entries for any
 * other href. A warm-up writes these under the page's own query keys, so the
 * page renders the cached answer instead of its loading state.
 *
 * Only an exact href matches: `/app/flashcards` is a different screen with its
 * own reads, and a prefetch on a child link must not warm the parent dashboard.
 */
export function navPrefetchEntries(
  href: string,
  { orgId, insights }: NavPrefetchContext,
): NavPrefetchEntry[] {
  switch (href) {
    case '/app':
      return [
        { queryKey: studentStatsKeys.all, url: STUDENT_STATS_URL },
        { queryKey: studentStatsKeys.overview, url: STUDENT_OVERVIEW_URL },
      ];
    case '/edu': {
      const entries: NavPrefetchEntry[] = [
        { queryKey: teacherStatsKeys.overview(orgId), url: '/api/v1/stats/teacher' },
      ];
      if (!insights) return entries;
      entries.push(
        {
          queryKey: teacherStatsKeys.groups(orgId, TEACHER_RESULT_DAYS),
          url: `/api/v1/stats/teacher/groups?days=${TEACHER_RESULT_DAYS}`,
        },
        {
          queryKey: teacherStatsKeys.feed(orgId),
          url: `/api/v1/stats/teacher/feed?limit=${TEACHER_FEED_LIMIT}`,
        },
      );
      return entries;
    }
    case '/manage':
      // The roster read is scoped from the active org and stays disabled without one.
      return orgId
        ? [
            {
              queryKey: organizationKeys.members(orgId),
              url: ORG_MEMBERS_URL,
            },
          ]
        : [];
    default:
      return [];
  }
}
