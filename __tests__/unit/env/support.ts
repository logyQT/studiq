import { spawn, type ChildProcess } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(new URL('../../../scripts/env/cli.ts', import.meta.url));
// Canonical like `scripts/env/lib/repo.ts`: a symlinked checkout would otherwise
// disagree with the CLI's own project_root in the fixtures.
export const REPO_ROOT = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse one command's stdout; the payload stays `unknown` until narrowed. */
export function parseJsonObject(stdout: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed)) throw new Error('expected a JSON object on stdout');
  return parsed;
}

export function objectField(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = record[key];
  if (!isRecord(value)) throw new Error(`expected '${key}' to be a JSON object`);
  return value;
}

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('expected a JSON array');
  return value.filter((item): item is string => typeof item === 'string');
}

/** An absent log means "no calls"; any other read error must surface. */
function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function readLog(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') return '';
    throw error;
  }
}

/**
 * Kill the child's whole process group. `run()` spawns detached, so the direct
 * `bun` child is a group leader and its `bunx`/CLI grandchildren are killed
 * too; SIGKILL to an already-gone group raises ESRCH, which is expected.
 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ESRCH') return;
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

async function terminate(child: ChildProcess): Promise<void> {
  await new Promise<void>((done) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      done();
    };
    // Register before re-checking: a child can exit between the check and the
    // listener registration, and then `close` would never be observed.
    child.once('close', finish);
    child.once('error', finish);
    if (child.exitCode !== null || child.signalCode !== null) {
      finish();
      return;
    }
    if (child.pid === undefined) {
      finish();
      return;
    }
    killTree(child);
  });
}

export interface FollowRun {
  /** Everything the process has printed so far. */
  output(): RunResult;
  /** Resolve once `predicate` holds over the output printed so far. */
  until(predicate: (output: RunResult) => boolean, seen: string): Promise<void>;
  /** Kill the process tree and resolve with everything it printed. */
  stop(): Promise<RunResult>;
}

export interface Harness {
  dir: string;
  registryDir: string;
  stateDir: string;
  env: NodeJS.ProcessEnv;
  run(args: string[], extraEnv?: NodeJS.ProcessEnv): Promise<RunResult>;
  /** Start a command that must not exit (a follow loop) and inspect it live. */
  follow(args: string[], extraEnv?: NodeJS.ProcessEnv): FollowRun;
  setStatusFixture(value: unknown): void;
  setRawStatus(text: string): void;
  setListFixture(value: unknown): void;
  setMigrationListFixture(value: unknown, exitCode?: number): void;
  /** What `migration list` answers after a successful `migration up`. */
  setMigrationListAfterFixture(value: unknown): void;
  /** The `migration up` answer, and the exit code that decides whether it worked. */
  setMigrationUpFixture(value: unknown, exitCode?: number): void;
  /** Write `supabase/migrations/<version>_fixture.sql` files under this harness. */
  writeMigrationFiles(versions: readonly string[]): void;
  /** Pre-seed `.dev/migrations.json` as an earlier run would have. */
  writeMigrationsRecord(record: {
    stackId: string;
    stackName?: string;
    checkedAt?: string;
    versions: readonly string[];
    remoteOnly?: readonly string[];
  }): void;
  /** Make the next `times` `stack status` calls exit 1 before the fixture answers. */
  failStatusProbe(times: number): void;
  writeRegistryEntry(entry: Record<string, unknown>): void;
  writeRawEntry(name: string, entry: unknown): void;
  bunxCalls(): string;
  /**
   * The `SUPABASE_STACK` every spawned command received, one entry per
   * `bunxCalls()` line: `<unset>` when the variable was absent, `<empty>` when
   * it was set to `''`.
   */
  bunxStackSelectors(): string[];
  engineCalls(): string;
  track(closer: () => Promise<void> | void): void;
  cleanup(): Promise<void>;
}

/** The Bun binary running this suite (absolute, so a child PATH cannot hide it). */
export const BUN = (() => {
  if (process.versions.bun) return process.execPath;
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue;
    try {
      accessSync(join(dir, 'bun'), constants.X_OK);
      return join(dir, 'bun');
    } catch {
      /* keep looking */
    }
  }
  return 'bun';
})();

