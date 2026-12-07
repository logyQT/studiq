import { lstatSync } from 'node:fs';
import type { ParsedCommand, RuntimeChoice } from '../atoms';
import { EXIT_CONFLICT, EXIT_START_FAILED, EXIT_TIMEOUT, EnvFailure } from '../lib/exit';
import { contractWithPort, readContract, type Contract } from '../lib/contract';
import { contractWithLease } from '../lib/contract-lease';
import { assertNativeAvailable, selectRuntime } from '../lib/platform';
import { probePortBind } from '../lib/net';
import { probeHttp } from '../lib/health';
import { ensureGrafanaToken } from '../lib/grafana';
import { readRegistry } from '../lib/registry';
import { REPO_ROOT, canon, currentBranchRef, primaryCheckoutPath } from '../lib/repo';
import {
  probeStackStatus,
  readListedStackRuntime,
  readStack,
  readStackList,
  stackAbsenceConfirmed,
  type StackEnv,
  type StackRead,
  type StackStatus,
} from '../lib/stack';
import { assertOwnWorkdir, assertOwnedStack } from '../lib/ownership';
import { applyStackEnv, startStack, stopStack } from '../lib/stack-lifecycle';
import {
  observedCapabilities,
  probeCapabilities,
  probeContextFromStatus,
  sharedProbeContext,
} from '../lib/capabilities';
import {
  buildCapabilities,
  excludesFor,
  missingCapabilities,
  profileSeeds,
  type Capability,
} from '../profiles';
import { buildEnvHash } from '../lib/fingerprint';
import {
  rebuildWithRecovery,
  recoverHandover,
  type RebuildRecoveryInput,
  type RebuildRecoveryResult,
} from '../lib/rebuild';
import {
  acquireCheckoutLock,
  pidAlive,
  withClaimsLock,
  withReleasedCheckoutLock,
  withServeMutex,
  type CheckoutLock,
} from '../lib/locks';
import {
  heartbeatAgeMs,
  isClaimOwnerLive,
  isLeaseReclaimable,
  leasePath,
  leaseProjectId,
  newLease,
  readAppPortClaim,
  readLease,
  releaseAppPortClaim,
  releaseProjectClaims,
  removeLease,
  touchLease,
  writeLease,
  type AppLease,
} from '../lib/lease';
import { appPortCandidates, chooseAppPort } from '../lib/app-port';
import { readCachedStack, writeCachedStack, type CachedStack } from '../lib/stack-cache';
import {
  appendEnvLog,
  buildFingerprintOrNull,
  classifyBuildArtifact,
  identityKey,
  readMigrationsState,
  readStackState,
  writeBuildState,
  writeMigrationsState,
  writeStackState,
  type StackState,
} from '../lib/state';
import {
  applyMigrations,
  classifyMigrations,
  localMigrationVersions,
  probeMigrations,
  probeReport,
  unknownMigrations,
  type MigrationsReport,
} from '../lib/migrations';
import {
  readWebPid,
  recordedWebReadiness,
  startWebServer,
  stopWebServer,
  stopWebServerForReplacement,
  waitForWeb,
  webLogPath,
  type WebReadiness,
} from '../lib/web';
import { liveServerConflict } from '../lib/web-owner';
import { refuseConflict } from '../lib/refusal';
import {
  writeEnvManifest,
  sharedStackFacts,
  stackFacts,
  type ManifestStack,
} from '../lib/manifest';
import { collectSnapshot } from '../lib/snapshot';
import { assertSeedingAllowed, runSeeder } from '../lib/seed';
import { resolveLocalAppEnv, sharedStackEnv } from '../lib/app-env';
import { printJson, writeStderrLine } from '../lib/output';
import type { BuildResult } from '../lib/build';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const healthy = (code: number) => code >= 200 && code < 400;

/**
 * The observability stack is optional and machine-wide, so minting its MCP token
 * must never fail an `ensure` for this checkout. A down stack is silent; a real
 * failure is a warning, and a fresh token only needs an OpenCode reload.
 */
async function ensureGrafanaBestEffort(): Promise<void> {
  try {
    const status = await ensureGrafanaToken({ healthTimeoutMs: 300 });
    if (status.minted) {
      writeStderrLine(
        "env: Grafana MCP token minted — run 'opencode service restart' (or start a new session) to pick it up",
      );
    } else if (status.state === 'unreachable') {
      writeStderrLine(
        `env: observability stack is down — traces/logs are unavailable; start it from the primary: cd "${primaryCheckoutPath()}" && docker compose up -d`,
      );
    } else if (status.mintError) {
      writeStderrLine(
        `env: Grafana MCP token mint failed (${status.mintError}); run 'bun run env:observability ensure --force'`,
      );
    } else if (!status.ok) {
      writeStderrLine(
        `env: Grafana MCP auth ${status.state}; run 'bun run env:observability ensure'${status.detail ? ` (${status.detail})` : ''}`,
      );
    }
    // The new token is valid; a superseded credential that survived is its own
    // line so a leaked old token is never silently forgotten.
    if (status.revokeError) {
      writeStderrLine(`env: superseded Grafana MCP token not revoked (${status.revokeError})`);
    }
  } catch (error) {
    writeStderrLine(
      `env: Grafana MCP token not configured (${error instanceof Error ? error.message : String(error)}); run 'bun run env:observability ensure'`,
    );
  }
}

/**
 * Make the stack's schema match the local migration files (#1186).
 *
 * A stack applies migrations when the CLI creates it, never again, so a branch
 * that merges new migrations keeps an old schema until someone remembers
 * `migration up` — and the failure surfaces as a 500 in an unrelated feature.
 *
 * This checkout's own stack is repaired silently: the local set is compared with
 * `.dev/migrations.json` first (the same claim `env status` reads), and the
 * database is opened only when that claim no longer covers the files. A record
 * that claims remote-only versions never takes the cheap path: a `migration
 * repair` may have dropped them, and only a probe can prove it. A shared stack is
 * never mutated: its owner applies migrations.
 */
