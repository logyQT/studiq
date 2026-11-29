import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertE2eAppTarget, requireE2eAppUrl, resolveE2eApp } from '#test/helpers/e2e-app-url';

/**
 * `resolveE2eApp` / `assertE2eAppTarget` decide which app `test:e2e` drives
 * (#1601). The hardcoded `:3000` sent a run at whatever another worktree served
 * there, so outside CI the URL must come from this checkout and the port must be
 * leased to it.
 */

const LEASED = 'http://localhost:3001';
const SIBLING = 'http://localhost:3000';

let tmp: string;
let root: string;
let registry: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'e2e-app-url-'));
  root = join(tmp, 'checkout');
  registry = join(tmp, 'registry');
  mkdirSync(root, { recursive: true });
  mkdirSync(registry, { recursive: true });
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

interface ManifestOptions {
  worktree?: string;
  serving?: boolean;
  pid?: number | null;
}

function writeManifest(appUrl: string, record: ManifestOptions = {}): void {
  mkdirSync(join(root, '.dev'), { recursive: true });
  writeFileSync(
    join(root, '.dev', 'env.json'),
    JSON.stringify({
      schema: 1,
      checkout: {
        worktree: record.worktree ?? root,
        branch: 'fix/e2e-app-url',
        commit: 'abc1234',
        primary: false,
      },
      app: {
        url: appUrl,
        port: Number(new URL(appUrl).port),
        serving: record.serving ?? true,
        pid: record.pid === undefined ? 4242 : record.pid,
      },
    }),
  );
}

function writeLease(projectRoot: string, appPort: number, branch = 'fix/other'): void {
  writeFileSync(
    join(registry, `env-${projectRoot.replace(/\W+/g, '-')}.json`),
    JSON.stringify({ projectRoot, branch, appPort, envLease: true }),
  );
}

const answering = (): Promise<boolean> => Promise.resolve(true);
const silent = (): Promise<boolean> => Promise.resolve(false);

/** A pid seam: the named process works in `cwd`, or does not exist (null). */
function cwdOf(cwd: string | null): (pid: number) => string | null {
  return () => cwd;
}

function options(
  env: NodeJS.ProcessEnv,
  answer = silent,
  processCwd: (pid: number) => string | null = () => null,
) {
  return { root, env, registryDir: registry, answers: answer, cwdOf: processCwd };
}

/** The refusal text of a run that must not resolve. */
async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the run to refuse');
}

describe('resolveE2eApp precedence', () => {
  it('prefers an explicit E2E_APP_URL over APP_URL, the lease and CI', () => {
    writeManifest(SIBLING);

    const resolved = resolveE2eApp({
      root,
      env: { CI: '1', E2E_APP_URL: LEASED, APP_URL: SIBLING },
    });

    expect(resolved).toEqual({ url: LEASED, source: 'E2E_APP_URL' });
  });

  it('prefers APP_URL over the recorded lease', () => {
    writeManifest(SIBLING);

    expect(resolveE2eApp({ root, env: { APP_URL: LEASED } })).toEqual({
      url: LEASED,
      source: 'APP_URL',
    });
  });

  it('reads the URL .dev/env.json records when no environment names one', () => {
    writeManifest(LEASED);

    expect(resolveE2eApp({ root, env: {} })).toEqual({ url: LEASED, source: '.dev/env.json' });
  });

  it.each(['E2E_APP_URL', 'APP_URL'])('treats an empty %s as not set', (key) => {
    writeManifest(LEASED);

    expect(resolveE2eApp({ root, env: { [key]: '' } })).toEqual({
      url: LEASED,
      source: '.dev/env.json',
    });
  });

  it('falls back to localhost:3000 in CI, which serves there', () => {
    expect(resolveE2eApp({ root, env: { CI: '1' } })).toEqual({
      url: 'http://localhost:3000',
      source: 'ci-default',
    });
  });

  it('still lets APP_URL win in CI', () => {
    expect(resolveE2eApp({ root, env: { CI: '1', APP_URL: LEASED } })).toEqual({
      url: LEASED,
      source: 'APP_URL',
    });
  });

  it('returns null outside CI when nothing names an app', () => {
    expect(resolveE2eApp({ root, env: {} })).toBeNull();
  });

  it('reads a malformed manifest as nothing recorded', () => {
    mkdirSync(join(root, '.dev'), { recursive: true });
    writeFileSync(join(root, '.dev', 'env.json'), '{ not json');

    expect(resolveE2eApp({ root, env: {} })).toBeNull();
    expect(resolveE2eApp({ root, env: { CI: '1' } })?.source).toBe('ci-default');
  });

  it('ignores a manifest without a usable app URL', () => {
    mkdirSync(join(root, '.dev'), { recursive: true });
    writeFileSync(
      join(root, '.dev', 'env.json'),
      JSON.stringify({ checkout: { worktree: root }, app: { url: 'not-a-url' } }),
    );

    expect(resolveE2eApp({ root, env: {} })).toBeNull();
  });
});

