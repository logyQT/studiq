import { searchPrefix } from '@/lib/problem-question-link';

export interface ReportTargetLink {
  question: { content: string; bank_id?: string | null } | null;
  group: { id: string; name?: string } | null;
}

/**
 * The reported object's page in the current view, or null when the view has no
 * page for it (or the question's bank is unknown).
 */
export function reportTargetHref(basePath: string, report: ReportTargetLink): string | null {
  if (report.question) {
    const bankId = report.question.bank_id;
    if (!bankId) return null;

    const questionPath =
      basePath === '/app'
        ? `/app/questions/${encodeURIComponent(bankId)}`
        : basePath === '/edu' || basePath === '/manage'
          ? `/edu/questions/${encodeURIComponent(bankId)}`
          : null;
    if (!questionPath) return null;

    const query = new URLSearchParams({ search: searchPrefix(report.question.content) });
    return `${questionPath}?${query.toString()}`;
  }

  if (report.group) {
    if (basePath === '/edu') return `/edu/groups/${encodeURIComponent(report.group.id)}`;
    if (basePath === '/manage') return `/manage/groups/${encodeURIComponent(report.group.id)}`;
    return null;
  }

  return null;
}