function reconcileMigrations(input: {
  stackName: string | null;
  dbUrl: string | null;
  /** Null for a shared stack: it has no identity this checkout may record. */
  stackId: string | null;
  shared: boolean;
  /** A warm run carries no keys, so a named stack is re-read only when probing. */
  refreshDbUrl?: () => string | null;
}): MigrationsReport {
  const local = localMigrationVersions();
  const record = readMigrationsState();
  // A record with remote-only versions is not clean: a `migration repair` may
  // have dropped them, and only a probe can tell. The cheap path needs a record
  // that covers the local set and claims no drift.
  const proven =
    !input.shared &&
    input.stackId !== null &&
    record !== null &&
    record.stackId === input.stackId &&
    record.remoteOnly.length === 0 &&
    record.versions.length === local.length &&
    local.every((version) => record.versions.includes(version));
  if (proven) return classifyMigrations(record, local, input.stackId);

  const dbUrl = input.refreshDbUrl ? input.refreshDbUrl() : input.dbUrl;
  // Never let a shared run fall through to the CLI's local target: this checkout
  // has no stack, and the shared stack is not ours to inspect without its URL.
  if (input.shared && !dbUrl) {
    writeStderrLine(
      'env: shared stack migration state is unknown (SUPABASE_DB_URL is not exported); its owner applies migrations',
    );
    return unknownMigrations('the shared stack has no exported database URL');
  }
  const checkedAt = new Date().toISOString();
  const probe = probeMigrations({ stackName: input.stackName, dbUrl });
  const report = probeReport(probe, checkedAt);
  if (!probe.ok) {
    writeStderrLine(
      `env: could not check the stack's migrations (${report.reason ?? 'probe failed'}); they are not known to be applied`,
    );
    return report;
  }
  if (probe.pending.length > 0) {
    if (input.shared) {
      writeStderrLine(
        `env: shared stack has ${probe.pending.length} pending migration(s); this checkout does not apply them`,
      );
      return report;
    }
    // `migration up` refuses this state itself ("remote migration versions not
    // found"), and choosing which side is stale is the operator's decision.
    if (probe.remoteOnly.length > 0) {
      throw new EnvFailure(
        EXIT_START_FAILED,
        [
          `cannot apply ${probe.pending.length} pending migration(s) (${probe.pending.join(', ')}): the database records ${probe.remoteOnly.length} version(s) with no local file (${probe.remoteOnly.join(', ')})`,
          "restore those files, or drop the history entries with 'bun run env:supa migration repair --status reverted <version>', then re-run 'bun run env:ensure'",
        ].join('; '),
      );
    }
    const applied = applyMigrations({ stackName: input.stackName, dbUrl });
    if (!applied.ok) {
      throw new EnvFailure(
        EXIT_START_FAILED,
        `applying ${probe.pending.length} pending migration(s) (${probe.pending.join(', ')}) failed: ${applied.reason ?? 'migration up failed'}; fix the failing migration, then re-run 'bun run env:ensure'`,
      );
    }
    // The exit code says the command ran; only a second read says the schema moved.
    const after = probeMigrations({ stackName: input.stackName, dbUrl });
    if (!after.ok) {
      writeStderrLine(
        `env: applied ${probe.pending.length} migration(s) but the re-probe failed (${after.reason ?? 'probe failed'})`,
      );
      return unknownMigrations(after.reason);
    }
    if (after.pending.length > 0) {
      throw new EnvFailure(
        EXIT_START_FAILED,
        `migrations still pending after apply: ${after.pending.join(', ')}`,
      );
    }
    appendEnvLog(
      `migrations: applied ${probe.pending.length} on stack ${input.stackName ?? 'default'}`,
    );
    writeStderrLine(`env: applied ${probe.pending.length} pending migration(s)`);
    if (input.stackId !== null) {
      writeMigrationsState({
        stackId: input.stackId,
        stackName: input.stackName ?? 'default',
        checkedAt: new Date().toISOString(),
        versions: local,
        remoteOnly: after.remoteOnly,
      });
    }
    return probeReport(after, new Date().toISOString());
  }

  if (!input.shared && input.stackId !== null) {
    writeMigrationsState({
      stackId: input.stackId,
      stackName: input.stackName ?? 'default',
      checkedAt,
      versions: local,
      remoteOnly: probe.remoteOnly,
    });
  }
  if (probe.remoteOnly.length > 0) {
    writeStderrLine(
      `env: the database has ${probe.remoteOnly.length} migration version(s) with no local file; the stack may belong to another branch`,
    );
  }
  return report;
}

function withPort(contract: Contract, appPort: number): Contract {
  const next = contractWithPort(contract, appPort);
  process.env.APP_PORT = String(next.appPort);
  process.env.APP_URL = next.appUrl;
  process.env.NEXT_PUBLIC_SITE_URL ||= next.appUrl;
  return next;
}

/**
 * Record the build this run just made, unless its tree moved while it built.
 *
 * A moved fingerprint describes the tree *after* the build, not the source the
 * artifact was made from: recording it would claim the artifact for a tree that
 * never built it, and `.dev/build.json` is the only thing `env serve` trusts.
 * The artifact itself is kept and served; it simply reads as `unrecorded`, so
 * the next build rebuilds and records it.
 */
function recordBuiltArtifact(build: BuildResult, envHash: string): void {
  if (build.fingerprintMoved) return;
  writeBuildState({
    fingerprint: build.fingerprintAfter,
    envHash,
    builtAt: new Date().toISOString(),
  });
}

/**
 * Make the leased port serve this run's artifact.
 *
 * A server the rebuild already proved healthy is adopted as-is. Otherwise the
 * port is probed, and a replacement is started only when this run serves and the
 * recorded server is not (healthy and) serving the leased port. `beforeStart`
 * runs only on that path: the local-stack branch re-reads a warm stack there,
 * because the warm path carries no keys.
 */
async function serveLeasedPort(input: {
  appPort: number;
  appUrl: string;
  serve: boolean;
  webPid: number | null;
  webHttp: number;
  webStarted: boolean;
  beforeStart?: () => void;
}): Promise<{ webPid: number | null; webHttp: number }> {
  let { webPid, webHttp } = input;
  if (input.webStarted) return { webPid, webHttp };
  const warmWeb = recordedWebReadiness(input.appPort);
  webHttp = await probeHttp(input.appUrl);
  if (!input.serve || (healthy(webHttp) && warmWeb.ready)) return { webPid, webHttp };
  input.beforeStart?.();
  // A port that already answers without a provable owner is refused, and a
  // server that survives its stop would race the replacement for the port; both
  // abort instead of starting a second server.
  refuseAnsweringPort(input.appPort, webHttp, warmWeb);
  const started = await startWebReplacement({
    appPort: input.appPort,
    appUrl: input.appUrl,
    env: process.env,
    webPid,
  });
  return { webPid: started.pid, webHttp: started.http };
}

