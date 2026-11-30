import { contractWithPort, type Contract } from './contract';
import { leaseProjectId, readLease, type AppLease } from './lease';
import { readRegistry } from './registry';
import { REPO_ROOT, currentBranchRef } from './repo';
import { identityKey } from './state';
import { urlPort } from './urls';

/**
 * This checkout's app-port lease, or null. The identity is project root +
 * branch + stack name, the key `env:ensure` publishes under.
 */
function thisCheckoutLease(stackName: string | null): AppLease | null {
  const registry = readRegistry();
  // A symlinked/foreign registry must never drive the app port.
  if (!registry.trusted) return null;
  const key = identityKey(REPO_ROOT, currentBranchRef(), stackName ?? '');
  const lease = readLease(registry.dir, leaseProjectId(key));
  return lease !== null && lease.appPort > 0 ? lease : null;
}

/**
 * Read-only commands run without varlock, so `APP_PORT` is often unset even
 * when a stack (and its app-port lease) exists. Adopt the lease unless the
 * operator explicitly set `APP_PORT`/`APP_URL`: the stack's auth redirect URLs
 * are bound to the port it was started with.
 */
export function contractWithLease(contract: Contract): Contract {
  if (process.env.APP_PORT || process.env.APP_URL) return contract;
  const lease = thisCheckoutLease(contract.stackName);
  return lease === null ? contract : contractWithPort(contract, lease.appPort);
}

/**
 * The contract a command records in `.dev/env.json`: this checkout's lease, not
 * an inherited `APP_URL` that names another port.
 *
 * A build binds no listener, so an `APP_URL` in its environment describes the
 * process that will serve later. Recording that URL would publish a port this
 * checkout does not own, and `.dev/env.json` is read as an ownership claim
 * (#1601). A URL that names the leased port, or no port at all (a tunnel in
 * front of it), still describes this checkout and is kept.
 */
export function contractForRecord(contract: Contract): Contract {
  const lease = thisCheckoutLease(contract.stackName);
  const named = urlPort(contract.appUrl);
  if (lease === null || named === null || Number(named) === lease.appPort) return contract;
  return { ...contract, appPort: lease.appPort, appUrl: `http://localhost:${lease.appPort}` };
}

/**
 * Adopt a resolved contract for this process, so the server or build it starts
 * inherits the leased port and site URL. An operator-set `NEXT_PUBLIC_SITE_URL`
 * wins: it is inlined at build time and must not be silently replaced.
 */
export function applyContractEnv(contract: Contract): void {
  process.env.APP_PORT = String(contract.appPort);
  process.env.APP_URL = contract.appUrl;
  process.env.NEXT_PUBLIC_SITE_URL ||= contract.appUrl;
}
