import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { isCi } from '#test/helpers/qa-pointer';

/**
 * The app `bun run test:e2e` talks to (#1601).
 *
 * `APP_PORT` is leased per checkout, so hardcoding `:3000` makes a run exercise
 * whatever build another worktree happens to serve there. The URL therefore
 * comes from this checkout's own contract, in this order:
 *
 * 1. `E2E_APP_URL` — the escape hatch, and the only source trusted to name an
 *    app this checkout does not own (a preview deployment, a sibling checkout,
 *    the app a shared-QA pointer names). That app must answer, like every other
 *    target: Playwright starts no server.
 * 2. `APP_URL` — `env:run` exports it to the command it starts.
 * 3. `.dev/env.json`'s `app.url` — the server this checkout recorded, accepted
 *    only while that record still names a live process of this checkout. The CI
 *    job's `env:build` records `http://localhost:3000` here too.
 * 4. `http://localhost:3000` **only** in CI, which serves there and sets `CI`.
 *
 * Outside CI there is no default: `assertE2eAppTarget` refuses instead, the same
 * way the QA runner refuses a run that was not told which app to hit (#1286).
 * `resolveE2eApp` never throws, because Playwright's config is also loaded by
 * tooling that only reads it (knip's Playwright plugin).
 */
export type E2eAppSource = 'E2E_APP_URL' | 'APP_URL' | '.dev/env.json' | 'ci-default';

export interface ResolvedE2eApp {
  url: string;
  source: E2eAppSource;
}

/** The checkout a local app port is leased to. */
export interface PortOwner {
  projectRoot: string;
  branch: string | null;
  appPort: number;
}

export interface E2eAppOptions {
  /** The checkout under test; defaults to the working directory. */
  root?: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam: the cross-checkout registry, instead of the machine's own. */
  registryDir?: string;
  /** Test seam: whether anything answers at a URL. */
  answers?: (url: string) => Promise<boolean>;
  /**
   * Test seam: the working directory of a live pid, or null when the pid is not
   * alive (or its directory cannot be read).
   */
  cwdOf?: (pid: number) => string | null;
}

export interface E2eAppTarget extends ResolvedE2eApp {
  /** How the app was proven to be the right one, or why it is believed. */
  verified: 'ci' | 'explicit' | 'remote' | 'this-checkout-lease';
  /** The checkout that owns the port, when it is not this one. */
  owner?: PortOwner;
}

/** CI's runner serves on 3000 and is the only place that address is safe. */
const CI_APP_URL = 'http://localhost:3000';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const REMEDY = [
  "To test an app this checkout does not serve (a preview deployment, a sibling checkout, the shared QA pointer's appUrl), set E2E_APP_URL=<url>. That app must already answer.",
  "To serve and test this checkout's own app:",
  '  bun run env:ensure --profile e2e',
  '  bun run env:run -- bun run test:e2e',
  'Unset E2E_APP_URL first when it is set: it wins over everything above.',
].join('\n');

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The parsed URL when it is http(s), otherwise null. */
function httpUrl(value: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
}

