import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertE2eAppTarget, resolveE2eApp } from '#test/helpers/e2e-app-url';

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

function writeManifest(appUrl: string, worktree = root): void {
  mkdirSync(join(root, '.dev'), { recursive: true });
  writeFileSync(
    join(root, '.dev', 'env.json'),
    JSON.stringify({
      schema: 1,
      checkout: { worktree, branch: 'fix/e2e-app-url', commit: 'abc1234', primary: false },
      app: { url: appUrl, port: Number(new URL(appUrl).port), serving: true, pid: 4242 },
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

function options(env: NodeJS.ProcessEnv, answer = silent) {
  return { root, env, registryDir: registry, answers: answer };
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

  it('reads the lease .dev/env.json records when no environment names one', () => {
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

  it('reads a malformed lease file as no lease', () => {
    mkdirSync(join(root, '.dev'), { recursive: true });
    writeFileSync(join(root, '.dev', 'env.json'), '{ not json');

    expect(resolveE2eApp({ root, env: {} })).toBeNull();
    expect(resolveE2eApp({ root, env: { CI: '1' } })?.source).toBe('ci-default');
  });

  it('ignores a lease file without a usable app URL', () => {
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
      /bun run env:ensure --profile qa/,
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

  it('accepts the lease file alone when the registry has no entry', async () => {
    writeManifest(LEASED);

    await expect(assertE2eAppTarget(options({}, answering))).resolves.toMatchObject({
      verified: 'this-checkout-lease',
    });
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

    await expect(assertE2eAppTarget(options({ APP_URL: SIBLING }, silent))).rejects.toThrow(
      /Playwright would start a server on a port this checkout does not own/,
    );
  });

  it('lets the registry’s live lease win over a stale lease file that claims the port', async () => {
    writeManifest(LEASED);
    writeLease('/workspaces/sibling-checkout', 3001, 'feat/sibling');

    await expect(assertE2eAppTarget(options({}, answering))).rejects.toThrow(
      /leased to \/workspaces\/sibling-checkout/,
    );
  });

  it('refuses an answering port no checkout claims', async () => {
    await expect(assertE2eAppTarget(options({ APP_URL: SIBLING }, answering))).rejects.toThrow(
      /no checkout in the registry claims that port/,
    );
  });

  it("refuses to start a server on a port that is not this checkout's lease", async () => {
    await expect(assertE2eAppTarget(options({ APP_URL: SIBLING }, silent))).rejects.toThrow(
      /not this checkout's lease and nothing answers there/,
    );
  });

  it('accepts a silent leased port: Playwright may start the server there', async () => {
    writeManifest(LEASED);
    writeLease(root, 3001);

    await expect(assertE2eAppTarget(options({}, silent))).resolves.toMatchObject({
      verified: 'this-checkout-lease',
    });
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

  it('trusts an explicit remote app that answers', async () => {
    await expect(
      assertE2eAppTarget(options({ E2E_APP_URL: 'https://staging.example.com' }, answering)),
    ).resolves.toMatchObject({ verified: 'explicit' });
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
