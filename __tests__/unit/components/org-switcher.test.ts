/**
 * Render guard for the org switcher's personal-workspace identity (#1941).
 *
 * The trigger is server markup; the menu content is portaled and only mounted
 * while open, so the menu parts become plain wrappers here, as in the action
 * menu's render test. The trigger and the rows are then read from the markup:
 * one identity per workspace, and one current marker per menu.
 */

import type * as Ui from '@studiq/ui';
import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarProvider } from '@studiq/ui';
import { OrgSwitcher } from '@/components/layout/org-switcher';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import type { OrgMembership } from '@/lib/orgs';

const messages = { en, pl } as const;

type Membership = Pick<OrgMembership, 'id' | 'name' | 'orgRoleName' | 'isActive' | 'logo_url'>;

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  orgs: [] as Membership[],
  activeOrg: null as Membership | null,
  accountType: undefined as string | undefined,
  logoUrl: null as string | null,
}));

function org(id: string, name: string, isActive = false): Membership {
  return { id, name, orgRoleName: 'owner', isActive, logo_url: null };
}

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container = (slot: string) =>
    function MockPart({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-slot': slot }, children);
    };
  return {
    ...(await importOriginal<typeof Ui>()),
    DropdownMenu: container('dropdown-menu'),
    DropdownMenuTrigger: container('dropdown-menu-trigger'),
    DropdownMenuContent: container('dropdown-menu-content'),
    DropdownMenuLabel: container('dropdown-menu-label'),
    DropdownMenuSeparator: () =>
      react.createElement('hr', { 'data-slot': 'dropdown-menu-separator' }),
    DropdownMenuItem: function MockItem({ children, ...props }: React.ComponentProps<'div'>) {
      return react.createElement('div', { 'data-slot': 'dropdown-menu-item', ...props }, children);
    },
  };
});

vi.mock('next/image', async () => {
  const react = await vi.importActual<typeof React>('react');
  return {
    default: ({
      src,
      alt,
      width,
      height,
      className,
    }: {
      src: string;
      alt: string;
      width: number;
      height: number;
      className?: string;
    }) => react.createElement('img', { src, alt, width, height, className }),
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
}));

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: state.user }),
}));

vi.mock('@/hooks/use-branding', () => ({
  useBranding: () => ({ logoUrl: state.logoUrl }),
}));

vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({
    orgs: state.orgs,
    activeOrg: state.activeOrg,
    activeScope: state.activeOrg ? 'org' : 'personal',
    accountType: state.accountType,
    switchOrg: () => {},
    switchToPersonal: () => {},
    isSwitching: false,
    isLoading: false,
    hasOrgsData: true,
  }),
}));

function render(locale: 'en' | 'pl'): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(SidebarProvider, null, createElement(OrgSwitcher)),
    ),
  );
}

/** The trigger's markup, from its own slot to the menu content's. */
function triggerMarkup(markup: string): string {
  return markup.slice(
    markup.indexOf('data-slot="dropdown-menu-trigger"'),
    markup.indexOf('data-slot="dropdown-menu-content"'),
  );
}

/** The menu's section header, from its own slot to the first separator. */
function headerMarkup(markup: string): string {
  return markup.slice(
    markup.indexOf('data-slot="dropdown-menu-label"'),
    markup.indexOf('data-slot="dropdown-menu-separator"'),
  );
}

/** Each item's markup, from its opening tag to the next item's. */
function itemMarkup(markup: string): string[] {
  return markup.split('<div data-slot="dropdown-menu-item"').slice(1);
}

function itemWith(rows: string[], label: string): string | undefined {
  return rows.find((row) => row.includes(`>${label}<`));
}

/** How many dividers the menu draws. */
function separatorCount(markup: string): number {
  return markup.split('<hr data-slot="dropdown-menu-separator"').length - 1;
}