/**
 * Adopt a finished rebuild: record what it built and take over the server it
 * started, re-probing when this run has to serve.
 */
async function adoptRebuild(
  outcome: RebuildRecoveryResult,
  envHash: string,
  appUrl: string,
  serve: boolean,
): Promise<{ webPid: number | null; webHttp: number; webStarted: boolean }> {
  recordBuiltArtifact(outcome.build, envHash);
  return {
    webPid: outcome.webPid,
    webHttp: serve ? await probeHttp(appUrl) : outcome.webHttp,
    webStarted: outcome.webStarted,
  };
}

/**
 * A port that already answers belongs to someone. Starting a replacement there
 * would race an unknown listener (and could silently serve another checkout),
 * so readiness must prove the listener is this checkout's recorded server.
 */
function refuseAnsweringPort(appPort: number, webHttp: number, readiness: WebReadiness): void {
  if (healthy(webHttp) && !readiness.ready) {
    throw new EnvFailure(
      EXIT_CONFLICT,
      `port ${appPort} is already answering but is not this checkout's server`,
    );
  }
}

/**
 * Stop the previously recorded server (if any), start the replacement, and
 * wait until readiness proves it serves the leased port. A stop that leaves a
 * surviving server aborts before anything is spawned.
 *
 * @public Used by `env:ensure` and exercised by the unit tests, which load this
 * module by computed URL.
 */
export async function startWebReplacement(input: {
  appPort: number;
  appUrl: string;
  env: NodeJS.ProcessEnv;
  webPid: number | null;
  timeoutSeconds?: number;
}): Promise<{ pid: number; http: number }> {
  // The mutex is taken as a serve holder around the stop and the spawn: a build
  // in this worktree owns `.next` and holds the mutex for its whole run
  // (`checkout.lock` is free for it), so a live build is named and refused
  // before anything is stopped. The pid is written before the release, so a
  // build that starts in this window waits, then refuses before its own spawn.
  const pid = await withServeMutex(() => {
    if (input.webPid !== null) stopWebServerForReplacement();
    return startWebServer({
      appPort: input.appPort,
      appUrl: input.appUrl,
      env: input.env,
    });
  });
  const waited = await waitForWeb(input.appUrl, pid, input.timeoutSeconds ?? 120, input.appPort);
  if (!waited.ok) {
    stopWebServer();
    throw new EnvFailure(
      EXIT_START_FAILED,
      `web did not start (${waited.reason}); see ${webLogPath()}`,
    );
  }
  return { pid, http: waited.http };
}

/**
 * `.dev/stack.json` attributes the **web server** to a stack/profile; the
 * live-server guard reads it. A serving ensure owns the server, so it records
 * the requested profile. An API-only ensure must not overwrite a running
 * server's attribution — and with no attribution to keep, it writes nothing.
 */
function stackAttribution(input: {
  stackName: string;
  profile: string;
  cold: boolean;
  serve: boolean;
}): StackState | null {
  const updatedAt = new Date().toISOString();
  const previous = readStackState();
  if (!input.serve && readWebPid()) {
    return previous ? { ...previous, cold: input.cold, updatedAt } : null;
  }
  return { stackName: input.stackName, profile: input.profile, cold: input.cold, updatedAt };
}

async function freePort(port: number): Promise<boolean> {
  return port > 0 && (await probePortBind(port)).state === 'free';
}

/**
 * The one I/O seam for the rebuild transaction (and the tests' injection
 * point). Production always uses `rebuildWithRecovery`.
 */
export interface EnsureDeps {
  rebuild(request: RebuildRecoveryInput): Promise<RebuildRecoveryResult>;
}

const defaultEnsureDeps: EnsureDeps = { rebuild: rebuildWithRecovery };

interface BuildRevalidation {
  dir: string;
  projectId: string;
  contract: Contract;
  requested: Capability[];
  /** The environment the build actually ran against. */
  envHash: string;
}

/**
 * Rebuild only when nothing proves the recorded build still matches this
 * environment. The rebuild itself runs without the checkout lock (see
 * `withReleasedCheckoutLock`): a production build takes minutes and the lock is
 * checkout-wide, so holding it would block every other env command.
 */
async function rebuildIfNeeded(
  input: {
    lock: CheckoutLock;
    force: boolean;
    envHash: string;
    appPort: number;
    appUrl: string;
    serve: boolean;
    /** Fence run immediately before the replacement server is started. */
    beforeServe?: () => Promise<void>;
  },
  deps: EnsureDeps,
): Promise<RebuildRecoveryResult | null> {
  const current =
    classifyBuildArtifact({
      fingerprint: buildFingerprintOrNull(input.envHash),
      envHash: input.envHash,
    }) === 'current';
  if (!input.force && current) return null;
  return withReleasedCheckoutLock(
    input.lock,
    () =>
      deps.rebuild({
        envHash: input.envHash,
        appPort: input.appPort,
        appUrl: input.appUrl,
        env: process.env,
        serve: input.serve,
        ...(input.beforeServe ? { beforeServe: input.beforeServe } : {}),
      }),
    'rebuild returned no result',
  );
}

/**
 * The build ran while `checkout.lock` was free: `down` (or another env process)
 * may have released this checkout's lease or moved it to another port. Re-read
 * it before anything is written, served or reported.
 */
function reassertLease(input: BuildRevalidation): void {
  const lease = readLease(input.dir, input.projectId);
  if (!lease) {
    throw new EnvFailure(
      EXIT_CONFLICT,
      "another env process released this checkout's app-port lease during the build; re-run 'env:ensure'",
    );
  }
  if (lease.appPort !== input.contract.appPort) {
    throw new EnvFailure(
      EXIT_CONFLICT,
      `the app-port lease moved to ${lease.appPort} during the build (was ${input.contract.appPort}); re-run 'env:ensure'`,
    );
  }
}

