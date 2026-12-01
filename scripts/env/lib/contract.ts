import { UsageError } from '../atoms';
import { trimTrailingSlash, urlPort } from './urls';

/**
 * This checkout's contract, resolved from the **process environment only**.
 * `status` / `ports` / `doctor` run unwrapped, so a root `.env.local` is only
 * visible when the operator (or varlock) already exported it. The tool never
 * parses a dotenv file.
 */
export interface Contract {
  shared: boolean;
  sharedOwner: string | null;
  stackName: string | null;
  appPort: number;
  appUrl: string;
}

function parsePort(value: string, label: string): number {
  if (!/^[0-9]+$/.test(value)) {
    throw new UsageError(`${label}='${value}' is not a port number (1-65535).`);
  }
  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw new UsageError(`${label}=${value} is out of range (1-65535).`);
  }
  return port;
}

/**
 * Strict shared-mode flag: only ''/'0'/'1' are accepted, so a value like
 * `true` is a usage error instead of silently meaning "not shared".
 */
export function isSharedMode(): boolean {
  const raw = process.env.SUPABASE_SHARED ?? '';
  if (raw === '' || raw === '0') return false;
  if (raw === '1') return true;
  throw new UsageError(`SUPABASE_SHARED must be 0 or 1 (got '${raw}').`);
}

/**
 * A stack selector — a name, or a unique id prefix — is letters, digits, `-` and
 * `_`. One rule for `SUPABASE_STACK` and for an argv `--stack`: the CLI reads
 * both into the same flag, so both paths must refuse the same values.
 */
export function isStackSelector(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

/**
 * A validated `SUPABASE_STACK`, or null when it is unset.
 *
 * Exported for callers that act on a stack (`down --all`): the lenient reader
 * below folds a malformed value to null so reporting and plain teardown keep
 * working, and acting on that null would silently target the default stack.
 */
export function readStackName(): string | null {
  const raw = process.env.SUPABASE_STACK ?? '';
  if (!raw) return null;
  if (!isStackSelector(raw)) {
    throw new UsageError(
      `SUPABASE_STACK='${raw}' is not a valid stack name (letters, digits, - and _).`,
    );
  }
  return raw;
}

/**
 * The port the environment names, and which variable named it. One precedence
 * for both readers below, so a refusal message cannot disagree with the port the
 * contract actually resolved.
 */
function envAppPort(appUrl: string): { port: number; source: 'APP_PORT' | 'APP_URL' } | null {
  const explicit = process.env.APP_PORT ?? '';
  if (explicit) return { port: parsePort(explicit, 'APP_PORT'), source: 'APP_PORT' };
  const fromUrl = urlPort(appUrl);
  if (fromUrl) return { port: parsePort(fromUrl, 'APP_URL'), source: 'APP_URL' };
  return null;
}

function readAppPort(appUrl: string): number {
  return envAppPort(appUrl)?.port ?? 3000;
}

/**
 * Where `contractPort` came from, for a refusal message.
 *
 * `contractWithLease` adopts the lease only when neither `APP_PORT` nor
 * `APP_URL` is set, so the environment wins first and the lease is the fallback
 * — not a coincidence of matching numbers. Naming the wrong source sends an
 * agent looking for a lease that was never taken.
 */
export function appPortSource(contractPort: number, leasePort: number | null): string {
  const named = envAppPort(process.env.APP_URL ?? '');
  if (named !== null) return named.source;
  // A portless `APP_URL` still counts as the environment naming the port: it
  // stops `contractWithLease` from adopting the lease, so the contract keeps the
  // default even when a lease happens to hold that same number.
  if ((process.env.APP_URL ?? '') !== '') return 'the default port';
  if (leasePort !== null && leasePort === contractPort) return 'the leased port';
  return 'the default port';
}

export function readContract(): Contract {
  const shared = isSharedMode();
  const stackName = readStackName();
  const rawAppUrl = process.env.APP_URL ?? '';
  const appPort = readAppPort(rawAppUrl);
  const appUrl = trimTrailingSlash(rawAppUrl || `http://localhost:${appPort}`);
  return {
    shared,
    sharedOwner: process.env.SUPABASE_SHARED_OWNER || null,
    stackName,
    appPort,
    appUrl,
  };
}

/**
 * `down` and the read-only `status` snapshot must remain usable even with an
 * invalid contract: teardown/reporting must not be blocked by a bad `APP_PORT`
 * or `APP_URL`. The fallback is the same documented default, never a value file.
 */
export function readContractLenient(): Contract {
  // Each field falls back independently: a bad APP_PORT/APP_URL must not throw
  // away a valid SUPABASE_STACK, or `down --all` could target the wrong stack.
  let shared = false;
  try {
    shared = isSharedMode();
  } catch {
    shared = false;
  }

  let stackName: string | null = null;
  try {
    stackName = readStackName();
  } catch {
    stackName = null;
  }

  const rawAppUrl = process.env.APP_URL ?? '';
  let appPort = 3000;
  let explicitValid = false;
  const explicitPort = process.env.APP_PORT ?? '';
  if (explicitPort) {
    try {
      appPort = parsePort(explicitPort, 'APP_PORT');
      explicitValid = true;
    } catch {
      appPort = 3000;
    }
  }
  if (!explicitValid) {
    const fromUrl = urlPort(rawAppUrl);
    if (fromUrl) {
      try {
        appPort = parsePort(fromUrl, 'APP_URL');
      } catch {
        appPort = 3000;
      }
    }
  }

  let appUrl = `http://localhost:${appPort}`;
  if (rawAppUrl) {
    try {
      appUrl = trimTrailingSlash(new URL(rawAppUrl).toString());
    } catch {
      /* invalid APP_URL: keep the derived default */
    }
  }

  return {
    shared,
    sharedOwner: process.env.SUPABASE_SHARED_OWNER || null,
    stackName,
    appPort,
    appUrl,
  };
}

/**
 * Apply an app-port lease to the contract. Only a **derived** URL follows the
 * port: an explicit `APP_URL` — loopback included — names the operator's
 * listener and is preserved, exactly like the `env:supa` APP_URL precedence.
 */
export function contractWithPort(contract: Contract, appPort: number): Contract {
  if (process.env.APP_URL) return { ...contract, appPort };
  let appUrl: string;
  try {
    const parsed = new URL(contract.appUrl);
    parsed.port = String(appPort);
    appUrl = parsed.toString().replace(/\/$/, '');
  } catch {
    appUrl = `http://localhost:${appPort}`;
  }
  return { ...contract, appPort, appUrl };
}
