import { isArrayOf } from '@/lib/unknown-value';

/** The three lists `/manage/members` reads in one pass. */
export interface MembersDirectory<TMember, TGroup, TRole> {
  members: TMember[];
  /** Empty when the group list was refused; `groupsReadable` says which. */
  groups: TGroup[];
  roles: TRole[];
  groupsReadable: boolean;
}

const MEMBERS_URL = '/api/v1/organization/members';
const GROUPS_URL = '/api/v1/organization/groups';
const ROLES_URL = '/api/v1/organization/roles';

/**
 * Loads the roster, the organization's groups and its roles for
 * `/manage/members`.
 *
 * The roster and the roles are the page's subject, so a failure of either read
 * rejects the load and the page answers with its error state and a retry. The
 * group list is not the subject: a role may read the roster and not the groups —
 * the `billing` preset holds `org.seat.manage` and no `group.read`, so
 * `GET /organization/groups` answers 403 — and that refusal must not take a
 * readable roster into the error state (#1764). The group read answers `[]`
 * with `groupsReadable: false`, and the page hides the groups column and the
 * per-member group dialog.
 */
export async function loadMembersDirectory<TMember, TGroup, TRole>(
  get: (url: string) => Promise<unknown>,
): Promise<MembersDirectory<TMember, TGroup, TRole>> {
  // Settled on its own so a refusal cannot cancel the roster read, and started
  // first so its latency overlaps the two reads the page cannot do without.
  const groupRead = get(GROUPS_URL).then(
    (rows) => ({ readable: true, rows }),
    () => ({ readable: false, rows: null }),
  );

  const [memberRows, roleRows] = await Promise.all([get(MEMBERS_URL), get(ROLES_URL)]);
  const groups = await groupRead;

  return {
    members: isArrayOf<TMember>(memberRows) ? memberRows : [],
    groups: groups.readable && isArrayOf<TGroup>(groups.rows) ? groups.rows : [],
    roles: isArrayOf<TRole>(roleRows) ? roleRows : [],
    groupsReadable: groups.readable && isArrayOf<TGroup>(groups.rows),
  };
}