/**
 * A fake `bunx` stands in for the Supabase CLI so every test is hermetic: it
 * records its arguments and the `SUPABASE_STACK` each call received (the CLI's
 * default for `--stack`), serves the status/list fixtures and echoes the child
 * APP_URL, but it can never touch a real stack.
 */
const FAKE_BUNX = [
  '#!/usr/bin/env bash',
  'set -u',
  'if [ "${1:-}" = "supabase" ]; then shift; fi',
  'printf \'%s\\n\' "$*" >> "${FAKE_BUNX_LOG:?}"',
  'printf \'%s\\n\' "${SUPABASE_STACK-<unset>}" >> "${FAKE_SUPA_STACK_LOG:?}"',
  'if [ "${1:-}" = "stack" ] && [ "${2:-}" = "status" ]; then',
  '  if [ -n "${FAKE_STACK_STATUS_FAILS_FILE:-}" ] && [ -f "$FAKE_STACK_STATUS_FAILS_FILE" ]; then',
  '    left=$(cat "$FAKE_STACK_STATUS_FAILS_FILE")',
  '    if [ "$left" -gt 0 ]; then printf \'%s\' "$((left - 1))" > "$FAKE_STACK_STATUS_FAILS_FILE"; exit 1; fi',
  '  fi',
  '  if [ -n "${FAKE_STACK_STATUS_FILE:-}" ] && [ -f "$FAKE_STACK_STATUS_FILE" ]; then',
  '    cat "$FAKE_STACK_STATUS_FILE"',
  '    exit "${FAKE_STACK_STATUS_EXIT:-0}"',
  '  fi',
  '  exit 1',
  'fi',
  'if [ "${1:-}" = "stack" ] && [ "${2:-}" = "list" ]; then',
  '  if [ -n "${FAKE_STACK_LIST_FILE:-}" ] && [ -f "$FAKE_STACK_LIST_FILE" ]; then',
  '    cat "$FAKE_STACK_LIST_FILE"',
  '  else',
  '    printf \'{"stacks":[]}\'',
  '  fi',
  '  exit 0',
  'fi',
  'if [ "${1:-}" = "migration" ] && [ "${2:-}" = "list" ]; then',
  '  if [ -n "${FAKE_MIGRATION_LIST_FILE:-}" ] && [ -f "$FAKE_MIGRATION_LIST_FILE" ]; then',
  '    cat "$FAKE_MIGRATION_LIST_FILE"',
  '    exit "${FAKE_MIGRATION_LIST_EXIT:-0}"',
  '  fi',
  '  printf \'{"migrations":[]}\'',
  '  exit "${FAKE_MIGRATION_LIST_EXIT:-0}"',
  'fi',
  'if [ "${1:-}" = "migration" ] && [ "${2:-}" = "up" ]; then',
  '  if [ -n "${FAKE_MIGRATION_UP_FILE:-}" ] && [ -f "$FAKE_MIGRATION_UP_FILE" ]; then',
  '    cat "$FAKE_MIGRATION_UP_FILE"',
  '  else',
  '    printf \'{"applied":[],"message":"Migrations applied"}\'',
  '  fi',
  '  code="${FAKE_MIGRATION_UP_EXIT:-0}"',
  '  if [ "$code" = "0" ] && [ -n "${FAKE_MIGRATION_LIST_AFTER_FILE:-}" ] && [ -f "$FAKE_MIGRATION_LIST_AFTER_FILE" ]; then',
  '    cp "$FAKE_MIGRATION_LIST_AFTER_FILE" "$FAKE_MIGRATION_LIST_FILE"',
  '  fi',
  '  exit "$code"',
  'fi',
  'if [ -n "${FAKE_SUPA_STDOUT:-}" ]; then printf \'%s\' "$FAKE_SUPA_STDOUT"; fi',
  'if [ -n "${FAKE_SUPA_APP_URL_FILE:-}" ]; then printf \'%s\\n\' "${APP_URL:-<unset>}" >> "$FAKE_SUPA_APP_URL_FILE"; fi',
  'exit "${FAKE_SUPA_EXIT:-0}"',
  '',
].join('\n');