describe('assertE2eAppTarget', () => {
  it('refuses outside CI with the env:ensure instruction when nothing names an app', async () => {
    await expect(assertE2eAppTarget(options({}))).rejects.toThrow(
      /bun run env:ensure --profile e2e/,
    );
    await expect(assertE2eAppTarget(options({}))).rejects.toThrow(/cannot tell which app to test/);
  });

  it('accepts an answering port this checkout leases', async () => {
    writeManifest(LEASED);
    writeLease(root, 3001);

    await expect(assertE2eAppTarget(options({}, answering))).resolves.toMatchObject({
      url: LEASED,
      verified: 'this-checkout-lease',
    });
  });

  it('accepts the manifest alone while its recorded server is alive', async () => {
    writeManifest(LEASED, { pid: process.pid });

    await expect(
      assertE2eAppTarget(options({}, answering, cwdOf(join(root, 'apps', 'web')))),
    ).resolves.toMatchObject({
      verified: 'this-checkout-lease',
    });
  });

  it('refuses a stale manifest whose server is gone', async () => {
    writeManifest(LEASED, { serving: false, pid: null });

    const run = assertE2eAppTarget(options({}, answering, cwdOf(null)));

    await expect(run).rejects.toThrow(/something answers on port 3001/);
    await expect(run).rejects.toThrow(/records that URL, but no live process of this checkout/);
    await expect(run).rejects.toThrow(/bun run env:ensure --profile e2e/);
  });

  it('refuses a manifest whose live pid belongs to another checkout', async () => {
    writeManifest(LEASED, { pid: process.pid });

    const run = assertE2eAppTarget(options({}, answering, cwdOf(join(tmp, 'sibling-checkout'))));

    await expect(run).rejects.toThrow(/no checkout in the registry claims it/);
  });

  it('accepts this checkout’s registry lease even with a stale manifest', async () => {
    writeManifest(SIBLING, { serving: false, pid: null });
    writeLease(root, 3001);

    await expect(
      assertE2eAppTarget(options({ APP_URL: LEASED }, answering)),
    ).resolves.toMatchObject({ verified: 'this-checkout-lease' });
  });

  it('refuses a port leased to another checkout and names it', async () => {
    writeManifest(SIBLING);
    writeLease('/workspaces/sibling-checkout', 3000, 'feat/sibling');

    const run = assertE2eAppTarget(options({}, answering));

    await expect(run).rejects.toThrow(/refusing to test http:\/\/localhost:3000/);
    await expect(run).rejects.toThrow(/\/workspaces\/sibling-checkout \(branch feat\/sibling\)/);
    await expect(run).rejects.toThrow(/not to this checkout/);
  });

  it('refuses another checkout’s lease even when nothing answers there', async () => {
    writeLease('/workspaces/sibling-checkout', 3000, 'feat/sibling');

    const run = assertE2eAppTarget(options({ APP_URL: SIBLING }, silent));

    await expect(run).rejects.toThrow(/nothing answers on port 3000/);
    await expect(run).rejects.toThrow(/leased to \/workspaces\/sibling-checkout/);
  });

  it('lets the registry’s live lease win over a stale manifest that claims the port', async () => {
    writeManifest(LEASED);
    writeLease('/workspaces/sibling-checkout', 3001, 'feat/sibling');

    await expect(assertE2eAppTarget(options({}, answering))).rejects.toThrow(
      /leased to \/workspaces\/sibling-checkout/,
    );
  });

  it('refuses an answering port no checkout claims', async () => {
    await expect(assertE2eAppTarget(options({ APP_URL: SIBLING }, answering))).rejects.toThrow(
      /no checkout in the registry claims it/,
    );
  });

  it('names the default port instead of a null when a URL carries none', async () => {
    const silentMessage = await refusal(
      assertE2eAppTarget(options({ APP_URL: 'http://localhost' }, silent)),
    );
    expect(silentMessage).toMatch(/nothing answers on the default port/);

    const answeringMessage = await refusal(
      assertE2eAppTarget(options({ APP_URL: 'http://localhost' }, answering)),
    );
    expect(answeringMessage).toMatch(/something answers on the default port/);

    expect(`${silentMessage}\n${answeringMessage}`).not.toMatch(/port null/);
  });

  it('refuses a silent port this checkout does not lease', async () => {
    const message = await refusal(assertE2eAppTarget(options({ APP_URL: SIBLING }, silent)));

    expect(message).toMatch(/nothing answers on port 3000/);
    expect(message).toMatch(/Playwright starts no app server/);
  });

  it('refuses a silent leased port and names the command that starts the app', async () => {
    writeManifest(LEASED);
    writeLease(root, 3001);

    const message = await refusal(assertE2eAppTarget(options({}, silent)));

    expect(message).toMatch(/nothing answers on port 3001/);
    expect(message).toMatch(/Port 3001 is this checkout's lease/);
    expect(message).toMatch(/bun run env:ensure --profile e2e/);
    expect(message).not.toMatch(/env:serve/);
  });

  it('refuses a local explicit E2E_APP_URL that nothing answers on', async () => {
    const message = await refusal(
      assertE2eAppTarget(options({ E2E_APP_URL: 'http://localhost:3999' }, silent)),
    );

    expect(message).toMatch(/refusing to test http:\/\/localhost:3999/);
    expect(message).toMatch(/nothing answers on port 3999/);
    expect(message).toMatch(/bun run env:ensure --profile e2e/);
    expect(message).toMatch(/That app must already answer/);

    await expect(
      assertE2eAppTarget(options({ E2E_APP_URL: 'http://localhost:3999' }, answering)),
    ).resolves.toMatchObject({ verified: 'explicit' });
  });

  it('refuses a silent local explicit URL on another checkout’s leased port', async () => {
    writeLease('/workspaces/sibling-checkout', 3000, 'feat/sibling');

    const message = await refusal(assertE2eAppTarget(options({ E2E_APP_URL: SIBLING }, silent)));

    expect(message).toMatch(/nothing answers on port 3000/);
    expect(message).toMatch(/leased to \/workspaces\/sibling-checkout/);
  });

  it('trusts an explicit E2E_APP_URL but reports the checkout that leases the port', async () => {
    writeLease('/workspaces/sibling-checkout', 3000, 'feat/sibling');

    await expect(
      assertE2eAppTarget(options({ E2E_APP_URL: SIBLING }, answering)),
    ).resolves.toMatchObject({
      url: SIBLING,
      verified: 'explicit',
      owner: { projectRoot: '/workspaces/sibling-checkout' },
    });
  });

  it('trusts a remote app that answers', async () => {
    await expect(
      assertE2eAppTarget(options({ E2E_APP_URL: 'https://staging.example.com' }, answering)),
    ).resolves.toMatchObject({ verified: 'remote' });
  });

  it('refuses a remote app that does not answer', async () => {
    const run = assertE2eAppTarget(options({ E2E_APP_URL: 'https://staging.example.com' }, silent));

    await expect(run).rejects.toThrow(/nothing answers there/);
    await expect(run).rejects.toThrow(/Playwright starts no app server/);
  });

  it('rejects an explicit URL that is not http(s)', async () => {
    await expect(
      assertE2eAppTarget(options({ E2E_APP_URL: 'not-a-url' }, answering)),
    ).rejects.toThrow(/is not an http\(s\) URL/);
  });

  it('skips the lease check in CI, where it starts its own server on 3000', async () => {
    writeLease('/workspaces/sibling-checkout', 3000, 'feat/sibling');

    await expect(
      assertE2eAppTarget(options({ CI: '1', APP_URL: SIBLING }, answering)),
    ).resolves.toMatchObject({ url: SIBLING, verified: 'ci' });
  });
});

describe('requireE2eAppUrl', () => {
  it('returns the URL the project resolved', () => {
    expect(requireE2eAppUrl(LEASED)).toBe(LEASED);
  });

  it('refuses instead of falling back to a hardcoded port', () => {
    expect(() => requireE2eAppUrl(undefined)).toThrow(/no baseURL/);
    expect(() => requireE2eAppUrl('')).toThrow(/E2E_APP_URL/);
  });
});
