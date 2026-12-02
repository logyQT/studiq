import { AccountType, type RequestContext } from '@studiq/authz';
import { OrganizationMemberController } from '@studiq/server/controllers/organization-member.controller';
import { memberExportFilename, membersToCsv } from '@studiq/server/lib/member-export';
import { success } from '@studiq/server/lib/service-result';
import { OrganizationMemberService } from '@studiq/server/services/organization-member.service';
import { describe, expect, it, vi } from 'vitest';
import { asService } from '#test/helpers/service-double';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

// #1348: the member list as a CSV file.

const ctx: RequestContext = {
  userId: 'manager-1',
  accountType: AccountType.MANAGER,
  traceId: 'test',
  url: '',
  method: 'GET',
  activeOrgId: 'org-1',
  orgRoleId: 'role-manager',
  groupIds: [],
  permissionScopes: { 'org.member.manage': 'organization' },
};

const member = {
  fullName: '=HYPERLINK("x")',
  email: 'a@example.com',
  role: 'Teacher',
  groups: ['1A', '2B'],
  seatPlan: 'edu',
  joinedAt: '2026-09-01T10:00:00Z',
};

/** A query that answers `data` however it is chained. */
function query(data: unknown) {
  const result = { data, error: null };
  const promise = Promise.resolve(result);
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    in: vi.fn(() => q),
    order: vi.fn(() => q),
    range: vi.fn(() => q),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: promise.then.bind(promise),
  };
  return q;
}

/** One `org_members` row as the export selects it. */
const row = (id: string, name: string) => ({
  user_id: id,
  joined_at: null,
  org_roles: { name: 'teacher', display_name: null },
  profiles: { email: `${id}@example.com`, full_name: name },
});

describe('member CSV (#1348)', () => {
  it('neutralizes a formula, joins the groups and keeps the date of joining', () => {
    const [header, line] = membersToCsv([member], true).replace('﻿', '').split('\n');

    expect(header).toBe('full_name,email,role,groups,seat_plan,joined_at');
    expect(line).toBe(`"'=HYPERLINK(""x"")",a@example.com,Teacher,1A;2B,edu,2026-09-01`);
  });

  it('leaves the seat column out for a caller who cannot read licences', () => {
    const csv = membersToCsv([member], false);

    expect(csv).not.toContain('seat_plan');
    expect(csv).not.toContain(',edu,');
  });

  it('builds an ASCII file name', () => {
    expect(memberExportFilename('Łódź "SP" 1', new Date('2026-12-02T10:00:00Z'))).toBe(
      'members-lodz-sp-1-2026-12-02.csv',
    );
  });

  it('applies the role and the search of the page, inside the active organisation', async () => {
    const members = query([row('u-1', 'Anna Nowak'), row('u-2', 'Jan Kowalski')]);
    const tables: Record<string, ReturnType<typeof query>> = {
      organizations: query({ name: 'School' }),
      org_members: members,
      group_members: query([]),
    };
    const client = mockSupabaseClient();
    client.from.mockImplementation((table: string) => tables[table]);
    const service = new OrganizationMemberService(() => Promise.resolve(client));

    const result = await service.exportMembers(ctx, {
      role: 'teacher',
      search: 'NOWAK',
      includeSeats: false,
    });

    expect(members.eq).toHaveBeenCalledWith('organization_id', 'org-1');
    expect(members.eq).toHaveBeenCalledWith('org_roles.name', 'teacher');
    expect(result.success && result.data.body).toContain('Anna Nowak');
    expect(result.success && result.data.body).not.toContain('Jan Kowalski');
  });

  it('refuses a caller without org.member.manage, and reads nothing', async () => {
    const exportMembers = vi.fn().mockResolvedValue(success({}));
    const controller = new OrganizationMemberController(
      asService<OrganizationMemberService>({ exportMembers }),
    );
    const teacher: RequestContext = { ...ctx, permissionScopes: { 'group.manage': 'group' } };

    await expect(controller.exportMembers(teacher, {})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(exportMembers).not.toHaveBeenCalled();
  });
});
