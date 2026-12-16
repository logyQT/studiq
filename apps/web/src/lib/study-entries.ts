/**
 * Which study entries the learn page offers.
 *
 * The two server feeds are independent: `/practice/review` returns due cards and
 * `/practice/new` returns new cards inside the daily budget. A due card no longer
 * hides the new-card entry, so the student can learn new cards first (#1915).
 */
export interface StudyEntries {
  review: boolean;
  learn: boolean;
}

export function studyEntries(dueCount: number, remainingNew: number): StudyEntries {
  return { review: dueCount > 0, learn: remainingNew > 0 };
}