export function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'studiq-env-test-'));
  const binDir = join(dir, 'bin');
  const registryDir = join(dir, 'registry');
  const stateDir = join(dir, 'state');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  const bunxPath = join(binDir, 'bunx');
  writeFileSync(bunxPath, FAKE_BUNX, { mode: 0o755 });
  chmodSync(bunxPath, 0o755);

  // Container-engine stubs: read-only commands must never probe these.
  for (const engine of ['docker', 'podman']) {
    const enginePath = join(binDir, engine);
    writeFileSync(
      enginePath,
      [
        '#!/usr/bin/env bash',
        `printf '%s\\n' "${engine} $*" >> "$FAKE_ENGINE_LOG"`,
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    chmodSync(enginePath, 0o755);
  }

  const bunxLog = join(dir, 'bunx.log');
  const stackSelectorLog = join(dir, 'supa-stack-selector.txt');
  const engineLog = join(dir, 'engine.log');
  const statusFile = join(dir, 'stack-status.json');
  const listFile = join(dir, 'stack-list.json');
  const statusFailsFile = join(dir, 'stack-status-fails.txt');
  const migrationListFile = join(dir, 'migration-list.json');
  const migrationListAfterFile = join(dir, 'migration-list-after.json');
  const migrationUpFile = join(dir, 'migration-up.json');
  const migrationsDir = join(dir, 'supabase', 'migrations');
  mkdirSync(migrationsDir, { recursive: true });
  const appUrlFile = join(dir, 'supa-app-url.txt');
  const closers: Array<() => Promise<void> | void> = [];
  const children = new Set<ChildProcess>();

  interface StartedCli {
    child: ChildProcess;
    output(): RunResult;
    closed: Promise<RunResult>;
  }

  function startCli(args: string[], extraEnv: NodeJS.ProcessEnv): StartedCli {
    const child = spawn(BUN, [CLI_PATH, ...args], {
      cwd: dir,
      env: { ...env, ...extraEnv },
      // Detached makes the child a process-group leader, so a timeout or
      // cleanup can SIGKILL the whole tree (CLI + bunx + supabase).
      detached: true,
    });
    children.add(child);

    let stdout = '';
    let stderr = '';
    let result: RunResult | null = null;
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
    const closed = new Promise<RunResult>((resolvePromise) => {
      child.on('error', (error) => {
        children.delete(child);
        resolvePromise({
          status: null,
          stdout,
          stderr: `${stderr}spawn error: ${error.message}\n`,
        });
      });
      child.on('close', (code) => {
        children.delete(child);
        resolvePromise({ status: code, stdout, stderr });
      });
    }).then((settled) => {
      result = settled;
      return settled;
    });

    return { child, output: () => result ?? { status: null, stdout, stderr }, closed };
  }

  const env: NodeJS.ProcessEnv = {
    PATH: `${binDir}:${process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'}`,
    HOME: dir,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    STUDIQ_DEV_REGISTRY: registryDir,
    STUDIQ_ENV_STATE_DIR: stateDir,
    // Hermetic: a real `qa/env.json` in the developer's checkout must not leak
    // into doctor warnings or a `share --write`.
    STUDIQ_QA_POINTER: join(dir, 'qa', 'env.json'),
    // Hermetic: doctor classifies `apps/web/.next/cache`, and `env:dev` leaves
    // Next telemetry batches in the developer's real one. Point every harness at
    // its own fixture so the reported layout never depends on the checkout.
    STUDIQ_WORKTREE_CACHE_DIR: join(dir, 'apps', 'web', '.next', 'cache'),
    // Hermetic by default: the ensure hook must never mint against a real stack
    // that happens to be running on the host. Tests that need Grafana override it.
    GRAFANA_URL: 'http://127.0.0.1:1',
    // Isolate the per-stack `.dev` state: every harness gets its own identity.
    SUPABASE_STACK: `env-unit-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    FAKE_BUNX_LOG: bunxLog,
    FAKE_SUPA_STACK_LOG: stackSelectorLog,
    FAKE_ENGINE_LOG: engineLog,
    FAKE_STACK_STATUS_FILE: statusFile,
    FAKE_STACK_LIST_FILE: listFile,
    FAKE_STACK_STATUS_FAILS_FILE: statusFailsFile,
    FAKE_MIGRATION_LIST_FILE: migrationListFile,
    FAKE_MIGRATION_LIST_AFTER_FILE: migrationListAfterFile,
    FAKE_MIGRATION_UP_FILE: migrationUpFile,
    // Hermetic: the local migration set is this harness's, never the checkout's.
    STUDIQ_MIGRATIONS_DIR: migrationsDir,
    // Hermetic: a failing probe is retried, and the unit tests must not sit through the pauses.
    STUDIQ_STACK_PROBE_BACKOFF_MS: '0',
    FAKE_SUPA_APP_URL_FILE: appUrlFile,
  };

  return {
    dir,
    registryDir,
    stateDir,
    env,
    run(args, extraEnv = {}) {
      const cli = startCli(args, extraEnv);
      // Own timer (instead of spawn's `timeout`) so the whole group dies, not
      // just `bun`, and so cleanup() cannot race a hung grandchild.
      const timer = setTimeout(() => killTree(cli.child), 20_000);
      return cli.closed.finally(() => clearTimeout(timer));
    },
    follow(args, extraEnv = {}) {
      const cli = startCli(args, extraEnv);
      return {
        output: cli.output,
        async until(predicate, seen) {
          // Under the 5 s test timeout on purpose: a wait that lasts longer is
          // reported as this failure, not as an anonymous vitest timeout.
          const deadline = Date.now() + 4_000;
          for (;;) {
            const output = cli.output();
            if (predicate(output)) return;
            if (output.status !== null) {
              throw new Error(
                `follow exited (status ${output.status}) before printing ${seen}; stderr so far:\n${output.stderr}`,
              );
            }
            if (Date.now() > deadline) {
              throw new Error(`follow never printed ${seen}; stderr so far:\n${output.stderr}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        },
        async stop() {
          await terminate(cli.child);
          return cli.closed;
        },
      };
    },
    setStatusFixture(value) {
      writeFileSync(statusFile, JSON.stringify(value));
    },
    setRawStatus(text) {
      writeFileSync(statusFile, text);
    },
    setListFixture(value) {
      writeFileSync(listFile, JSON.stringify(value));
    },
    setMigrationListFixture(value, exitCode = 0) {
      writeFileSync(migrationListFile, JSON.stringify(value));
      env.FAKE_MIGRATION_LIST_EXIT = String(exitCode);
    },
    setMigrationListAfterFixture(value) {
      writeFileSync(migrationListAfterFile, JSON.stringify(value));
    },
    setMigrationUpFixture(value, exitCode = 0) {
      writeFileSync(migrationUpFile, JSON.stringify(value));
      env.FAKE_MIGRATION_UP_EXIT = String(exitCode);
    },
    writeMigrationFiles(versions) {
      rmSync(migrationsDir, { recursive: true, force: true });
      mkdirSync(migrationsDir, { recursive: true });
      for (const version of versions) {
        writeFileSync(join(migrationsDir, `${version}_fixture.sql`), 'select 1;\n');
      }
    },
    writeMigrationsRecord(record) {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(
        join(stateDir, 'migrations.json'),
        JSON.stringify({
          stackName: 'default',
          checkedAt: '2026-11-27T10:00:00.000Z',
          remoteOnly: [],
          ...record,
        }),
      );
    },
    failStatusProbe(times) {
      writeFileSync(statusFailsFile, String(times));
    },
    writeRegistryEntry(entry) {
      mkdirSync(registryDir, { recursive: true });
      writeFileSync(join(registryDir, `${String(entry.projectId)}.json`), JSON.stringify(entry));
    },
    writeRawEntry(name, entry) {
      mkdirSync(registryDir, { recursive: true });
      writeFileSync(join(registryDir, name), JSON.stringify(entry));
    },
    bunxCalls() {
      return readLog(bunxLog);
    },
    bunxStackSelectors() {
      const text = readLog(stackSelectorLog);
      if (text === '') return [];
      return text
        .split('\n')
        .slice(0, -1)
        .map((line) => (line === '' ? '<empty>' : line));
    },
    engineCalls() {
      return readLog(engineLog);
    },
    track(closer) {
      closers.push(closer);
    },
    async cleanup() {
      // Every closer runs even if an earlier one throws, children are awaited
      // before their temp dir disappears, and the directory is removed last.
      let failure: Error | null = null;
      try {
        await Promise.all([...children].map((child) => terminate(child)));
        children.clear();
        for (const close of closers.toReversed()) {
          try {
            await close();
          } catch (error) {
            failure ??= error instanceof Error ? error : new Error(String(error));
          }
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      if (failure) throw failure;
    },
  };
}

