import type { Page } from '@playwright/test';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const getNested = (obj: Record<string, unknown>, keyPath: string): unknown =>
  keyPath.split('.').reduce<unknown>((prev, curr) => {
    if (!isRecord(prev) || !(curr in prev)) return undefined;
    return prev[curr];
  }, obj);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const t = (path: string) => {
  const enVal = getNested(en, path);
  const plVal = getNested(pl, path);

  if (typeof enVal !== 'string' || typeof plVal !== 'string') {
    throw new Error(`Translation key "${path}" missing in en or pl json`);
  }

  return new RegExp(`${escapeRegExp(enVal)}|${escapeRegExp(plVal)}`, 'i');
};

/**
 * The whole accessible name of a two-language template that takes `{name}`.
 * The two-language source is one alternation, so the match is anchored: `^A|B$`
 * would accept a longer name that only starts with this one.
 */
export function tWithName(path: string, name: string | RegExp): RegExp {
  const replacement = typeof name === 'string' ? escapeRegExp(name) : `(?:${name.source})`;
  const label = t(path).source.replaceAll('\\{name\\}', replacement);
  return new RegExp(`^(?:${label})$`, 'i');
}

/**
 * A sidebar nav link by its DashboardLayout label.
 *
 * `getByRole('link', { name })` is ambiguous on dashboard pages: quick-action
 * cards link to the same route, so the same name resolves to two elements.
 * The sidebar anchors carry `data-sidebar="menu-button"`, which scopes it.
 */
export function sidebarLink(page: Page, key: string) {
  return page.locator('a[data-sidebar="menu-button"]', { hasText: t(key) });
}

/**
 * The post-login dashboard, whichever area the caller's permissions resolve.
 *
 * `/login` → `/dashboard` picks `/app`, `/edu` or `/manage` from the active
 * org's permission map (ADR-0015 §7.1), so the same seeded account lands in
 * different areas depending on its role keys — a spec that waits for one area
 * hangs on the landing chain instead of failing on the page it is about. A spec
 * that needs an area navigates to it explicitly once this resolves.
 *
 * 15 s: the landing chain (document → /dashboard → orgs/permissions → area)
 * outlives Playwright's 6 s navigation default.
 */
export async function waitForDashboardArea(page: Page): Promise<void> {
  await page.waitForURL(/\/(app|edu|manage)(\/|$)/, { timeout: 15_000 });
}

/**
 * No seed account — shared or isolated tenant — is entitled to `ai.chat`
 * (personal `lite` / org `launch`, neither grants it), so the reset cases below
 * would take an entitlement early-return and assert nothing. Fulfilling the
 * entitlement query makes it deterministic and lets the real page render.
 * Registered before the first navigation so the value is fixed for the dashboard
 * shell and the AI page alike; the locked branch is covered by the #375
 * plan-gate suite.
 */
export async function mockAiChatEntitled(page: Page) {
  await page.route('**/api/v1/me/entitlements', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        statusCode: 200,
        data: {
          orgId: 'mock-org',
          entitlements: ['ai.chat'],
          limits: {},
          plan: { primary: 'mock', sources: [] },
        },
      }),
    }),
  );
}

/**
 * Answers the chat endpoint with the given UI-message stream frames, so a spec decides what the
 * assistant "said" (text, a tool call and its output) without a model. Returns the request
 * bodies the page sent, in order.
 */
export async function stubAiChat(page: Page, frames: readonly object[]): Promise<unknown[]> {
  const bodies: unknown[] = [];
  const stream = [
    ...frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`),
    'data: [DONE]\n\n',
  ];
  await page.route('**/api/v1/ai/chat', async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-vercel-ai-ui-message-stream': 'v1',
        'cache-control': 'no-cache',
      },
      body: stream.join(''),
    });
  });
  return bodies;
}
