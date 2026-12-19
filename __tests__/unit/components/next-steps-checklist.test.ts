import { AccountType } from '@studiq/authz';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextStepsChecklist } from '@/components/shared/next-steps-checklist';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import { apiPost } from '@/lib/api';

interface QueryState {
  data?: unknown;
  isPending?: boolean;
  isError?: boolean;
  isFetching?: boolean;
}

const state = vi.hoisted(() => {
  const queries: Record<string, QueryState> = {};
  const classFlags: Record<string, boolean> = {};
  const initial = {
    accountType: 'student' as string | undefined,
    isLoading: false,
    activeOrg: { id: 'org-1' } as { id: string } | null,
    orgsPending: false,
    orgsError: false,
    hasOrgsData: true,
    entitlements: [] as string[],
    entitlementsPending: false,
    entitlementsError: false,
    hasEntitlementsData: true,
    myGroupIds: [] as string[],
    groupsReady: true,
    groupsError: false,
    queries,
    classFlags,
    effects: [] as Array<() => void>,
  };
  return initial;
});

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useEffect: (effect: () => void) => {
      state.effects.push(effect);
    },
  };
});

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({
    user: state.accountType
      ? { id: 'user-1', app_metadata: { account_type: state.accountType } }
      : null,
    isLoading: state.isLoading,
  }),
}));

vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({
    activeOrg: state.activeOrg,
    isPending: state.orgsPending,
    isError: state.orgsError,
    hasOrgsData: state.hasOrgsData,
  }),
}));

vi.mock('@/hooks/use-entitlements', () => ({
  useEntitlements: () => ({
    data: state.hasEntitlementsData ? { entitlements: state.entitlements } : undefined,
    isPending: state.entitlementsPending,
    isError: state.entitlementsError,
  }),
}));

vi.mock('@/hooks/use-group-options', () => ({
  useGroupOptions: () => ({
    myGroupIds: state.myGroupIds,
    ready: state.groupsReady,
    isError: state.groupsError,
  }),
}));

vi.mock('@/hooks/use-class-steps', () => ({
  readClassStep: (step: string) => state.classFlags[step] === true,
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: ({ url }: { url: string }) => {
    const query = state.queries[url];
    if (!query) {
      return { data: undefined, isPending: true, isError: false, isFetching: true };
    }
    return {
      data: query.data,
      isPending: query.isPending ?? false,
      isError: query.isError ?? false,
      isFetching: query.isFetching ?? false,
    };
  },
}));

vi.mock('@/lib/api', () => ({
  apiPost: vi.fn().mockResolvedValue({}),
}));

function render(persona: AccountType, locale: 'pl' | 'en' = 'en', flush = true): string {
  state.effects = [];
  const html = renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: locale === 'pl' ? pl : en, timeZone: 'UTC' },
      createElement(NextStepsChecklist, { persona }),
    ),
  );
  if (flush) flushEffects();
  return html;
}

function flushEffects() {
  const pending = state.effects.splice(0);
  for (const effect of pending) effect();
}

function stepMarkup(html: string, href: string): string {
  const start = html.indexOf(`href="${href}"`);
  return html.slice(start, html.indexOf('</a>', start));
}

const settled = (data: unknown): QueryState => ({ data });

const MANAGER_QUERIES = () => ({
  '/api/v1/organization/members': settled([
    { id: 'teacher-1', orgRoleName: 'custom-role', entitlementProfile: 'all' },
  ]),
  '/api/v1/organization/groups': settled([{ id: 'g1' }]),
  '/api/v1/organization/org-1': settled({ logo_url: null, brand_color: null }),
});

const EDUCATOR_QUERIES = () => ({
  '/api/v1/stats/teacher': settled({ totalQuestions: 2, totalFlashcards: 0 }),
  '/api/v1/organization/groups': settled([{ id: 'g1' }]),
  '/api/v1/organization/members': settled([
    { id: 'student-1', orgRoleName: 'custom-role', entitlementProfile: 'learner' },
  ]),
});

