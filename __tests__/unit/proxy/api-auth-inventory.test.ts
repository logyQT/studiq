/**
 * Guard for the public API inventory (#704).
 *
 * `apps/web/src/proxy.ts` returns for every `/api/*` request before `routeRules`
 * is consulted, so a handler is protected only by its own `withAuth()`. That
 * made the old `/api/*` rules in `routes.config.ts` unreachable prose, and the
 * list of "unprotected by design" prefixes had drifted from the handlers.
 *
 * These tests replace that prose with something the pre-push hook enforces:
 * a route file outside `PUBLIC_API` must wrap **every** exported HTTP handler in
 * `withAuth()` or `withSession()` (a file-wide search passes as soon as one
 * handler is gated), every declaration must still describe a real route, and no
 * route rule may claim an API path (which would be dead code again).
 */

import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_API, routeRules } from '@studiq/server/config/routes.config';
import { describe, expect, it } from 'vitest';

const API_ROOT = path.join(process.cwd(), 'apps/web/src/app/(backend)/api');

type ApiRoute = { file: string; urlPath: string; source: string };

function apiRoutes(): ApiRoute[] {
  const routes: ApiRoute[] = [];

  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(target);
        continue;
      }
      if (entry.name !== 'route.ts') continue;

      const relative = path.relative(API_ROOT, directory).split(path.sep).join('/');
      routes.push({
        file: path.relative(process.cwd(), target).split(path.sep).join('/'),
        urlPath: relative ? `/api/${relative}` : '/api',
        source: fs.readFileSync(target, 'utf8'),
      });
    }
  };

  walk(API_ROOT);
  return routes.toSorted((a, b) => a.urlPath.localeCompare(b.urlPath));
}

function isDeclaredPublic(urlPath: string): boolean {
  if (new Set<string>(PUBLIC_API.exact).has(urlPath)) return true;
  return PUBLIC_API.prefixes.some(
    (prefix) => urlPath === prefix || urlPath.startsWith(`${prefix}/`),
  );
}

const HTTP_METHOD_NAMES = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const HANDLER_DECLARATION = /export\s+(?:async\s+)?(?:function|const)\s+([A-Za-z_$][\w$]*)/g;

/** An exported HTTP handler, with the source between it and the next declaration. */
type Handler = { name: string; body: string };

function exportedHandlers(source: string): Handler[] {
  const declarations = [...source.matchAll(HANDLER_DECLARATION)].filter((match) =>
    HTTP_METHOD_NAMES.has(match[1] ?? ''),
  );

  return declarations.map((match, index) => ({
    name: String(match[1]),
    body: source.slice(match.index, declarations[index + 1]?.index ?? source.length),
  }));
}

/** The exported handlers of `source` that show no gate of their own. */
function ungatedHandlers(source: string): string[] {
  return exportedHandlers(source)
    .filter((handler) => !isGated(handler.body))
    .map((handler) => handler.name);
}

/**
 * Route helpers that call `withAuth()` themselves, mapped to the module that
 * implements them. A handler built from one is gated even though the route file
 * never names `withAuth`; the last test proves each entry really gates.
 */
const GATED_FACTORIES: Record<string, string> = {
  authedRoute: 'packages/server/src/lib/route-handler.ts',
  authedRouteWithParams: 'packages/server/src/lib/route-handler.ts',
  batchActionRoute: 'packages/server/src/lib/batch-action-route.ts',
  itemFlagRoute: 'packages/server/src/lib/item-flag-route.ts',
};

/**
 * Session-only routes (ADR-0016 §4.2): a proven user with no persona claim.
 * `withSession` is a gate, so these routes are never `PUBLIC_API`, but a
 * substring alone would let a new one appear without a decision. The list is
 * exact in both directions: a route that uses `withSession` must be declared
 * here, and a declaration must still name a route that uses it.
 */
const SESSION_ONLY_API: readonly string[] = [
  '/api/v1/organization/invites/accept',
  '/api/v1/setup/account-type',
  '/api/v1/setup/events',
  '/api/v1/setup/finalize',
  '/api/v1/setup/session/refresh',
  '/api/v1/setup/state',
];

/**
 * Public branches of an otherwise gated handler, declared per method. Accepting
 * an invitation previews by one-time token before the caller is a member, so
 * the file serves that one branch without a session. A handler that reads a
 * credential before its gate and is not declared here is reported.
 */
const PUBLIC_BRANCHES: readonly { urlPath: string; method: string; param: string }[] = [
  { urlPath: '/api/v1/organization/invites', method: 'GET', param: 'token' },
];

/** Query parameters that carry a one-time credential (the same list `http.url` redacts). */
const CREDENTIAL_PARAMS = ['token', 'token_hash', 'invite_token', 'code'] as const;