/**
 * Re-read the local stack after a build, then prove it still matches the
 * environment the build was made for. A stack that stopped, changed its
 * endpoints or lost a requested capability means the build and the environment
 * no longer agree: fail instead of serving or reporting stale state.
 */
async function revalidateLocalStack(
  input: BuildRevalidation & { stackName: string | null },
): Promise<StackRead> {
  reassertLease(input);
  const stack = readStack(input.stackName);
  if (!stack) {
    throw new EnvFailure(
      EXIT_START_FAILED,
      `stack '${input.stackName || 'default'}' stopped during the build; re-run 'env:ensure' to start it (the build is kept)`,
    );
  }
  assertOwnedStack(stack, input.stackName);
  const probe = await probeCapabilities(input.requested, probeContextFromStatus(stack.status));
  if (!probe.ok) {
    throw new EnvFailure(
      EXIT_START_FAILED,
      `stack '${input.stackName || 'default'}' changed during the build and is missing: ${probe.failed.join(', ')}; re-run 'env:ensure'`,
    );
  }
  const envHash = buildEnvHash({
    supabaseUrl: stack.env.apiUrl,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || input.contract.appUrl,
    anonKey: stack.env.anonKey ?? '',
  });
  if (envHash !== input.envHash) {
    throw new EnvFailure(
      EXIT_START_FAILED,
      "the stack endpoints changed during the build; re-run 'env:ensure' so the build matches the stack",
    );
  }
  return stack;
}

/** The shared-stack counterpart of `revalidateLocalStack`: no stack to start. */
async function revalidateSharedStack(input: BuildRevalidation): Promise<void> {
  reassertLease(input);
  const env = sharedStackEnv();
  if (!env.apiUrl) {
    throw new EnvFailure(EXIT_START_FAILED, 'SUPABASE_SHARED=1 needs SUPABASE_URL and keys');
  }
  const probe = await probeCapabilities(input.requested, sharedProbeContext());
  if (!probe.ok) {
    throw new EnvFailure(
      EXIT_START_FAILED,
      `shared stack changed during the build and is missing: ${probe.failed.join(', ')}; re-run 'env:ensure'`,
    );
  }
  const envHash = buildEnvHash({
    supabaseUrl: env.apiUrl,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || input.contract.appUrl,
    anonKey: env.anonKey ?? '',
  });
  if (envHash !== input.envHash) {
    throw new EnvFailure(
      EXIT_START_FAILED,
      "the shared Supabase environment changed during the build; re-run 'env:ensure'",
    );
  }
}

export interface ReclaimForeignLeaseInput {
  dir: string;
  foreignProjectId: string;
  port: number;
  /** Point-in-time verdict for a foreign lease: owner dead, expired, stack down. */
  isReclaimable(lease: AppLease): boolean;
  /** The async window between the first look and the coordinated re-check. */
  probeFree(port: number): Promise<boolean>;
  /** Test seam: a concurrent owner heartbeat refresh landing in that window. */
  afterInitialCheck?(): void;
}

/**
 * Reclaim another checkout's lease for `port` once its owner is provably gone.
 *
 * The first look is uncoordinated, so the owner can refresh its heartbeat (or a
 * peer can reclaim the same lease) before the removal. The final re-check, the
 * lease removal and the claim release therefore run as one unit under the
 * registry-wide claims mutex, and the lease is re-read inside it: a lease that
 * became live again keeps both the lease and its port claim.
 *
 * A lease is published *after* its port claim, so the claim can be fresher than
 * the lease. A claimant that refreshed its claim but has not written its lease
 * yet is therefore still live, and re-reading only the (stale) lease would
 * reclaim a port a running checkout is about to own. The claim's owner is
 * checked under the same mutex: a live claimant keeps its port and its lease.
 *
 * @public Used by `env:ensure` and exercised by the unit tests, which load this
 * module by computed URL.
 */
export async function reclaimForeignLease(input: ReclaimForeignLeaseInput): Promise<boolean> {
  const raw = readLease(input.dir, input.foreignProjectId);
  if (!raw || !input.isReclaimable(raw) || !(await input.probeFree(input.port))) return false;
  input.afterInitialCheck?.();
  return withClaimsLock(() => {
    const latest = readLease(input.dir, input.foreignProjectId);
    if (!latest || !input.isReclaimable(latest)) return false;
    const claim = readAppPortClaim(input.dir, input.port);
    // The claim on the port is fresher than the lease by design: only the
    // foreign holder's live claim protects it (a claim that is ours means we won
    // the `wx` race and the stale lease is exactly what we are reclaiming).
    if (claim?.projectId === input.foreignProjectId && isClaimOwnerLive(claim)) return false;
    removeLease(input.dir, input.foreignProjectId);
    releaseAppPortClaim(input.dir, input.port, input.foreignProjectId);
    return true;
  });
}

