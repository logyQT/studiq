import { buildCsv, neutralizeCsvFormula } from '@studiq/server/lib/csv';

/** The most members one file holds. A larger roster is refused, never cut without a word. */
export const MEMBER_EXPORT_MAX_ROWS = 5000;

export interface ExportedMember {
  fullName: string | null;
  email: string;
  role: string;
  groups: string[];
  seatPlan: string | null;
  joinedAt: string | null;
}

/** The member file (#1348). `includeSeats` is false for a caller who cannot read the licences. */
export function membersToCsv(members: ExportedMember[], includeSeats: boolean): string {
  const header = ['full_name', 'email', 'role', 'groups', 'seat_plan', 'joined_at'];
  const rows = members.map((member) => [
    neutralizeCsvFormula(member.fullName ?? ''),
    neutralizeCsvFormula(member.email),
    neutralizeCsvFormula(member.role),
    neutralizeCsvFormula(member.groups.toSorted((a, b) => a.localeCompare(b, 'pl')).join(';')),
    neutralizeCsvFormula(member.seatPlan ?? ''),
    member.joinedAt?.slice(0, 10) ?? '',
  ]);
  const seatColumn = header.indexOf('seat_plan');
  return buildCsv(
    [header, ...rows].map((row) => row.filter((_, i) => includeSeats || i !== seatColumn)),
  );
}

/** `members-{organisation}-{date}.csv`, with an ASCII name that is safe in a header. */
export function memberExportFilename(organizationName: string, now: Date): string {
  const slug = organizationName
    .replace(/ł/gi, 'l')
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `members-${slug || 'organization'}-${now.toISOString().slice(0, 10)}.csv`;
}