const STUDENT_STATS = {
  totalDecks: 0,
  totalFlashcards: 0,
  totalQuestionsCreated: 0,
  totalQuizzes: 0,
  flashcardsPracticed: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  state.accountType = 'student';
  state.isLoading = false;
  state.activeOrg = { id: 'org-1' };
  state.orgsPending = false;
  state.orgsError = false;
  state.hasOrgsData = true;
  state.entitlements = [];
  state.entitlementsPending = false;
  state.entitlementsError = false;
  state.hasEntitlementsData = true;
  state.myGroupIds = [];
  state.groupsReady = true;
  state.groupsError = false;
  state.queries = {};
  state.classFlags = {};
  state.effects = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the one Next steps card on the three dashboards', () => {
  it('renders the manager steps, with the branding step only when entitled', () => {
    state.accountType = 'manager';
    state.entitlements = ['branding'];
    state.queries = MANAGER_QUERIES();

    const html = render(AccountType.MANAGER);
    expect(html).toContain('Next steps');
    expect(html).toContain('Invite your teachers');
    expect(stepMarkup(html, '/manage/invites')).toContain('line-through');
    expect(html).toContain('Create a group');
    expect(html).toContain('Brand your organisation');
    expect(html).toContain('href="/manage/invites"');
    expect(html).toContain('href="/manage/groups"');
    expect(html).toContain('href="/manage/settings"');
    expect(html).not.toContain('Take your first quiz');

    state.entitlements = [];
    state.queries = MANAGER_QUERIES();
    const withoutBranding = render(AccountType.MANAGER);
    expect(withoutBranding).not.toContain('href="/manage/settings"');
    expect(withoutBranding).not.toContain('Brand your organisation');
    expect(withoutBranding).toContain('All done');
  });

  it('renders the educator steps and the all-done copy once every step is done', () => {
    state.accountType = 'educator';
    state.queries = EDUCATOR_QUERIES();

    const html = render(AccountType.EDUCATOR);
    expect(html).toContain('Create a class');
    expect(html).toContain('Bring your material');
    expect(html).toContain('Invite students');
    expect(html).toContain('href="/edu/ai"');
    expect(html).toContain('href="/edu/groups"');
    expect(html).toContain('All done');
    expect(html).toContain('Every step is done. You can dismiss this list.');
    expect(html).toContain('Hide the next steps list');
  });

  it('renders the four self-study student steps with the optional join step', () => {
    state.accountType = 'student';
    state.queries = {
      '/api/v1/stats/student': settled({ ...STUDENT_STATS, totalDecks: 1 }),
    };

    const html = render(AccountType.STUDENT);
    expect(html).toContain('Create your first deck');
    expect(html).toContain('Bring your material');
    expect(html).toContain('Take your first quiz');
    expect(html).toContain('Join a class');
    expect(html).toContain('Optional');
    expect(html).toContain('href="/app/flashcards"');
    expect(html).toContain('href="/app/ai"');
    expect(html).toContain('href="/app/study/quiz"');
    expect(html).toContain('href="/setup?intent=join"');
    expect(html).not.toContain('href="/app/join"');
    expect(html).not.toContain('All done');
  });

  it('renders the class student steps and not the self-study steps', () => {
    state.accountType = 'student';
    state.myGroupIds = ['g1'];
    state.classFlags = { shared_deck: true };
    state.queries = {
      '/api/v1/stats/student': settled(STUDENT_STATS),
      '/api/v1/flashcards/decks?limit=1&groups=g1': settled({ items: [{ id: 'd1' }] }),
      '/api/v1/assignments': settled([]),
    };

    const html = render(AccountType.STUDENT);
    expect(html).toContain('Open a deck from your class');
    expect(html).toContain('Finish your first review');
    expect(html).toContain('Bring your material');
    expect(html).toContain('Create your first deck');
    expect(html).toContain('Optional');
    expect(html).not.toContain('Check your assignments');
    expect(html).not.toContain('Take your first quiz');
    expect(html).not.toContain('Join a class');
  });

  it('renders every new key in both locales', () => {
    state.accountType = 'manager';
    state.entitlements = ['branding'];
    state.queries = MANAGER_QUERIES();

    const english = render(AccountType.MANAGER, 'en');
    const polish = render(AccountType.MANAGER, 'pl');
    expect(english).toContain('Next steps');
    expect(polish).toContain('Następne kroki');
    expect(polish).toContain('Zaproś wykładowców');
    expect(polish).toContain('Dodaj logo lub kolor organizacji');
    expect(Object.keys(pl.NextSteps.steps).toSorted()).toEqual(
      Object.keys(en.NextSteps.steps).toSorted(),
    );
  });

  it('hides the card when another persona, an untyped call, or a failed read is present', () => {
    state.accountType = 'manager';
    state.queries = MANAGER_QUERIES();
    expect(render(AccountType.EDUCATOR)).toBe('');

    state.accountType = 'manager';
    expect(render(AccountType.MANAGER)).not.toBe('');

    state.accountType = undefined;
    expect(render(AccountType.MANAGER)).toBe('');

    state.accountType = 'manager';
    state.queries = {
      ...MANAGER_QUERIES(),
      '/api/v1/organization/members': { isError: true },
    };
    expect(render(AccountType.MANAGER)).toBe('');

    state.queries = {
      ...MANAGER_QUERIES(),
      '/api/v1/organization/groups': { isPending: true, isFetching: true },
    };
    expect(render(AccountType.MANAGER)).toBe('');
  });

  it('hides the card until the class membership read settles', () => {
    state.accountType = 'student';
    state.groupsReady = false;
    state.queries = {
      '/api/v1/stats/student': settled(STUDENT_STATS),
    };
    expect(render(AccountType.STUDENT)).toBe('');
  });

  it('hides the card when the class membership read fails, not the self-study list', () => {
    state.accountType = 'student';
    state.groupsError = true;
    state.queries = {
      '/api/v1/stats/student': settled(STUDENT_STATS),
    };
    expect(render(AccountType.STUDENT)).toBe('');
  });

  it('keeps the teacher invitation open when the roster has only the admin row', () => {
    state.accountType = 'manager';
    state.queries = {
      ...MANAGER_QUERIES(),
      '/api/v1/organization/members': settled([
        { id: 'user-1', orgRoleName: 'admin', entitlementProfile: 'all' },
      ]),
      '/api/v1/organization/groups': settled([]),
    };

    const html = render(AccountType.MANAGER);
    expect(stepMarkup(html, '/manage/invites')).toContain('Invite your teachers');
    expect(stepMarkup(html, '/manage/invites')).not.toContain('line-through');
    expect(html).not.toContain('All done');
  });

  it('does not count another admin row or the manager own custom-role row as a teacher', () => {
    state.accountType = 'manager';
    state.queries = {
      ...MANAGER_QUERIES(),
      '/api/v1/organization/members': settled([
        { id: 'other-admin', orgRoleName: 'admin', entitlementProfile: 'all' },
      ]),
    };
    const otherAdmin = render(AccountType.MANAGER);
    expect(stepMarkup(otherAdmin, '/manage/invites')).not.toContain('line-through');
    expect(otherAdmin).not.toContain('All done');

    state.queries = {
      ...MANAGER_QUERIES(),
      '/api/v1/organization/members': settled([
        { id: 'user-1', orgRoleName: 'custom-role', entitlementProfile: 'all' },
      ]),
    };
    const ownRow = render(AccountType.MANAGER);
    expect(stepMarkup(ownRow, '/manage/invites')).not.toContain('line-through');
    expect(ownRow).not.toContain('All done');
  });

  it('hides the card and posts no completion event when /me/orgs failed without cached data', () => {
    state.accountType = 'student';
    state.activeOrg = null;
    state.orgsError = true;
    state.hasOrgsData = false;
    state.queries = {
      '/api/v1/stats/student': settled({
        ...STUDENT_STATS,
        totalDecks: 1,
        totalFlashcards: 1,
        totalQuizzes: 1,
      }),
    };

    expect(render(AccountType.STUDENT)).toBe('');
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('hides the card and posts no completion event when /me/entitlements failed without cached data', () => {
    state.accountType = 'manager';
    state.entitlementsError = true;
    state.hasEntitlementsData = false;
    state.queries = MANAGER_QUERIES();

    expect(render(AccountType.MANAGER)).toBe('');
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('keeps the cached org and entitlement answers after a failed background refetch', () => {
    state.accountType = 'manager';
    state.entitlements = ['branding'];
    state.queries = MANAGER_QUERIES();
    state.orgsError = true;
    state.entitlementsError = true;

    const html = render(AccountType.MANAGER);
    expect(html).toContain('Next steps');
    expect(html).toContain('href="/manage/settings"');
    expect(stepMarkup(html, '/manage/invites')).toContain('line-through');
  });

  it('posts the completion event once per mount when storage throws', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
    });
    state.accountType = 'manager';
    state.queries = MANAGER_QUERIES();

    const html = render(AccountType.MANAGER, 'en', false);
    expect(html).toContain('All done');
    const pending = [...state.effects];
    for (const effect of pending) effect();
    for (const effect of pending) effect();
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(apiPost).toHaveBeenCalledWith('/api/v1/setup/events', {
      event: 'setup.checklist_completed',
      persona: 'manager',
    });
  });
});