export interface HttpServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

type Listenable = ReturnType<typeof createHttpServer> | ReturnType<typeof createTcpServer>;

/** Listen on all interfaces (or a specific host) so IPv4/IPv6 both work. */
function listen(server: Listenable, port: number, host?: string): Promise<number> {
  return new Promise((done, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      const address = server.address();
      done(typeof address === 'object' && address ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    if (host) server.listen(port, host);
    else server.listen(port);
  });
}

/** A real HTTP server (for the health probes); every request answers `status`. */
export async function startHttpServer(status = 200): Promise<HttpServer> {
  const server = createHttpServer((_request, response) => {
    response.statusCode = status;
    response.end('ok');
  });
  const port = await listen(server, 0);
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
      }),
  };
}

export interface GrafanaFixtureOptions {
  /** A pre-existing valid token, for the "already minted" path. */
  token?: string;
  /** Override the admin password the fixture accepts. */
  adminPassword?: string;
  /** Make token minting fail (a reachable stack that refuses the call). */
  failMint?: boolean;
  /** Make token revocation fail while minting keeps working. */
  failRevoke?: boolean;
}

export interface GrafanaFixture {
  url: string;
  port: number;
  validTokens: Set<string>;
  serviceAccounts: Array<{ id: number; name: string; role: string }>;
  mintCount: number;
  /** Token ids the fixture actually revoked, in order. */
  revokedTokenIds: number[];
  close(): Promise<void>;
}