/** The explicit TCP port of an http(s) URL, or null when it names none. */
function urlPort(value: string): number | null {
  const url = httpUrl(value);
  if (!url || url.port === '') return null;
  const port = Number(url.port);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function canon(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** What `.dev/env.json` says about this checkout's app. */
interface RecordedApp {
  url: string;
  worktree: string | null;
  /** Whether the record claims a server was alive when it was written. */
  serving: boolean;
  pid: number | null;
}

/**
 * The app URL and the checkout that recorded it, from `.dev/env.json`, or null.
 * A malformed or partial file is "nothing recorded": the file is derived state,
 * and a torn one must not become a baseURL or an ownership claim.
 */
function readRecordedApp(root: string): RecordedApp | null {
  const path = join(root, '.dev', 'env.json');
  try {
    if (lstatSync(path).isSymbolicLink()) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(parsed) || !isRecord(parsed.app)) return null;
    const url = parsed.app.url;
    if (typeof url !== 'string' || !httpUrl(url)) return null;
    const worktree =
      isRecord(parsed.checkout) &&
      typeof parsed.checkout.worktree === 'string' &&
      parsed.checkout.worktree !== ''
        ? parsed.checkout.worktree
        : null;
    const pid =
      typeof parsed.app.pid === 'number' && Number.isInteger(parsed.app.pid) && parsed.app.pid > 0
        ? parsed.app.pid
        : null;
    return { url, worktree, serving: parsed.app.serving === true, pid };
  } catch {
    return null;
  }
}

/**
 * `${STUDIQ_DEV_REGISTRY:-${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/studiq-dev-<uid>}`,
 * the same location the `env` tool writes its leases to.
 */
function registryDir(env: NodeJS.ProcessEnv): string {
  const explicit = (env.STUDIQ_DEV_REGISTRY ?? '').trim();
  if (explicit !== '') return explicit;
  const runtime = env.XDG_RUNTIME_DIR || env.TMPDIR || '/tmp';
  return join(runtime, `studiq-dev-${process.getuid?.() ?? 0}`);
}

/**
 * Every `env-*.json` lease in the registry that names a port. A symlinked or
 * foreign directory is not read, and a torn entry is not an owner.
 */
function readLeases(dir: string): PortOwner[] {
  let names: string[];
  try {
    if (lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory()) return [];
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const owners: PortOwner[] = [];
  for (const name of names) {
    if (!name.startsWith('env-') || !name.endsWith('.json')) continue;
    const file = join(dir, name);
    try {
      if (lstatSync(file).isSymbolicLink()) continue;
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!isRecord(parsed)) continue;
      const projectRoot = typeof parsed.projectRoot === 'string' ? parsed.projectRoot : '';
      const appPort =
        typeof parsed.appPort === 'number' && Number.isInteger(parsed.appPort) ? parsed.appPort : 0;
      if (projectRoot === '' || appPort <= 0) continue;
      const branch =
        typeof parsed.branch === 'string' && parsed.branch !== '' ? parsed.branch : null;
      owners.push({ projectRoot, branch, appPort });
    } catch {
      /* a torn entry is not an owner */
    }
  }
  return owners;
}

type LeaseClaim =
  | { kind: 'ours' }
  | { kind: 'foreign'; owner: PortOwner }
  /** Nothing proves the port is this checkout's; `recordedStale` when the manifest claims it. */
  | { kind: 'none'; recordedStale: boolean };

/**
 * The working directory of `pid`, or null when it is not alive or not readable.
 *
 * `/proc` is the only ownership evidence a pid carries. A platform without it
 * answers null, so the manifest is never accepted on a guess.
 */
function liveProcessCwd(pid: number): string | null {
  try {
    // Signal 0 only tests for existence; EPERM still means the process exists.
    process.kill(pid, 0);
  } catch (error) {
    if (errnoCode(error) !== 'EPERM') return null;
  }
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}

/** A system error's `code`, or null when the value carries none. */
function errnoCode(error: unknown): string | null {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : null;
}

/**
 * Whether the record describes a server of this checkout that is alive now.
 *
 * `.dev/env.json` is a record, not a lease: `app.url` outlives the server that
 * wrote it, and a run that inherited a foreign `APP_URL` can leave it naming a
 * port this checkout does not serve. A live pid whose working directory is under
 * this worktree is the evidence. A dead pid, a pid of another process, a
 * non-serving record and a directory outside the worktree are not.
 */
function recordsLiveServer(
  recorded: RecordedApp,
  mine: string,
  cwdOf: (pid: number) => string | null,
): boolean {
  if (!recorded.serving || recorded.pid === null) return false;
  const cwd = cwdOf(recorded.pid);
  if (cwd === null) return false;
  const dir = canon(cwd);
  return dir === mine || dir.startsWith(`${mine}${sep}`);
}

/**
 * Who owns a local port: this checkout, another one, or nobody the machine
 * knows. The registry is the authority (`env:ensure` publishes a lease after it
 * claims a port); this checkout's own manifest stands in only when the registry
 * has no entry **and** that manifest still describes a live server of this
 * checkout, so a stale record cannot pass a stranger off as ours.
 */
function leaseClaim(
  port: number,
  root: string,
  dir: string,
  cwdOf: (pid: number) => string | null,
): LeaseClaim {
  const mine = canon(root);
  const leases = readLeases(dir).filter((lease) => lease.appPort === port);
  const foreign = leases.find((lease) => canon(lease.projectRoot) !== mine);
  if (foreign) return { kind: 'foreign', owner: foreign };
  if (leases.length > 0) return { kind: 'ours' };
  const recorded = readRecordedApp(root);
  if (recorded === null) return { kind: 'none', recordedStale: false };
  const namesPort = urlPort(recorded.url) === port;
  const sameCheckout = recorded.worktree !== null && canon(recorded.worktree) === mine;
  if (namesPort && sameCheckout && recordsLiveServer(recorded, mine, cwdOf)) {
    return { kind: 'ours' };
  }
  return { kind: 'none', recordedStale: namesPort };
}

function describeOwner(owner: PortOwner): string {
  return owner.branch === null
    ? `${owner.projectRoot} (no branch recorded)`
    : `${owner.projectRoot} (branch ${owner.branch})`;
}

/** A port in a sentence; a portless URL implies one, and "null" says nothing. */
function portLabel(port: number | null): string {
  return port === null ? 'the default port' : `port ${port}`;
}

/**
 * A local URL that nothing answers: the run stops before the seed, because
 * Playwright starts no server. `cause` names the lease or record that disagrees.
 */
function nothingAnswers(url: string, port: number | null, cause: string | null): Error {
  return new Error(
    [
      `e2e: refusing to test ${url}: nothing answers on ${portLabel(port)}, and Playwright starts no app server.`,
      ...(cause === null ? [] : [cause]),
      REMEDY,
    ].join('\n'),
  );
}

/** The app URL this checkout should test, or null when nothing names one. */
export function resolveE2eApp(options: E2eAppOptions = {}): ResolvedE2eApp | null {
  const root = options.root ?? process.cwd();
  const env = options.env ?? process.env;
  const explicit = env.E2E_APP_URL ?? '';
  if (explicit !== '') return { url: explicit, source: 'E2E_APP_URL' };
  const appUrl = env.APP_URL ?? '';
  if (appUrl !== '') return { url: appUrl, source: 'APP_URL' };
  const recorded = readRecordedApp(root);
  if (recorded !== null) return { url: recorded.url, source: '.dev/env.json' };
  return isCi(env) ? { url: CI_APP_URL, source: 'ci-default' } : null;
}

function resolveOrThrow(options: E2eAppOptions): ResolvedE2eApp {
  const resolved = resolveE2eApp(options);
  if (resolved) return resolved;
  const root = options.root ?? process.cwd();
  throw new Error(
    [
      `e2e: cannot tell which app to test: E2E_APP_URL and APP_URL are unset and ${join(root, '.dev', 'env.json')} records no app URL.`,
      `A run without one would test whatever answers on ${CI_APP_URL}, which may be another checkout's build.`,
      REMEDY,
    ].join('\n'),
  );
}

/** Whether anything answers over HTTP at `url` (any status counts). */
async function answersOverHttp(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(3_000),
    });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/**
 * The app a run will test, or an actionable refusal (#1601).
 *
 * Playwright starts no app server, so an answering URL on this machine must be
 * provable: its port is leased to this checkout. A silent port, a port leased to
 * another checkout and an answering port no checkout claims all stop the run
 * instead of testing a stranger. Inside CI the runner starts its own server on
 * 3000, so the lease check does not apply.
 *
 * A host that is not this machine is not leased at all: the app has to answer,
 * and the run stops before the seed when it does not.
 *
 * `E2E_APP_URL` is the documented escape hatch: it may name an app this checkout
 * does not serve, but that app must answer too, a local one included. When it
 * names a port another checkout leases, the returned `owner` names that checkout
 * so the run can log it.
 */