beforeEach(() => {
  state.user = { id: 'user-1' };
  state.orgs = [];
  state.activeOrg = null;
  state.accountType = 'student';
  state.logoUrl = null;
});

describe('org switcher trigger', () => {
  it.each(['en', 'pl'] as const)(
    'gives a member with no active org the StudiQ mark, StudiQ and the personal name in %s',
    (locale) => {
      state.orgs = [org('org-a', 'Alpha')];

      const trigger = triggerMarkup(render(locale));

      expect(trigger).toContain('viewBox="0 0 1026 1026"');
      expect(trigger).toContain('fill="currentColor"');
      expect(trigger).not.toContain('icon.svg');
      expect(trigger).toContain(`>${messages[locale].DashboardLayout.standalone}<`);
      expect(trigger).toContain(`>${messages[locale].DashboardLayout.personal_workspace}<`);
      expect(trigger).not.toContain(`>${messages[locale].DashboardLayout.role_student}<`);
    },
  );

  it('renders the same trigger when the caller holds no organization at all', () => {
    const trigger = triggerMarkup(render('en'));

    expect(trigger).toContain(`>${en.DashboardLayout.standalone}<`);
    expect(trigger).toContain(`>${en.DashboardLayout.personal_workspace}<`);
  });

  it('keeps an active organization’s logo, name and role', () => {
    state.orgs = [org('org-a', 'Alpha', true)];
    state.activeOrg = state.orgs[0];
    state.logoUrl = 'https://example.test/logo.png';

    const trigger = triggerMarkup(render('en'));

    expect(trigger).toContain('src="https://example.test/logo.png"');
    expect(trigger).toContain('>Alpha<');
    expect(trigger).toContain('>Owner<');
  });

  it('gives a manager with no active org no personal subtitle', () => {
    state.accountType = 'manager';
    state.orgs = [org('org-a', 'Alpha')];

    const trigger = triggerMarkup(render('en'));

    expect(trigger).toContain(`>${en.DashboardLayout.standalone}<`);
    expect(trigger).not.toContain(`>${en.DashboardLayout.personal_workspace}<`);
  });
});