/**
 * A minimal Grafana 11 service-account API. Only the endpoints `lib/grafana.ts`
 * uses are implemented; datasource reads accept a bearer token, admin calls
 * require basic auth, and everything else is a 404.
 */
export async function startGrafanaServer(
  options: GrafanaFixtureOptions = {},
): Promise<GrafanaFixture> {
  const admin = `Basic ${Buffer.from(`admin:${options.adminPassword ?? 'admin'}`).toString('base64')}`;
  const validTokens = new Set<string>(options.token ? [options.token] : []);
  const serviceAccounts: GrafanaFixture['serviceAccounts'] = [];
  /** Minted token id → key, so DELETE can invalidate the right credential. */
  const mintedTokenKeys = new Map<number, string>();
  const revokedTokenIds: number[] = [];
  let nextAccountId = 1;
  let nextTokenId = 1;
  const fixture: GrafanaFixture = {
    url: '',
    port: 0,
    validTokens,
    serviceAccounts,
    mintCount: 0,
    revokedTokenIds,
    close: async () => {
      await new Promise<void>((done) => {
        server.close(() => done());
      });
    },
  };

  const server = createHttpServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, body?: unknown): void => {
      response.statusCode = status;
      response.setHeader('content-type', 'application/json');
      response.end(body === undefined ? '' : JSON.stringify(body));
    };
    const bearer = request.headers.authorization?.replace(/^Bearer /, '');
    const isAdmin = request.headers.authorization === admin;

    if (url.pathname === '/api/health') return send(200, { database: 'ok', version: '11.2.0' });
    if (url.pathname === '/api/datasources' && request.method === 'GET') {
      return bearer && validTokens.has(bearer)
        ? send(200, [])
        : send(401, { message: 'Unauthorized' });
    }
    if (url.pathname === '/api/user' && request.method === 'GET') {
      return bearer && validTokens.has(bearer)
        ? send(200, { id: 1, login: 'studiq-mcp' })
        : send(401, { message: 'Unauthorized' });
    }
    if (url.pathname === '/api/serviceaccounts/search' && request.method === 'GET') {
      if (!isAdmin) return send(401, { message: 'Unauthorized' });
      return send(200, { serviceAccounts, totalCount: serviceAccounts.length });
    }
    if (url.pathname === '/api/serviceaccounts' && request.method === 'POST') {
      if (!isAdmin) return send(401, { message: 'Unauthorized' });
      const account = { id: nextAccountId++, name: 'studiq-mcp', role: 'Viewer' };
      serviceAccounts.push(account);
      return send(201, account);
    }
    if (/^\/api\/serviceaccounts\/\d+\/tokens$/.test(url.pathname) && request.method === 'POST') {
      if (!isAdmin) return send(401, { message: 'Unauthorized' });
      if (options.failMint) return send(500, { message: 'mint failed' });
      const id = nextTokenId++;
      const key = `glsa_test_${id}`;
      validTokens.add(key);
      mintedTokenKeys.set(id, key);
      fixture.mintCount += 1;
      return send(201, { id, name: `mcp-test-${id}`, key });
    }
    const revoke = /^\/api\/serviceaccounts\/(\d+)\/tokens\/(\d+)$/.exec(url.pathname);
    if (revoke && request.method === 'DELETE') {
      if (!isAdmin) return send(401, { message: 'Unauthorized' });
      if (options.failRevoke) return send(500, { message: 'revoke failed' });
      const id = Number(revoke[2]);
      const key = mintedTokenKeys.get(id);
      if (key === undefined) return send(404, { message: 'token not found' });
      mintedTokenKeys.delete(id);
      validTokens.delete(key);
      revokedTokenIds.push(id);
      return send(200, { message: 'Token deleted' });
    }
    return send(404, { message: 'not found' });
  });

  const port = await listen(server, 0, '127.0.0.1');
  fixture.port = port;
  fixture.url = `http://127.0.0.1:${port}`;
  return fixture;
}

