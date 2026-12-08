import {
  ACTIVE_ORG_COOKIE,
  ACTIVE_SCOPE_COOKIE,
  clearActiveOrgCookie,
  clearPersonalScopeCookie,
  isPersonalScopeSelected,
  PERSONAL_SCOPE,
  setActiveOrgCookie,
  setPersonalScopeCookie,
} from '@studiq/server/lib/active-org-cookie';
import { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import { NEXT_COOKIE_EPOCH, reSerializeThroughNext } from '#test/helpers/next-cookie-round-trip';

describe('active-org-cookie (#186)', () => {
  it('writes a server-only (HttpOnly) active_org_id cookie', () => {
    const res = setActiveOrgCookie(new NextResponse(), 'org-1');
    const header = res.headers.get('set-cookie');

    expect(ACTIVE_ORG_COOKIE).toBe('active_org_id');
    expect(res.cookies.get('active_org_id')?.value).toBe('org-1');
    expect(header).toContain('active_org_id=org-1');
    expect(header).toContain('Max-Age=31536000');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=lax');
    expect(header).toContain('Path=/');
  });

  it('deletes the cookie with a past Expires while keeping the security flags', () => {
    const res = clearActiveOrgCookie(new NextResponse());
    const header = res.headers.get('set-cookie');

    expect(res.cookies.get('active_org_id')?.value).toBe('');
    expect(header).toContain('active_org_id=;');
    expect(header).toContain(NEXT_COOKIE_EPOCH);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=lax');
    expect(header).toContain('Path=/');
    // A `maxAge` would win over `expires` in Next's `normalizeCookie()` and push the
    // expiry a year into the future, so the clear path must not set one.
    expect(header).not.toContain('Max-Age');
  });

  it('keeps the deletion after Next re-serializes the Set-Cookie headers', () => {
    // Regression guard for the r1 bug: `maxAge: 0` is dropped by Next's cookie
    // round-trip (compact()), leaving an empty *session* cookie that survives logout.
    const headers = reSerializeThroughNext(clearActiveOrgCookie(new NextResponse()));
    const header = headers.find((cookie) => cookie.startsWith('active_org_id'));

    expect(header).toBeDefined();
    expect(header).toContain('active_org_id=;');
    expect(header).toContain(NEXT_COOKIE_EPOCH);
    expect(header).not.toContain('Max-Age');
  });

  it('writes a server-only personal active_scope cookie with the org cookie flags', () => {
    const res = setPersonalScopeCookie(new NextResponse());
    const header = res.headers.get('set-cookie');

    expect(ACTIVE_SCOPE_COOKIE).toBe('active_scope');
    expect(PERSONAL_SCOPE).toBe('personal');
    expect(res.cookies.get('active_scope')?.value).toBe('personal');
    expect(header).toContain('active_scope=personal');
    expect(header).toContain('Max-Age=31536000');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=lax');
    expect(header).toContain('Path=/');
  });

  it('clears the personal scope cookie without a Max-Age', () => {
    const res = clearPersonalScopeCookie(new NextResponse());
    const header = res.headers.get('set-cookie');

    expect(res.cookies.get('active_scope')?.value).toBe('');
    expect(header).toContain('active_scope=;');
    expect(header).toContain(NEXT_COOKIE_EPOCH);
    expect(header).not.toContain('Max-Age');
  });

  it('reads the personal choice from an active_scope cookie', () => {
    expect(isPersonalScopeSelected({ get: () => ({ value: 'personal' }) })).toBe(true);
    expect(isPersonalScopeSelected({ get: () => ({ value: 'org' }) })).toBe(false);
    expect(isPersonalScopeSelected({ get: () => undefined })).toBe(false);
  });
});