function gateIndex(body: string): number {
  const indexes = [
    body.indexOf('withAuth('),
    body.indexOf('withSession('),
    ...Object.keys(GATED_FACTORIES).flatMap((factory) => {
      const match = new RegExp(`\\b${factory}\\s*[<(]`).exec(body);
      return match ? [match.index] : [];
    }),
  ].filter((index) => index !== -1);

  return indexes.length > 0 ? Math.min(...indexes) : -1;
}

function isGated(body: string): boolean {
  return gateIndex(body) !== -1;
}

/**
 * The index at which `body` reads the one-time credential `param`, or -1.
 *
 * Both quote styles are matched: a double-quoted `searchParams.get("token")`
 * is the same open branch as a single-quoted one. A read that never calls
 * `.get()` (for example `Object.fromEntries(searchParams)`) stays invisible,
 * so a session route that consumes a query credential is better declared than
 * left to this detector.
 */
function credentialReadIndex(body: string, param: string): number {
  return body.search(new RegExp(`searchParams\\.get\\(\\s*(['"\`])${param}\\1\\s*\\)`));
}

/**
 * Whether a handler returns on a one-time credential before its gate runs: the
 * branch is open, and only a declaration can say so.
 */
function isCredentialBranch(body: string): boolean {
  const gate = gateIndex(body);
  return CREDENTIAL_PARAMS.some((param) => {
    const read = credentialReadIndex(body, param);
    return read !== -1 && (gate === -1 || read < gate);
  });
}

/** Every undeclared credential branch, as `file (url) HANDLER`. */
function undeclaredPublicBranches(candidates: ApiRoute[]): string[] {
  return candidates
    .filter((route) => !isDeclaredPublic(route.urlPath))
    .flatMap((route) =>
      exportedHandlers(route.source)
        .filter((handler) => isCredentialBranch(handler.body))
        .filter(
          (handler) =>
            !PUBLIC_BRANCHES.some(
              (branch) => branch.urlPath === route.urlPath && branch.method === handler.name,
            ),
        )
        .map((handler) => `${route.file} (${route.urlPath}) ${handler.name}`),
    );
}

/**
 * Whether `factory`'s module reaches `withAuth()`: directly, or through a chain of
 * declared gated factories. A delegation cycle never reaches it, so two factories
 * that only call each other answer false.
 */
function reachesWithAuth(
  sources: Record<string, string>,
  factory: string,
  seen = new Set<string>(),
): boolean {
  if (seen.has(factory)) return false;
  seen.add(factory);
  const source = sources[factory] ?? '';
  if (source.includes('withAuth(')) return true;
  return Object.keys(sources).some(
    (other) =>
      other !== factory &&
      new RegExp(`\\b${other}\\s*[<(]`).test(source) &&
      reachesWithAuth(sources, other, seen),
  );
}

/** Every unprotected handler on a route outside `PUBLIC_API`, as `file (url) HANDLER`. */
function unlistedHandlers(candidates: ApiRoute[]): string[] {
  return candidates
    .filter((route) => !isDeclaredPublic(route.urlPath))
    .flatMap((route) =>
      ungatedHandlers(route.source).map((handler) => `${route.file} (${route.urlPath}) ${handler}`),
    );
}

const routes = apiRoutes();