async function resolveLease(
  contract: Contract,
  options: {
    stackName: string | null;
    branch: string;
    explicitPort: number | null;
    serve: boolean;
    /** A stack is already running and will be reused. */
    runningStack: boolean;
    /** `runningStack` came from the warm cache, not an authoritative read. */
    warmStack?: boolean;
  },
): Promise<{ contract: Contract; lease: AppLease; dir: string; projectId: string }> {
  const key = identityKey(REPO_ROOT, options.branch, options.stackName ?? '');
  const projectId = leaseProjectId(key);
  const dir = readRegistry().dir;
  const existing = readLease(dir, projectId);
  // A running stack's auth redirects are bound to the URL it was started with,
  // which the lease records. Moving the lease under it would leave those
  // redirects on the old port, so a derived URL may not follow a new port.
  let runningPort = options.runningStack ? existing?.appPort || contract.appPort : null;
  const derivedUrl = !process.env.APP_URL;
  if (
    runningPort !== null &&
    derivedUrl &&
    options.explicitPort !== null &&
    options.explicitPort !== runningPort
  ) {
    // Warm evidence can outlive the stack it describes. Only an authoritative
    // read may turn "a stack is running" into a port conflict: allow the change
    // when that read proves the stack is gone, and keep the conflict when it
    // exists or the CLI cannot answer (absence is never assumed).
    const probe = options.warmStack === true ? probeStackStatus(options.stackName) : null;
    if (probe?.stack === null && probe.error === null) {
      runningPort = null;
    } else {
      throw new EnvFailure(
        EXIT_CONFLICT,
        `app port ${options.explicitPort} differs from the running stack's port ${runningPort}; run 'env:down --all' then 'env:ensure'.`,
      );
    }
  }
  const reclaimable = (lease: AppLease, stackRunning: boolean): boolean =>
    isLeaseReclaimable({
      pidAlive: pidAlive(lease.ownerPid),
      heartbeatAgeMs: heartbeatAgeMs(lease),
      ttlSec: lease.ttlSec,
      stackRunning,
    });
  const chosen = await chooseAppPort({
    dir,
    projectId,
    candidates: appPortCandidates({
      existingPort: existing?.appPort || null,
      defaultPort: contract.appPort,
      explicitPort: options.explicitPort,
    }),
    existingPort: existing?.appPort || null,
    explicitPort: options.explicitPort,
    isPortFree: freePort,
    // Another checkout's lease holds the candidate: reclaim it only when its
    // process is gone, its heartbeat expired and its stack is not running.
    reclaimForeign: async (foreign, port) => {
      const raw = readLease(dir, foreign.projectId);
      if (!raw) {
        // `readLease` also returns null for a foreign/non-env entry: only a
        // genuinely missing file may be reclaimed, never one we do not own.
        return (
          lstatSync(leasePath(dir, foreign.projectId), { throwIfNoEntry: false }) === undefined
        );
      }
      const listed = readStackList();
      if (listed === null) return false;
      const running = listed.some(
        (stack) =>
          canon(stack.projectRoot) === canon(raw.projectRoot) &&
          (stack.name || 'default') === (raw.stackName || 'default') &&
          stack.owner === 'reachable',
      );
      return reclaimForeignLease({
        dir,
        foreignProjectId: foreign.projectId,
        port,
        isReclaimable: (lease) => reclaimable(lease, running),
        probeFree: freePort,
      });
    },
  });
  if (runningPort !== null && derivedUrl && chosen !== runningPort) {
    releaseAppPortClaim(dir, chosen, projectId);
    throw new EnvFailure(
      EXIT_CONFLICT,
      `app port ${chosen} differs from the running stack's port ${runningPort}; run 'env:down --all' then 'env:ensure'.`,
    );
  }
  const next = withPort(contract, chosen);
  const lease = touchLease(
    existing ??
      newLease({
        projectId,
        projectRoot: REPO_ROOT,
        branch: options.branch,
        stackName: options.stackName ?? '',
        appPort: chosen,
        shared: contract.shared,
        sharedOwner: contract.sharedOwner,
        mode: options.serve ? 'prod' : 'dev',
      }),
    {
      appPort: chosen,
      ownerPid: readWebPid() ?? 0,
      mode: options.serve ? 'prod' : 'dev',
    },
  );
  // The claim is the port reservation and the lease is its publication. Another
  // checkout publishes after its claim, so this publication must be paired with
  // a re-read of the claim: a selector that lost the port in the window must not
  // write a lease claiming it (that is how two leases end up on one port).
  await withClaimsLock(() => {
    const holder = readAppPortClaim(dir, chosen);
    if (holder?.projectId !== projectId) {
      throw new EnvFailure(
        EXIT_CONFLICT,
        `the app-port claim for ${chosen} was released or taken by ${holder?.projectId ?? 'another process'}; re-run 'env:ensure'`,
      );
    }
    writeLease(lease);
    // The claim follows the selected port only: a moved lease drops the old one.
    releaseProjectClaims(dir, projectId, chosen);
  });
  return { contract: next, lease, dir, projectId };
}

function runtimeFor(
  flag: RuntimeChoice | null,
  persisted: string | null,
  profile: string,
): RuntimeChoice {
  const selected = selectRuntime(flag);
  if (persisted && selected.explicit && persisted !== selected.runtime) {
    throw new EnvFailure(
      EXIT_CONFLICT,
      `this stack uses runtime=${persisted}; re-run with --runtime ${persisted}`,
    );
  }
  const runtime = (persisted || selected.runtime) as RuntimeChoice;
  if (runtime === 'native') assertNativeAvailable(profile);
  return runtime;
}

async function waitReady(
  caps: Capability[],
  stack: StackRead,
  timeoutSeconds: number,
): Promise<boolean> {
  const context = probeContextFromStatus(stack.status);
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    if ((await probeCapabilities(caps, context)).ok) return true;
    if (Date.now() >= deadline) return false;
    await sleep(500);
  }
}

function emit(
  parsed: ParsedCommand,
  snapshot: Awaited<ReturnType<typeof collectSnapshot>>,
  profile: string,
  cold: boolean,
  url: string,
) {
  if (parsed.json) printJson(snapshot);
  else {
    writeStderrLine(`env: ensure ready — profile=${profile} cold=${cold}`);
    writeStderrLine(`  app      ${url}`);
    writeStderrLine('  log      .dev/env.log');
  }
}

/**
 * A `StackEnv` shaped from a status record. The key fields stay null: the warm
 * path never applies this to `process.env` (see the `applyStackEnv` guard), it
 * only satisfies the `StackRead` shape the reporting path already understands.
 */
function stackEnvFromStatus(status: StackStatus): StackEnv {
  return {
    apiUrl: status.apiUrl,
    restUrl: status.apiUrl ? `${status.apiUrl}/rest/v1` : null,
    dbUrl: status.dbUrl,
    anonKey: null,
    serviceRoleKey: null,
    publishableKey: null,
    secretKey: null,
    mailUrl: status.mailUrl,
    mailSmtpPort: status.ports.mailSmtp || null,
    studioUrl: status.studioUrl,
  };
}

/** What the warm path proved, and therefore what it may skip. */
interface WarmEvidence {
  status: StackStatus;
  services: string[];
  /** Build environment hash recorded with the observation (no keys needed). */
  envHash: string;
}