export async function assertE2eAppTarget(options: E2eAppOptions = {}): Promise<E2eAppTarget> {
  const env = options.env ?? process.env;
  const root = options.root ?? process.cwd();
  const resolved = resolveOrThrow(options);

  const parsed = httpUrl(resolved.url);
  if (!parsed) {
    throw new Error(
      `e2e: '${resolved.url}' (from ${resolved.source}) is not an http(s) URL; set APP_URL or E2E_APP_URL to one that is.`,
    );
  }
  // CI's runner owns its server and never reuses one, so the local lease is not
  // the proof there.
  if (isCi(env)) return { ...resolved, verified: 'ci' };

  const explicit = resolved.source === 'E2E_APP_URL';
  const listening = await (options.answers ?? answersOverHttp)(resolved.url);

  if (!isLocalAppUrl(resolved.url)) {
    if (listening) return { ...resolved, verified: 'remote' };
    throw new Error(
      [
        `e2e: refusing to test ${resolved.url}: nothing answers there, and Playwright starts no app server, so the run cannot proceed.`,
        'Start that app, or set E2E_APP_URL to one that answers.',
      ].join('\n'),
    );
  }

  const port = urlPort(resolved.url);
  const claim =
    port === null
      ? ({ kind: 'none', recordedStale: false } as const)
      : leaseClaim(
          port,
          root,
          options.registryDir ?? registryDir(env),
          options.cwdOf ?? liveProcessCwd,
        );

  if (claim.kind === 'foreign') {
    const owner = describeOwner(claim.owner);
    const leased = `is leased to ${owner}, not to this checkout (${canon(root)})`;
    if (listening) {
      if (explicit) return { ...resolved, verified: 'explicit', owner: claim.owner };
      throw new Error(
        [
          `e2e: refusing to test ${resolved.url}: port ${claim.owner.appPort} ${leased}.`,
          "Something answers there, so the run would exercise that checkout's build.",
          REMEDY,
        ].join('\n'),
      );
    }
    throw nothingAnswers(resolved.url, port, `Port ${claim.owner.appPort} ${leased}.`);
  }

  if (claim.kind === 'ours') {
    if (listening) return { ...resolved, verified: 'this-checkout-lease' };
    throw nothingAnswers(
      resolved.url,
      port,
      `Port ${port} is this checkout's lease, but nothing answers there.`,
    );
  }

  // The record is not a lease: naming the URL is not evidence that this
  // checkout serves it, so the refusal says which one failed.
  const staleRecord = claim.recordedStale
    ? `${join(root, '.dev', 'env.json')} records that URL, but no live process of this checkout serves it.`
    : null;

  if (listening) {
    if (explicit) return { ...resolved, verified: 'explicit' };
    throw new Error(
      [
        `e2e: refusing to test ${resolved.url}: something answers on ${portLabel(port)}, but no checkout in the registry claims it, so the build there is not provably this checkout's (${canon(root)}).`,
        ...(staleRecord === null ? [] : [staleRecord]),
        REMEDY,
      ].join('\n'),
    );
  }

  throw nothingAnswers(resolved.url, port, staleRecord);
}

/**
 * The app URL a Playwright project resolved, or a refusal.
 *
 * `baseURL` comes from `resolveE2eApp`, and `globalSetup` refuses a run that
 * resolves nothing, so a missing one is a configuration fault. A hardcoded
 * `:3000` here would silently test whatever another checkout serves there.
 */
export function requireE2eAppUrl(baseURL: string | undefined): string {
  if (baseURL === undefined || baseURL === '') {
    throw new Error(
      [
        'e2e: this project has no baseURL, so no app URL reached the spec.',
        'Run the suite through `bun run env:run -- bun run test:e2e`, or set E2E_APP_URL.',
      ].join('\n'),
    );
  }
  return baseURL;
}

/** Whether an app URL names an address on this machine, where a port lease applies. */
function isLocalAppUrl(value: string): boolean {
  const parsed = httpUrl(value);
  return parsed !== null && LOCAL_HOSTS.has(parsed.hostname);
}