describe('org switcher menu', () => {
  it.each(['en', 'pl'] as const)(
    'names the menu with one header term in every state in %s',
    (locale) => {
      const expected = `>${messages[locale].DashboardLayout.spaces_label}<`;

      expect(headerMarkup(render(locale))).toContain(expected);

      state.orgs = [org('org-a', 'Alpha')];
      expect(headerMarkup(render(locale))).toContain(expected);

      state.orgs = [org('org-a', 'Alpha', true)];
      state.activeOrg = state.orgs[0];
      expect(headerMarkup(render(locale))).toContain(expected);
    },
  );

  it('removes the unused no-organisation header key', () => {
    expect(en.DashboardLayout).not.toHaveProperty('no_org');
    expect(pl.DashboardLayout).not.toHaveProperty('no_org');
  });

  it.each(['en', 'pl'] as const)('lists the Personal row before every org row in %s', (locale) => {
    const personal = `>${messages[locale].DashboardLayout.personal_workspace}<`;

    // Zero memberships: the Personal row is the first space.
    expect(itemMarkup(render(locale))[0]).toContain(personal);

    // Memberships in personal scope: Personal first, the org rows after it.
    state.orgs = [org('org-a', 'Alpha')];

    const rows = itemMarkup(render(locale));
    expect(rows[0]).toContain(personal);
    expect(rows[1]).toContain('>Alpha<');
  });

  it('draws one divider, before Join, in every menu', () => {
    state.orgs = [org('org-a', 'Alpha')];

    const personalScope = render('en');
    expect(separatorCount(personalScope)).toBe(1);
    const [spaces, join] = personalScope.split('<hr data-slot="dropdown-menu-separator"');
    expect(spaces).toContain(`>${en.DashboardLayout.personal_workspace}<`);
    expect(spaces).toContain('>Alpha<');
    expect(join).toContain(`>${en.DashboardLayout.join_org}<`);

    state.orgs = [org('org-a', 'Alpha', true)];
    state.activeOrg = state.orgs[0];
    expect(separatorCount(render('en'))).toBe(1);

    state.orgs = [];
    state.activeOrg = null;
    expect(separatorCount(render('en'))).toBe(1);

    state.accountType = 'manager';
    expect(separatorCount(render('en'))).toBe(1);
  });

  it('renders the Personal row as StudiQ over the personal name', () => {
    state.orgs = [org('org-a', 'Alpha')];

    const personal = itemWith(itemMarkup(render('en')), en.DashboardLayout.personal_workspace);

    expect(personal).toBeDefined();
    expect(personal).toContain(`>${en.DashboardLayout.standalone}<`);
    expect(personal).toContain(`>${en.DashboardLayout.personal_workspace}<`);
  });

  it('gives an org row and the Personal row the same two-line body', () => {
    state.orgs = [org('org-a', 'Alpha')];

    const rows = itemMarkup(render('en'));
    const orgRow = itemWith(rows, 'Alpha');
    const personalRow = itemWith(rows, en.DashboardLayout.personal_workspace);

    for (const row of [orgRow, personalRow]) {
      expect(row).toBeDefined();
      expect(row).toContain('truncate text-sm font-medium');
      expect(row).toContain('truncate text-xs text-muted-foreground');
    }
  });

  it('offers Join classroom in one click in both branches', () => {
    state.orgs = [org('org-a', 'Alpha')];
    expect(itemWith(itemMarkup(render('en')), en.DashboardLayout.join_org)).toBeDefined();

    state.orgs = [org('org-a', 'Alpha', true)];
    state.activeOrg = state.orgs[0];
    expect(itemWith(itemMarkup(render('en')), en.DashboardLayout.join_org)).toBeDefined();
  });

  it('checks the Personal row in personal scope and leaves every org row unchecked', () => {
    state.orgs = [org('org-a', 'Alpha'), org('org-b', 'Beta')];

    const rows = itemMarkup(render('en'));
    const personal = itemWith(rows, en.DashboardLayout.personal_workspace);

    expect(personal).toBeDefined();
    expect(personal).toContain('aria-current="true"');
    expect(personal).toContain('lucide-check');

    const orgRows = rows.filter((row) => row.includes('>Alpha<') || row.includes('>Beta<'));
    expect(orgRows).toHaveLength(2);
    for (const row of orgRows) {
      expect(row).not.toContain('aria-current');
      expect(row).not.toContain('lucide-check');
    }
  });

  it('checks the active organization’s row and leaves the Personal row unchecked', () => {
    state.orgs = [org('org-a', 'Alpha', true), org('org-b', 'Beta')];
    state.activeOrg = state.orgs[0];

    const rows = itemMarkup(render('en'));
    const active = itemWith(rows, 'Alpha');
    const other = itemWith(rows, 'Beta');
    const personal = itemWith(rows, en.DashboardLayout.personal_workspace);

    expect(active).toContain('aria-current="true"');
    expect(active).toContain('lucide-check');
    expect(other).not.toContain('aria-current');
    expect(other).not.toContain('lucide-check');
    expect(personal).toBeDefined();
    expect(personal).not.toContain('aria-current');
    expect(personal).not.toContain('lucide-check');
  });

  it('offers a manager no Personal row, in or out of an organization', () => {
    state.accountType = 'manager';
    state.orgs = [org('org-a', 'Alpha')];

    expect(
      itemWith(itemMarkup(render('en')), en.DashboardLayout.personal_workspace),
    ).toBeUndefined();

    state.orgs = [org('org-a', 'Alpha', true)];
    state.activeOrg = state.orgs[0];

    expect(
      itemWith(itemMarkup(render('en')), en.DashboardLayout.personal_workspace),
    ).toBeUndefined();
  });
});