export interface TcpListener {
  port: number;
  close(): Promise<void>;
}

/** A TCP listener that accepts and closes, to occupy an app port. */
export async function startTcpListener(port = 0, host?: string): Promise<TcpListener> {
  const server = createTcpServer((socket) => socket.destroy());
  const bound = await listen(server, port, host);
  return {
    port: bound,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
      }),
  };
}

/**
 * First port this checkout can bind on the wildcard address (doctor parity).
 * Defaults to this worker's per-file base, never the shared 3000-3999 scan.
 */
export async function firstBindablePort(from = appPortBase()): Promise<number> {
  return firstFreePort(from, new Set(), '0.0.0.0');
}

/** First free port at or above `from`, skipping `skip`; defaults to the wildcard. */
export async function firstFreePort(
  from: number,
  skip: ReadonlySet<number> = new Set(),
  host = '0.0.0.0',
): Promise<number> {
  for (let port = from; port < from + 200; port += 1) {
    if (skip.has(port)) continue;
    const listener = await startTcpListener(port, host).catch(() => null);
    if (!listener) continue;
    await listener.close();
    return port;
  }
  throw new Error(`no free port found from ${from}`);
}

/**
 * Per-worker base port for tests that need a real, bind-checked app port.
 *
 * Unit files run in parallel in separate workers, so a fixed low base — the
 * product's 3000-3999 suggestion range — makes files race for the same handful
 * of ports, and a host may permanently own one of them (e.g. a docker proxy).
 * The worker pid picks a 20-port slice, so files in different workers
 * never overlap (a same-slice pair needs pids exactly 1000 apart, unlike the
 * 400-wide version two workers a few hundred pids apart would share). The whole
 * slice range stays below the ephemeral range, so an allocation cannot collide
 * with an outgoing connection's source port. This is still only a *candidate*:
 * every port is bind-checked by {@link firstFreePort} before a test uses it.
 */