/**
 * The warm path (spec §6): reuse this checkout's recorded stack observation
 * when every decision it feeds is independently proven — requested capabilities
 * answer their probes, the recorded build still matches, and the owned server
 * still serves the leased port. Nothing here mutates state.
 *
 * Anything unproven returns null: the caller then takes the authoritative
 * `stack status` read (and, if needed, the cold-start path). Keys are never
 * cached, so a request that needs them (a build, a seed, starting/replacing the
 * server, or `env:dev`'s HMR) also takes the authoritative read.
 */
async function warmFromCache(input: {
  cached: CachedStack;
  requested: Capability[];
  contract: Contract;
  build: boolean;
  forceBuild: boolean;
  serve: boolean;
  seed: boolean;
  /** The caller hands the stack values to a child process (HMR). */
  keys: boolean;
}): Promise<WarmEvidence | null> {
  const { cached } = input;
  if (input.seed || input.forceBuild || input.keys) return null;
  if (missingCapabilities(observedCapabilities(cached.services), input.requested).length > 0) {
    return null;
  }
  if (!(await probeCapabilities(input.requested, probeContextFromStatus(cached.status))).ok) {
    return null;
  }
  if (input.build) {
    const current =
      classifyBuildArtifact({
        fingerprint: buildFingerprintOrNull(cached.envHash),
        envHash: cached.envHash,
      }) === 'current';
    if (!current || cached.appUrl !== input.contract.appUrl) return null;
  }
  if (input.serve) {
    // A server that must be started or replaced needs the stack's keys, which
    // are deliberately not cached. Only an already-proven server is warm.
    const readiness = recordedWebReadiness(input.contract.appPort);
    if (!readiness.ready || !healthy(await probeHttp(input.contract.appUrl))) return null;
  }
  return { status: cached.status, services: cached.services, envHash: cached.envHash };
}

/**
 * What the caller needs from the resolved stack, beyond "it is up".
 *
 * `keys` means the caller hands `process.env` to a child process (HMR): the
 * warm record deliberately carries no keys, so such a caller must always take
 * the authoritative `stack status` read and relay its values.
 */
export interface EnsureCaller {
  keys?: boolean;
}