describe('API auth inventory', () => {
  it('finds both gated and declared-open handlers', () => {
    const urlPaths = routes.map((route) => route.urlPath);
    expect(urlPaths).toEqual(
      expect.arrayContaining(['/api/v1/flashcards', '/api/v1/health', '/api/v1/stripe/webhook']),
    );
  });

  it('every handler calls withAuth(), withSession(), or its group is declared in PUBLIC_API', () => {
    expect(
      unlistedHandlers(routes),
      'Every exported HTTP handler must be wrapped in withAuth() or withSession() — or its group declared in PUBLIC_API (packages/server/src/config/routes.config.ts).',
    ).toEqual([]);
  });

  it('classifies every withSession route as session-only, and only those', () => {
    const found = routes
      .filter((route) => route.source.includes('withSession('))
      .map((route) => route.urlPath)
      .toSorted();

    expect(
      found,
      'Add the route to SESSION_ONLY_API with its reason: a session-only handler is gated, never public.',
    ).toEqual([...SESSION_ONLY_API].toSorted());
  });

  it('keeps every session-only route out of PUBLIC_API', () => {
    expect(SESSION_ONLY_API.filter(isDeclaredPublic)).toEqual([]);
  });

  it('every declared public branch names a real route, method and credential read', () => {
    const problems = PUBLIC_BRANCHES.flatMap((branch) => {
      const route = routes.find((candidate) => candidate.urlPath === branch.urlPath);
      if (!route) return [`${branch.urlPath} is declared but no route file serves it`];
      const handler = exportedHandlers(route.source).find(
        (candidate) => candidate.name === branch.method,
      );
      if (!handler) {
        return [
          `${branch.urlPath} ${branch.method} is declared but the file exports no ${branch.method}`,
        ];
      }
      if (credentialReadIndex(handler.body, branch.param) === -1) {
        return [
          `${branch.urlPath} ${branch.method} is declared public on ?${branch.param}= but never reads it`,
        ];
      }
      return [];
    });

    expect(problems).toEqual([]);
  });

  it('reports a credential branch that returns before its gate and is not declared', () => {
    expect(
      undeclaredPublicBranches(routes),
      'Add the branch to PUBLIC_BRANCHES: a one-time credential read before the gate serves an unauthenticated caller.',
    ).toEqual([]);
  });

  it('every PUBLIC_API entry still matches a real route', () => {
    const staleExact = PUBLIC_API.exact.filter(
      (exact) => !routes.some((route) => route.urlPath === exact),
    );
    const stalePrefixes = PUBLIC_API.prefixes.filter(
      (prefix) =>
        !routes.some((route) => route.urlPath === prefix || route.urlPath.startsWith(`${prefix}/`)),
    );

    expect({ staleExact, stalePrefixes }).toEqual({ staleExact: [], stalePrefixes: [] });
  });

  it('no route rule claims an API path — the proxy never applies rules to /api/*', () => {
    const deadRules = routeRules
      .filter((rule) => routes.some((route) => rule.matcher.test(route.urlPath)))
      .map((rule) => rule.matcher.source);

    expect(
      deadRules,
      'Remove the rule: apps/web/src/proxy.ts returns before routeRules for /api/*, so it can never run.',
    ).toEqual([]);
  });

  it('every gated factory really calls withAuth() in its own module', () => {
    const sources = Object.fromEntries(
      Object.entries(GATED_FACTORIES).map(([factory, file]) => [
        factory,
        fs.readFileSync(path.join(process.cwd(), file), 'utf8'),
      ]),
    );
    for (const [factory, file] of Object.entries(GATED_FACTORIES)) {
      const source = sources[factory]!;
      expect(source, `${file} is listed as a gated factory`).toMatch(
        new RegExp(`function ${factory}\\s*[<(]`),
      );
      // A factory may delegate to another gated factory (2b-6: itemFlagRoute is
      // the authedRouteWithParams shape), but the chain must reach withAuth — a
      // delegation cycle between factories gates nothing.
      expect(
        reachesWithAuth(sources, factory),
        `${file} must reach withAuth() through its delegation chain`,
      ).toBe(true);
    }
  });
});

const GATED_PAIR = `
import { withAuth } from '@studiq/server/lib/with-auth';

export async function GET(req: NextRequest) {
  return withAuth(req, async (ctx) => toNextResponse(await flashcards.list(ctx)));
}

export async function POST(req: NextRequest) {
  return withAuth(req, async (ctx) => toNextResponse(await flashcards.create(ctx)));
}
`;

const HALF_GATED_PAIR = `
import { withAuth } from '@studiq/server/lib/with-auth';

export async function GET(req: NextRequest) {
  return withAuth(req, async (ctx) => toNextResponse(await flashcards.list(ctx)));
}

export async function DELETE(req: NextRequest) {
  return Response.json({ ok: true, deletedAll: req.url });
}
`;

const UNGATED_ROUTE = `
export async function GET() {
  return Response.json({ ok: true });
}
`;

const FACTORY_GATED_ROUTE = `
import { batchActionRoute } from '@studiq/server/lib/batch-action-route';

export const POST = batchActionRoute({ delete: (body, ctx) => topics.batchDelete(body, ctx) });
`;

const UNKNOWN_FACTORY_ROUTE = `
import { publicRoute } from '@studiq/server/lib/somewhere';

export const GET = publicRoute({ list: () => [] });
`;

const SESSION_ONLY_ROUTE = `
import { withSession } from '@studiq/server/lib/with-auth';

export async function POST(req: NextRequest) {
  return withSession(req, async (ctx) => toNextResponse(await setup.setType(ctx)));
}
`;

const CREDENTIAL_BRANCH_ROUTE = `
import { authedRoute } from '@studiq/server/lib/route-handler';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const token = searchParams.get('token');

  if (token) return toNextResponse(await invites.preview(token));

  return authedRoute(() => [], (ctx) => invites.list(ctx))(req);
}
`;