export function appPortBase(): number {
  return 10_000 + (process.pid % 1000) * 20;
}

/**
 * `count` distinct bind-checked ports at or above `from` (default: this
 * worker's base). Nothing is reserved: callers still bind/probe before use.
 */
export async function allocateAppPorts(count = 1, from = appPortBase()): Promise<number[]> {
  const ports: number[] = [];
  for (let index = 0; index < count; index += 1) {
    ports.push(await firstFreePort(from, new Set(ports)));
  }
  return ports;
}

/** The first non-loopback IPv4 address, or null when the host has none. */
export function nonLoopbackIPv4(): string | null {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return null;
}

/**
 * A port free both on `address` and on loopback (so the conflict is provable).
 * Defaults to the product's 3000-3999 app range; callers that only need *a*
 * wildcard-conflicting port pass their per-file base instead.
 */
export async function findConflictPort(address: string, from = 3000, to = 3999): Promise<number> {
  for (let port = from; port <= to; port += 1) {
    if (port === 3010) continue;
    const onAddress = await startTcpListener(port, address).catch(() => null);
    if (!onAddress) continue;
    await onAddress.close();
    const onLoopback = await startTcpListener(port, '127.0.0.1').catch(() => null);
    if (!onLoopback) continue;
    await onLoopback.close();
    return port;
  }
  throw new Error('no port free on both the non-loopback address and loopback');
}

/** A stopped stack: `stack status` exits 0 but carries no API URL/endpoints. */
export function stoppedStackFixture(): Record<string, unknown> {
  return {
    identity: {
      id: 'stopped-fixture-id',
      name: 'default',
      project_root: REPO_ROOT,
      branch_context: 'refs/heads/feat/env-fixture',
    },
    runtime: 'docker',
    lifecycle: null,
    config_drift: { status: 'unchanged' },
    env: {
      ANON_KEY: 'sentinel-stopped-anon',
      PUBLISHABLE_KEY: 'sentinel-stopped-publishable',
    },
    endpoints: {},
  };
}

export interface StackFixtureOptions {
  apiUrl: string;
  apiPort: number;
  dbUrl?: string;
  studioUrl?: string;
  mailUrl?: string;
  runtime?: string;
}

/** A realistic `supabase stack status --output-format json` payload, with key facts. */
export function stackStatusFixture(options: StackFixtureOptions): Record<string, unknown> {
  return {
    identity: {
      id: 'fixture-stack-id-000000000000000000000000000000000000000000000000000000',
      name: 'default',
      project_root: REPO_ROOT,
      branch_context: 'refs/heads/feat/env-fixture',
    },
    runtime: options.runtime ?? 'native',
    lifecycle: 'running',
    config_drift: { status: 'unchanged' },
    env: {
      API_URL: options.apiUrl,
      DB_URL: options.dbUrl ?? 'postgresql://postgres:fixture-db-password@127.0.0.1:30040/postgres',
      STUDIO_URL: options.studioUrl ?? 'http://127.0.0.1:31136',
      MAILPIT_URL: options.mailUrl ?? 'http://127.0.0.1:20503',
      // Sentinels: none of these may ever reach the JSON contract.
      ANON_KEY: 'sentinel-anon-key-value',
      SERVICE_ROLE_KEY: 'sentinel-service-role-value',
      PUBLISHABLE_KEY: 'sentinel-publishable-value',
      SECRET_KEY: 'sentinel-secret-key-value',
      S3_PROTOCOL_ACCESS_KEY_ID: 'sentinel-s3-access-id',
      S3_PROTOCOL_ACCESS_KEY_SECRET: 'sentinel-s3-access-secret',
    },
    endpoints: {
      'rest.http': { port: options.apiPort },
      'auth.http': { port: options.apiPort },
      'database.sql': { port: 30040 },
      'studio.http': { port: 31136 },
      'mail.http': { port: 20503 },
      'mail.smtp': { port: 20395 },
      'mail.pop3': { port: 29709 },
      'pgmeta.http': { port: 29285 },
    },
  };
}