export async function runEnsure(
  parsed: ParsedCommand,
  deps: EnsureDeps = defaultEnsureDeps,
  caller: EnsureCaller = {},
): Promise<number> {
  const options = parsed.ensure;
  if (!options) throw new EnvFailure(EXIT_START_FAILED, 'ensure options are missing');
  assertOwnWorkdir();
  const appEnv = resolveLocalAppEnv();
  const baseContract = readContract();
  const branch = currentBranchRef();
  const cliStackName = options.stack ?? baseContract.stackName;
  const requested = [...buildCapabilities(options.profile, options.capabilityAtoms)];
  // The profile default decides unless an atom overrides it (`--no-seed` wins).
  const seedRequested =
    options.seed === 'default' ? profileSeeds(options.profile) : options.seed === 'seed';
  const seed = assertSeedingAllowed({
    mode: seedRequested ? 'seed' : 'no-seed',
    shared: baseContract.shared,
  });
  appendEnvLog(`ensure: profile=${options.profile} stack=${cliStackName ?? 'default'}`);
  // The facts this run proves, so the manifest's exit write does not re-derive
  // them from a stack-cache record that may have aged past its TTL.
  let manifestContract: Contract | undefined;
  let manifestStack: ManifestStack | undefined;

  // One lock per checkout: the app-port lease and the web claim are authoritative
  // while it is held. The build's slot and per-worktree mutex are taken later,
  // inside the build, and the checkout lock is deliberately released around that
  // build (`withReleasedCheckoutLock`) so a concurrent `down` is never blocked
  // for the whole build.
  const lock = await acquireCheckoutLock();
  try {
    // Settle an artifact left behind by an interrupted rebuild before the lease
    // or the build looks at `.next`; the record lives in this checkout's `.dev/`.
    // A record owned by a live process is the in-flight build: the checkout lock
    // is free for it, so an ensure that would build or serve `.next` refuses
    // before it can stop that rebuild's server or move the artifact it owns.
    const recovery = recoverHandover();
    if (recovery.status === 'in-flight' && (options.build || options.serve)) {
      throw new EnvFailure(
        EXIT_CONFLICT,
        `another env process (pid ${recovery.ownerPid}) is rebuilding apps/web/.next; retry once its build handover settles`,
      );
    }

    // Refuse a second environment before claiming a port or writing state.
    if (options.build || options.serve) {
      const conflict = liveServerConflict(
        { stackName: cliStackName ?? 'default', profile: options.profile },
        'start',
      );
      if (conflict) return refuseConflict(parsed, baseContract, conflict);
    }

    // Discover the running stack before touching the lease: a foreign stack is
    // refused, and a live stack pins the derived APP_URL port it was started on.
    //
    // Warm path first: this checkout's recent own observation can stand in for
    // `stack status` (~650 ms) only when the capability probes, the recorded
    // build and the owned server all still prove the same facts (see
    // `warmFromCache`). Everything else takes the authoritative read below.
    const cached = baseContract.shared ? null : readCachedStack(cliStackName, branch);
    const warmContract = contractWithLease(baseContract);
    let warm = cached
      ? await warmFromCache({
          cached,
          requested,
          contract: warmContract,
          build: options.build,
          forceBuild: options.forceBuild,
          serve: options.serve,
          seed,
          keys: caller.keys === true,
        })
      : null;

    let stack = baseContract.shared
      ? null
      : warm
        ? { status: warm.status, services: warm.services, env: stackEnvFromStatus(warm.status) }
        : readStack(cliStackName);
    if (stack && !warm) assertOwnedStack(stack, cliStackName);

    const lease = await resolveLease(baseContract, {
      stackName: cliStackName,
      branch,
      explicitPort: options.appPort,
      serve: options.serve,
      runningStack: stack !== null,
      warmStack: warm !== null,
    });
    const contract = { ...lease.contract, stackName: cliStackName };
    manifestContract = contract;
    const { dir, projectId } = lease;
    if (warm && contract.appPort !== warmContract.appPort) {
      // The lease moved between the warm proof and the claim: the web evidence
      // belongs to the old port, so re-read the stack authoritatively.
      warm = null;
      stack = baseContract.shared ? null : readStack(cliStackName);
      if (stack) assertOwnedStack(stack, cliStackName);
    }

    if (baseContract.shared) {
      const sharedEnv = sharedStackEnv();
      if (!sharedEnv.apiUrl) {
        throw new EnvFailure(EXIT_START_FAILED, 'SUPABASE_SHARED=1 needs SUPABASE_URL and keys');
      }
      const probe = await probeCapabilities(requested, sharedProbeContext());
      if (!probe.ok) {
        throw new EnvFailure(
          EXIT_START_FAILED,
          `shared stack is missing: ${probe.failed.join(', ')}`,
        );
      }
      applyStackEnv(sharedEnv, { appUrl: contract.appUrl, appEnv });
      const sharedMigrations = reconcileMigrations({
        stackName: contract.stackName,
        dbUrl: sharedEnv.dbUrl,
        stackId: null,
        shared: true,
      });
      if (seed) runSeeder(options.profile, process.env);
      const envHash = buildEnvHash({
        supabaseUrl: sharedEnv.apiUrl,
        siteUrl: process.env.NEXT_PUBLIC_SITE_URL || contract.appUrl,
        anonKey: sharedEnv.anonKey ?? '',
      });
      let webPid = readWebPid();
      let webHttp = 0;
      let webStarted = false;
      if (options.build) {
        // The fence re-takes the checkout lock and proves the lease and shared
        // environment survived the build before a replacement is started.
        let fenced = false;
        const outcome = await rebuildIfNeeded(
          {
            lock,
            force: options.forceBuild,
            envHash,
            appPort: contract.appPort,
            appUrl: contract.appUrl,
            serve: options.serve,
            beforeServe: async () => {
              await lock.acquire();
              await revalidateSharedStack({ dir, projectId, contract, requested, envHash });
              fenced = true;
            },
          },
          deps,
        );
        if (outcome) {
          // The checkout lock was free for the build: re-read the lease and the
          // shared environment before anything is written or reported. The fence
          // already did this immediately before the start, under the lock.
          if (!fenced) {
            await revalidateSharedStack({ dir, projectId, contract, requested, envHash });
          }
          ({ webPid, webHttp, webStarted } = await adoptRebuild(
            outcome,
            envHash,
            contract.appUrl,
            options.serve,
          ));
        }
      }
      ({ webPid, webHttp } = await serveLeasedPort({
        appPort: contract.appPort,
        appUrl: contract.appUrl,
        serve: options.serve,
        webPid,
        webHttp,
        webStarted,
      }));
      writeLease(touchLease(lease.lease, { appPort: contract.appPort, ownerPid: webPid ?? 0 }));
      // There is no local stack to describe, but the served web process still
      // needs attribution so a second shared ensure (or a later build) is not
      // mistaken for a different environment.
      const stackState = stackAttribution({
        stackName: contract.stackName ?? 'default',
        profile: options.profile,
        cold: false,
        serve: options.serve,
      });
      if (stackState) writeStackState(stackState);
      manifestStack = sharedStackFacts();
      writeEnvManifest({ contract: manifestContract, stack: manifestStack });
      const snapshot = await collectSnapshot({
        contract,
        stack: null,
        state: stackState,
        skipStackLookup: true,
        web: { pid: webPid, http: webHttp },
        supabaseHttp: 200,
        ready: true,
        profile: options.profile,
        cold: false,
        migrations: sharedMigrations,
        warnings: ['shared stack (no mutation)'],
      });
      await ensureGrafanaBestEffort();
      emit(parsed, snapshot, options.profile, false, contract.appUrl);
      return 0;
    }

    let cold = false;
    if (stack) {
      const missing = missingCapabilities(observedCapabilities(stack.services), requested);
      if (missing.length > 0) {
        return refuseConflict(
          parsed,
          contract,
          `running stack lacks capability: ${missing.join(', ')}; run 'env:down --all' then 'env:ensure'`,
        );
      }
      if (!(await probeCapabilities(requested, probeContextFromStatus(stack.status))).ok) {
        // The stack answers status but not its capabilities: stop it and start a
        // fresh one, but only when that stop is provable. A failed stop with the
        // stack still listed may still own its ports, so the lease, its claim and
        // the attribution stay put instead of being handed to the next checkout —
        // and no restart is attempted over a stack that may still be running.
        const stopped = stopStack(cliStackName);
        if (!stopped.ok && !stackAbsenceConfirmed(cliStackName || 'default')) {
          const heldPort = readLease(dir, projectId)?.appPort || contract.appPort;
          throw new EnvFailure(
            EXIT_START_FAILED,
            `running stack is unresponsive and its stop failed; keeping app port ${heldPort} claimed (run 'env:down --all' once the stack stops)`,
          );
        }
        stack = null;
        // The restart makes the observation and everything derived from it (the
        // URL/keys relay, the build env hash, the build recheck) stale: drop the
        // warm evidence so the cold path below re-reads and re-applies them.
        warm = null;
      }
    }
    if (!stack) {
      cold = true;
      const runtime = runtimeFor(
        options.runtime,
        readListedStackRuntime(cliStackName),
        options.profile,
      );
      const timeout = (options.waitSeconds ?? 180) * 1000;
      const result = startStack({
        stackName: cliStackName,
        runtime,
        excludes: excludesFor(requested),
        timeoutMs: timeout,
      });
      if (!result.ok) {
        // Same rule as `down`: a failed stop is only forgiven when `stack list`
        // proves our stack is gone. Otherwise the stack may still own the port,
        // so the lease and its claim stay put instead of being handed to the
        // next checkout.
        const stopped = stopStack(cliStackName);
        if (!stopped.ok && !stackAbsenceConfirmed(cliStackName || 'default')) {
          const heldPort = readLease(dir, projectId)?.appPort || contract.appPort;
          throw new EnvFailure(
            EXIT_START_FAILED,
            `failed to start stack and its stop failed; keeping app port ${heldPort} claimed (run 'env:down --all' once the stack stops)`,
          );
        }
        removeLease(dir, projectId);
        releaseProjectClaims(dir, projectId);
        throw new EnvFailure(
          result.timedOut ? EXIT_TIMEOUT : EXIT_START_FAILED,
          result.timedOut
            ? 'stack start timed out'
            : `failed to start stack: ${result.stderr.trim()}`,
        );
      }
      stack = readStack(cliStackName);
      if (!stack) throw new EnvFailure(EXIT_START_FAILED, 'stack started without endpoints');
      assertOwnedStack(stack, cliStackName);
      if (!(await waitReady(requested, stack, options.waitSeconds ?? 180))) {
        throw new EnvFailure(EXIT_TIMEOUT, 'stack did not become ready');
      }
    }

    // The warm path carries no keys and needs none: it only reuses a server that
    // is already running. Every other path relays the discovered values.
    manifestStack = stackFacts(stack.status);
    if (!warm) {
      applyStackEnv(stack.env, { appUrl: contract.appUrl, appEnv, stackId: stack.status.id });
    }
    // Before the seed: the seeders write rows the new schema may define.
    const migrations = reconcileMigrations({
      stackName: cliStackName,
      // A warm read carries no keys, and the default stack needs none.
      dbUrl: warm ? null : stack.env.dbUrl,
      stackId: stack.status.id,
      shared: false,
      ...(warm && cliStackName
        ? { refreshDbUrl: () => readStack(cliStackName)?.env.dbUrl ?? null }
        : {}),
    });
    if (seed) runSeeder(options.profile, process.env);

    const envHash =
      warm?.envHash ??
      buildEnvHash({
        supabaseUrl: stack.env.apiUrl,
        siteUrl: process.env.NEXT_PUBLIC_SITE_URL || contract.appUrl,
        anonKey: stack.env.anonKey ?? '',
      });
    let webPid = readWebPid();
    let webHttp = 0;
    let webStarted = false;
    if (options.build && !warm) {
      const revalidation = {
        dir,
        projectId,
        contract,
        requested,
        envHash,
        stackName: cliStackName,
      };
      // The fence re-takes the checkout lock and proves the lease, stack and its
      // capabilities survived the build; the lock is then held through the
      // replacement start and its health check.
      const fence: { stack: StackRead | null } = { stack: null };
      const outcome = await rebuildIfNeeded(
        {
          lock,
          force: options.forceBuild,
          envHash,
          appPort: contract.appPort,
          appUrl: contract.appUrl,
          serve: options.serve,
          beforeServe: async () => {
            await lock.acquire();
            const verified = await revalidateLocalStack(revalidation);
            fence.stack = verified;
            applyStackEnv(verified.env, {
              appUrl: contract.appUrl,
              appEnv,
              stackId: verified.status.id,
            });
          },
        },
        deps,
      );
      if (outcome) {
        // The checkout lock was free for the build: `down` (or another env
        // process) may have released the lease or stopped/changed the stack.
        // Prove the environment still matches the build before serving it; the
        // fence already did so under the lock immediately before the start.
        const verified = fence.stack ?? (await revalidateLocalStack(revalidation));
        stack = verified;
        applyStackEnv(verified.env, {
          appUrl: contract.appUrl,
          appEnv,
          stackId: verified.status.id,
        });
        ({ webPid, webHttp, webStarted } = await adoptRebuild(
          outcome,
          envHash,
          contract.appUrl,
          options.serve,
        ));
      }
    }

    // The warm path carries no keys, so it may not start a replacement: a server
    // that stopped after the warm probes is re-read here (the stack is still up —
    // the capability probes just passed) and its values relayed.
    const refreshWarmStack = (): void => {
      if (!warm) return;
      const refreshed = readStack(cliStackName);
      if (!refreshed) {
        throw new EnvFailure(
          EXIT_START_FAILED,
          `stack '${cliStackName || 'default'}' changed while serving; re-run 'env:ensure'`,
        );
      }
      assertOwnedStack(refreshed, cliStackName);
      stack = refreshed;
      warm = null;
      applyStackEnv(stack.env, { appUrl: contract.appUrl, appEnv, stackId: stack.status.id });
    };
    ({ webPid, webHttp } = await serveLeasedPort({
      appPort: contract.appPort,
      appUrl: contract.appUrl,
      serve: options.serve,
      webPid,
      webHttp,
      webStarted,
      beforeStart: refreshWarmStack,
    }));

    const ready =
      (!options.serve || healthy(webHttp)) &&
      (await probeCapabilities(requested, probeContextFromStatus(stack.status))).ok;
    if (!ready) throw new EnvFailure(EXIT_START_FAILED, 'stack is not ready');
    const stackState = stackAttribution({
      stackName: stack.status.name,
      profile: options.profile,
      cold,
      serve: options.serve,
    });
    if (stackState) writeStackState(stackState);
    writeLease(
      touchLease(lease.lease, {
        appPort: contract.appPort,
        apiPort: stack.status.ports.api,
        dbPort: stack.status.ports.db,
        studioPort: stack.status.ports.studio,
        mailPort: stack.status.ports.mail,
        ownerPid: webPid ?? 0,
        mode: options.serve ? 'prod' : 'dev',
      }),
    );
    // Record what was just proven so the next warm `ensure` can skip
    // `stack status` (keys are never part of this record). Only an
    // authoritative read may (re)anchor the record: a warm run never refreshes
    // its heartbeat, so a chain of warm runs cannot keep a stale observation
    // alive past the cache TTL.
    if (!warm) {
      writeCachedStack({
        // The identity the record is bound to; a read on another branch rejects it.
        branchRef: branch,
        stackName: cliStackName ?? '',
        status: stack.status,
        services: stack.services,
        envHash,
        appUrl: contract.appUrl,
      });
    }
    manifestStack = stackFacts(stack.status);
    writeEnvManifest({ contract: manifestContract, stack: manifestStack });
    const snapshot = await collectSnapshot({
      contract,
      stack: stack.status,
      state: stackState ?? readStackState(),
      skipStackLookup: true,
      web: { pid: webPid, http: webHttp },
      supabaseHttp: 200,
      ready,
      migrations,
      profile: options.profile,
      cold,
    });
    await ensureGrafanaBestEffort();
    emit(parsed, snapshot, options.profile, cold, contract.appUrl);
    return 0;
  } finally {
    // A refused or failed ensure still changed something (a stopped stack, a
    // started one, a new lease), so the file is refreshed on every exit — with
    // the facts this run proved, when it got far enough to prove any.
    writeEnvManifest({ contract: manifestContract, stack: manifestStack });
    await lock.release();
  }
}