const DOUBLE_QUOTED_CREDENTIAL_BRANCH_ROUTE = `
import { authedRoute } from '@studiq/server/lib/route-handler';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const token = searchParams.get("token");

  if (token) return toNextResponse(await invites.preview(token));

  return authedRoute(() => [], (ctx) => invites.list(ctx))(req);
}
`;

describe('ungatedHandlers()', () => {
  it('passes a file whose two handlers are both gated', () => {
    expect(ungatedHandlers(GATED_PAIR)).toEqual([]);
  });

  it('reports the handler a file-wide search would have let through', () => {
    expect(ungatedHandlers(HALF_GATED_PAIR)).toEqual(['DELETE']);
  });

  it('reports every handler of an ungated file', () => {
    expect(ungatedHandlers(UNGATED_ROUTE)).toEqual(['GET']);
  });

  it('treats a handler built from a declared gated factory as gated', () => {
    expect(ungatedHandlers(FACTORY_GATED_ROUTE)).toEqual([]);
  });

  it('treats a handler built from a factory that is not known to gate as ungated', () => {
    expect(ungatedHandlers(UNKNOWN_FACTORY_ROUTE)).toEqual(['GET']);
  });

  it('treats a withSession handler as gated, not public', () => {
    expect(ungatedHandlers(SESSION_ONLY_ROUTE)).toEqual([]);
  });

  it('reports a one-time credential branch that returns before the gate', () => {
    const findings = undeclaredPublicBranches([
      {
        file: 'apps/web/src/app/(backend)/api/v1/organization/invites/preview/route.ts',
        urlPath: '/api/v1/organization/invites/preview',
        source: CREDENTIAL_BRANCH_ROUTE,
      },
    ]);

    expect(findings).toEqual([
      'apps/web/src/app/(backend)/api/v1/organization/invites/preview/route.ts (/api/v1/organization/invites/preview) GET',
    ]);
  });

  it('reads a double-quoted credential the same as a single-quoted one', () => {
    const findings = undeclaredPublicBranches([
      {
        file: 'apps/web/src/app/(backend)/api/v1/organization/invites/preview/route.ts',
        urlPath: '/api/v1/organization/invites/preview',
        source: DOUBLE_QUOTED_CREDENTIAL_BRANCH_ROUTE,
      },
    ]);

    expect(findings).toEqual([
      'apps/web/src/app/(backend)/api/v1/organization/invites/preview/route.ts (/api/v1/organization/invites/preview) GET',
    ]);
  });

  it('leaves a declared-public route alone', () => {
    const findings = unlistedHandlers([
      {
        file: 'apps/web/src/app/(backend)/api/v1/health/route.ts',
        urlPath: '/api/v1/health',
        source: UNGATED_ROUTE,
      },
    ]);

    expect(findings).toEqual([]);
  });

  it('names the file, the URL and the ungated handler', () => {
    const findings = unlistedHandlers([
      {
        file: 'apps/web/src/app/(backend)/api/v1/flashcards/route.ts',
        urlPath: '/api/v1/flashcards',
        source: HALF_GATED_PAIR,
      },
    ]);

    expect(findings).toEqual([
      'apps/web/src/app/(backend)/api/v1/flashcards/route.ts (/api/v1/flashcards) DELETE',
    ]);
  });
});

describe('reachesWithAuth()', () => {
  it('passes a factory whose own module calls withAuth()', () => {
    const sources = {
      authedRoute:
        'export function authedRoute(r, c) { return withAuth(req, async (ctx) => c(ctx)); }',
    };
    expect(reachesWithAuth(sources, 'authedRoute')).toBe(true);
  });

  it('passes a factory that delegates to one whose module calls withAuth()', () => {
    const sources = {
      itemFlagRoute: 'export function itemFlagRoute(a) { return authedRouteWithParams(a, b, c); }',
      authedRouteWithParams:
        'export function authedRouteWithParams(r, c) { return withAuth(req, async (ctx) => c(ctx)); }',
    };
    expect(reachesWithAuth(sources, 'itemFlagRoute')).toBe(true);
  });

  it('fails a two-factory cycle where neither reaches withAuth()', () => {
    const sources = {
      factoryA: 'export function factoryA() { return factoryB(); }',
      factoryB: 'export function factoryB() { return factoryA(); }',
    };
    expect(reachesWithAuth(sources, 'factoryA')).toBe(false);
    expect(reachesWithAuth(sources, 'factoryB')).toBe(false);
  });

  it('fails a factory that delegates only into a cycle', () => {
    const sources = {
      entry: 'export function entry() { return factoryA(); }',
      factoryA: 'export function factoryA() { return factoryB(); }',
      factoryB: 'export function factoryB() { return factoryA(); }',
    };
    expect(reachesWithAuth(sources, 'entry')).toBe(false);
  });
});
