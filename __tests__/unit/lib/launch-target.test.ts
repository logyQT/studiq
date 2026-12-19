import { Permission } from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import type { PermissionMap } from '@/lib/dashboard-home';
import {
  isRecordablePath,
  LAST_ROUTE_TTL_MS,
  parseStoredRoute,
  resolveLaunchTarget,
  type LaunchTargetInput,
  type StoredRoute,
} from '@/lib/launch-target';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;
const ORG_ID = 'org-1';
const DECK_PATH = '/app/flashcards/deck-1';

const PERSONAL: PermissionMap = {};
const EDUCATOR: PermissionMap = { [Permission.GROUP_MANAGE]: 'group' };
const MANAGER: PermissionMap = { [Permission.ORG_MEMBER_MANAGE]: 'organization' };

function route(overrides: Partial<StoredRoute> = {}): StoredRoute {
  return { path: DECK_PATH, orgId: ORG_ID, at: NOW - 2 * DAY_MS, ...overrides };
}

function resolve(overrides: Partial<LaunchTargetInput> = {}): string | null {
  return resolveLaunchTarget({
    permissions: PERSONAL,
    activeOrgId: ORG_ID,
    stored: route(),
    now: NOW,
    installed: true,
    ...overrides,
  });
}

describe('resolveLaunchTarget', () => {
  it('resumes a fresh entry for the active org when installed', () => {
    expect(resolve()).toBe(DECK_PATH);
  });

  it('resumes an entry just inside the TTL', () => {
    expect(resolve({ stored: route({ at: NOW - LAST_ROUTE_TTL_MS + 1 }) })).toBe(DECK_PATH);
  });

  it('resumes an entry exactly at the TTL boundary', () => {
    expect(resolve({ stored: route({ at: NOW - LAST_ROUTE_TTL_MS }) })).toBe(DECK_PATH);
  });

  it('refuses an entry just outside the TTL', () => {
    expect(resolve({ stored: route({ at: NOW - LAST_ROUTE_TTL_MS - 1 }) })).toBeNull();
  });

  it('refuses an entry stamped in the future', () => {
    expect(resolve({ stored: route({ at: NOW + 1 }) })).toBeNull();
  });

  it('refuses a stored entry when the app is not installed', () => {
    expect(resolve({ installed: false })).toBeNull();
  });

  it('refuses an absent entry', () => {
    expect(resolve({ stored: null })).toBeNull();
  });

  it('refuses an entry from another org', () => {
    expect(resolve({ stored: route({ orgId: 'org-2' }) })).toBeNull();
  });

  it('refuses a personal entry while an org is active', () => {
    expect(resolve({ stored: route({ orgId: null }) })).toBeNull();
  });

  it('refuses an org entry on the personal layer', () => {
    expect(resolve({ activeOrgId: null })).toBeNull();
  });

  it('resumes a personal entry on the personal layer', () => {
    expect(resolve({ stored: route({ orgId: null }), activeOrgId: null })).toBe(DECK_PATH);
  });

  it('keeps a recordable query on the resumed path', () => {
    expect(resolve({ stored: route({ path: `${DECK_PATH}?tab=cards` }) })).toBe(
      `${DECK_PATH}?tab=cards`,
    );
  });

  it.each([
    ['/app/flashcards/deck-1', PERSONAL],
    ['/edu/assignments/a-1', EDUCATOR],
    ['/manage/settings', MANAGER],
  ])('resumes %s when the area is permitted', (path, permissions) => {
    expect(resolve({ stored: route({ path }), permissions })).toBe(path);
  });

  it('refuses a /manage path without an org key', () => {
    expect(resolve({ stored: route({ path: '/manage/settings' }) })).toBeNull();
  });

  it('refuses an /edu path without a class key', () => {
    expect(resolve({ stored: route({ path: '/edu/assignments/a-1' }), permissions: MANAGER })).toBe(
      null,
    );
  });
});

describe('resolveLaunchTarget safety gate', () => {
  const deniedPaths = [
    '/login',
    '/login/reset',
    '/register',
    '/join',
    '/join?token=abc',
    '/auth/callback?token_hash=abc',
    '/password/reset',
    '/setup',
    '/setup/step',
    '/checkout',
    '/billing/success?session_id=abc',
    '/api/v1/me',
    '/dashboard',
    '/app/billing',
    '/edu/join',
    '/manage/checkout',
    '/app/auth/callback',
    '/app/password/update',
    '/edu/setup',
  ];

  it.each(deniedPaths)('refuses %s', (path) => {
    expect(resolve({ stored: route({ path }) })).toBeNull();
  });

  it.each(['token', 'token_hash', 'code', 'session_id', 'next', 'error'])(
    'refuses a path carrying ?%s=',
    (param) => {
      expect(resolve({ stored: route({ path: `${DECK_PATH}?${param}=value` }) })).toBeNull();
    },
  );

  it.each([
    ['https://evil.example/app/deck', null],
    ['//evil.example/app/deck', null],
  ])('refuses %s through the safe-path gate', (path, expected) => {
    expect(resolve({ stored: route({ path }) })).toBe(expected);
  });
});

describe('isRecordablePath', () => {
  it.each(['/app', '/app/flashcards/deck-1', '/edu/assignments/a-1', '/manage/settings'])(
    'accepts %s',
    (path) => {
      expect(isRecordablePath(path)).toBe(true);
    },
  );

  it.each([
    '/dashboard',
    '/app/auth/callback',
    '/app/deck?token=x',
    '/billing/success?session_id=x',
    '/',
  ])('rejects %s', (path) => {
    expect(isRecordablePath(path)).toBe(false);
  });
});

describe('parseStoredRoute', () => {
  it('parses a valid entry', () => {
    expect(parseStoredRoute(JSON.stringify({ path: DECK_PATH, orgId: ORG_ID, at: NOW }))).toEqual({
      path: DECK_PATH,
      orgId: ORG_ID,
      at: NOW,
    });
  });

  it('parses a null org', () => {
    expect(parseStoredRoute(JSON.stringify({ path: DECK_PATH, orgId: null, at: NOW }))).toEqual({
      path: DECK_PATH,
      orgId: null,
      at: NOW,
    });
  });

  it('rejects absent and malformed JSON', () => {
    expect(parseStoredRoute(null)).toBeNull();
    expect(parseStoredRoute('')).toBeNull();
    expect(parseStoredRoute('{')).toBeNull();
  });

  it('rejects JSON that is not an object', () => {
    expect(parseStoredRoute('null')).toBeNull();
    expect(parseStoredRoute('[]')).toBeNull();
  });

  it('rejects an entry with no timestamp', () => {
    expect(parseStoredRoute(JSON.stringify({ path: DECK_PATH, orgId: ORG_ID }))).toBeNull();
  });

  it('rejects a non-numeric timestamp', () => {
    expect(
      parseStoredRoute(JSON.stringify({ path: DECK_PATH, orgId: ORG_ID, at: 'now' })),
    ).toBeNull();
  });

  it('rejects a non-string path', () => {
    expect(parseStoredRoute(JSON.stringify({ path: 7, orgId: ORG_ID, at: NOW }))).toBeNull();
  });

  it('rejects an org that is neither a string nor null', () => {
    expect(parseStoredRoute(JSON.stringify({ path: DECK_PATH, orgId: 7, at: NOW }))).toBeNull();
  });
});
