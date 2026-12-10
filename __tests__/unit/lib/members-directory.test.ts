import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { loadMembersDirectory } from '@/lib/members-directory';

interface Member {
  id: string;
  email: string;
}

interface Group {
  id: string;
  name: string;
}

interface Role {
  id: string;
  name: string;
}

const members: Member[] = [
  { id: 'u1', email: 'anna@example.com' },
  { id: 'u2', email: 'jan@example.com' },
];
const groups: Group[] = [{ id: 'g1', name: 'Klasa 1A' }];
const roles: Role[] = [{ id: 'r1', name: 'billing' }];

/** Answers the members page's three lists; `refuse` names the paths that answer 403. */
function fetcher(refuse: readonly string[] = []) {
  return (url: string): Promise<unknown> => {
    if (refuse.some((path) => url.endsWith(path))) {
      return Promise.reject(new ApiError('FORBIDDEN', 403));
    }
    if (url.endsWith('/organization/members')) return Promise.resolve(members);
    if (url.endsWith('/organization/groups')) return Promise.resolve(groups);
    return Promise.resolve(roles);
  };
}

describe('loadMembersDirectory', () => {
  it('keeps the roster when the group list is forbidden', async () => {
    // The `billing` preset reads the roster through `org.seat.manage` and holds
    // no `group.read`, so the group list answers 403 (#1764). That refusal is
    // the group surface's absence, not the page's failure.
    const directory = await loadMembersDirectory<Member, Group, Role>(
      fetcher(['/organization/groups']),
    );

    expect(directory.members).toEqual(members);
    expect(directory.roles).toEqual(roles);
    expect(directory.groups).toEqual([]);
    expect(directory.groupsReadable).toBe(false);
  });

  it('keeps the groups and reports them readable for a group.read holder', async () => {
    const directory = await loadMembersDirectory<Member, Group, Role>(fetcher());

    expect(directory.members).toEqual(members);
    expect(directory.roles).toEqual(roles);
    expect(directory.groups).toEqual(groups);
    expect(directory.groupsReadable).toBe(true);
  });

  it('rejects when the roster read fails, so the page shows its retry', async () => {
    await expect(
      loadMembersDirectory<Member, Group, Role>(fetcher(['/organization/members'])),
    ).rejects.toThrow('FORBIDDEN');
  });

  it('rejects when the role list fails, because the roster filter needs it', async () => {
    await expect(
      loadMembersDirectory<Member, Group, Role>(fetcher(['/organization/roles'])),
    ).rejects.toThrow('FORBIDDEN');
  });

  it('does not trust a payload that is not a list', async () => {
    const get = (url: string): Promise<unknown> =>
      Promise.resolve(url.endsWith('/organization/groups') ? { groups: 'not a list' } : members);

    const directory = await loadMembersDirectory<Member, Group, Role>(get);

    expect(directory.members).toEqual(members);
    expect(directory.groups).toEqual([]);
    // The page reads `groupsReadable` as "the groups column has data to show",
    // so a refused shape is not a readable column with nothing in it.
    expect(directory.groupsReadable).toBe(false);
  });
});
