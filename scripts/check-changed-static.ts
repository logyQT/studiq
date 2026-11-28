#!/usr/bin/env bun
/**
 * Static checks for the file types no other gate reads: shell scripts
 * (shellcheck), GitHub workflows (actionlint, which also shellchecks their
 * `run:` blocks) and migrations (squawk, configured by `.squawk.toml`).
 *
 * Scope is the branch's own change, not the whole tree. `main` already holds
 * findings these tools report, and an edit to an old file must not inherit
 * them. The changed set is the merge-base diff against the working tree plus
 * untracked files, so a local uncommitted edit is checked too.
 *
 * Tools are pinned here with the release asset's SHA-256 and installed on first
 * use into `.dev/tools` (`STUDIQ_TOOL_CACHE` overrides the directory). A bump
 * changes the version, the URL and the hash together; docs/ci.md lists them.
 *
 * Usage:
 *   bun scripts/check-changed-static.ts                # vs origin/main
 *   bun scripts/check-changed-static.ts --ref HEAD     # uncommitted work
 *
 * Exit: 0 clean, 1 findings, 2 bad usage or a tool that could not run.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Target = 'shellcheck' | 'actionlint' | 'squawk';

interface ToolSpec {
  version: string;
  /** How the release asset is packed; a raw binary needs no extraction. */
  archive: 'tar.gz' | 'raw';
  /** The executable, relative to the tool's install directory. */
  binary: string;
  /** Published asset and SHA-256 for one `${platform}-${arch}` key. */
  assets: Record<string, { file: string; sha256: string }>;
  url: (file: string) => string;
  args: (files: string[]) => string[];
}

const SHELLCHECK_VERSION = '0.11.0';
const ACTIONLINT_VERSION = '1.7.12';
const SQUAWK_VERSION = '2.74.0';

const TOOLS: Record<Target, ToolSpec> = {
  shellcheck: {
    version: SHELLCHECK_VERSION,
    archive: 'tar.gz',
    binary: `shellcheck-v${SHELLCHECK_VERSION}/shellcheck`,
    assets: {
      'linux-x64': {
        file: `shellcheck-v${SHELLCHECK_VERSION}.linux.x86_64.tar.gz`,
        sha256: 'b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6',
      },
      'linux-arm64': {
        file: `shellcheck-v${SHELLCHECK_VERSION}.linux.aarch64.tar.gz`,
        sha256: '68a8133197a50beb8803f8d42f9908d1af1c5540d4bb05fdfca8c1fa47decefc',
      },
      'darwin-x64': {
        file: `shellcheck-v${SHELLCHECK_VERSION}.darwin.x86_64.tar.gz`,
        sha256: 'c2c15e08df0e8fbc374c335b230a7ee958c313fa5714817a59aa59f1aa594f51',
      },
      'darwin-arm64': {
        file: `shellcheck-v${SHELLCHECK_VERSION}.darwin.aarch64.tar.gz`,
        sha256: '339b930feb1ea764467013cc1f72d09cd6b869ebf1013296ba9055ab2ffbd26f',
      },
    },
    url: (file) =>
      `https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/${file}`,
    args: (files) => ['-f', 'gcc', '--', ...files],
  },
  actionlint: {
    version: ACTIONLINT_VERSION,
    archive: 'tar.gz',
    binary: 'actionlint',
    assets: {
      'linux-x64': {
        file: `actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz`,
        sha256: '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8',
      },
      'linux-arm64': {
        file: `actionlint_${ACTIONLINT_VERSION}_linux_arm64.tar.gz`,
        sha256: '325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6',
      },
      'darwin-x64': {
        file: `actionlint_${ACTIONLINT_VERSION}_darwin_amd64.tar.gz`,
        sha256: '5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644',
      },
      'darwin-arm64': {
        file: `actionlint_${ACTIONLINT_VERSION}_darwin_arm64.tar.gz`,
        sha256: 'aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f',
      },
    },
    url: (file) =>
      `https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/${file}`,
    args: (files) => [...files],
  },
  squawk: {
    version: SQUAWK_VERSION,
    archive: 'raw',
    binary: 'squawk',
    assets: {
      'linux-x64': {
        file: 'squawk-linux-x64',
        sha256: '62e2df12169cfdc77bb5f151261cdce419db9b72c49816d6fbcc421314bf1083',
      },
      'linux-arm64': {
        file: 'squawk-linux-arm64',
        sha256: '89aacf30e03ab578b4c750a111fbfc9eb9077ea5a485b22cc5d8f8be03aa815d',
      },
      'darwin-x64': {
        file: 'squawk-darwin-x64',
        sha256: '3f296928f6e33b1c0384fa5e34600b6e35f3f571d336b15e040dd50305d15fd7',
      },
      'darwin-arm64': {
        file: 'squawk-darwin-arm64',
        sha256: '026890261715b55cd5bbc591ce763b485d72fff5252a5bf2bd035b9f8ea54f09',
      },
    },
    url: (file) => `https://github.com/sbdchd/squawk/releases/download/v${SQUAWK_VERSION}/${file}`,
    args: (files) => ['--reporter', 'gcc', '--config', '.squawk.toml', '--', ...files],
  },
};

/**
 * A caller's git redirection would aim these commands at another checkout —
 * lefthook sets `GIT_DIR` in hooks — so the gate reads the repository it runs
 * in and drops the variables that point elsewhere.
 */
function gitEnv(): NodeJS.ProcessEnv {
  const redirected =
    /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/;
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (redirected.test(key)) delete env[key];
  }
  return env;
}

function git(args: string[], cwd: string): string {
  const result = spawnSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`);
  }
  return result.stdout;
}

/**
 * Every path the branch touches, relative to the merge base: commits, staged
 * and unstaged edits, and untracked files. A deleted path is not a file to
 * lint, so it is dropped here.
 */
export function changedPaths(ref: string, cwd: string): string[] {
  const mergeBase = git(['merge-base', ref, 'HEAD'], cwd).trim();
  const diffed = git(['diff', '--name-only', '-z', mergeBase, '--'], cwd).split('\0');
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], cwd).split('\0');
  const paths = new Set([...diffed, ...untracked].filter((path) => path.length > 0));
  return [...paths].filter((path) => existsSync(join(cwd, path))).sort();
}

/** The first line of a file, without reading a whole migration for it. */
function firstLine(path: string): string {
  const handle = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(256);
    const read = readSync(handle, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read).toString('utf8').split('\n').at(0) ?? '';
  } finally {
    closeSync(handle);
  }
}

/** A shell script by extension, or by the interpreter its shebang names. */
export function isShellScript(path: string, cwd: string): boolean {
  if (/\.(?:sh|bash)$/.test(path)) return true;
  return /^#!.*\b(?:ba|da|k|z)?sh\b/.test(firstLine(join(cwd, path)));
}

/** Which tool reads each changed path. A path no tool reads is left out. */
export function classify(paths: string[], cwd: string): Record<Target, string[]> {
  const targets: Record<Target, string[]> = { shellcheck: [], actionlint: [], squawk: [] };
  for (const path of paths) {
    if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) targets.actionlint.push(path);
    else if (/^supabase\/migrations\/[^/]+\.sql$/.test(path)) targets.squawk.push(path);
    else if (isShellScript(path, cwd)) targets.shellcheck.push(path);
  }
  return targets;
}

/** Where the pinned binary for one tool is, or will be after a download. */
export function toolBinaryPath(name: Target, cwd: string): string {
  const spec = TOOLS[name];
  const cache = process.env.STUDIQ_TOOL_CACHE ?? join(cwd, '.dev', 'tools');
  return join(cache, `${name}-${spec.version}`, spec.binary);
}

async function ensureTool(name: Target, cwd: string): Promise<string> {
  const spec = TOOLS[name];
  const binary = toolBinaryPath(name, cwd);
  if (existsSync(binary)) return binary;

  const dir = dirname(binary);
  const platform = `${process.platform}-${process.arch}`;
  const asset = spec.assets[platform];
  if (!asset) {
    throw new Error(`${name} ${spec.version} publishes no build for ${platform}`);
  }

  mkdirSync(dir, { recursive: true });
  const url = spec.url(asset.file);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed (${response.status}): ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  if (digest !== asset.sha256) {
    throw new Error(`checksum mismatch for ${url}: expected ${asset.sha256}, got ${digest}`);
  }

  if (spec.archive === 'raw') {
    await Bun.write(binary, bytes);
  } else {
    const archive = join(dir, 'download.tar.gz');
    await Bun.write(archive, bytes);
    const result = spawnSync('tar', ['-xzf', archive, '-C', dir], { encoding: 'utf8' });
    rmSync(archive, { force: true });
    if (result.status !== 0) {
      throw new Error(`could not unpack ${asset.file}: ${(result.stderr || '').trim()}`);
    }
  }
  if (!existsSync(binary)) throw new Error(`${asset.file} did not contain ${spec.binary}`);
  chmodSync(binary, 0o755);
  return binary;
}

function describe(targets: Record<Target, string[]>): string {
  const plural: Array<[Target, string]> = [
    ['shellcheck', 'shell file'],
    ['actionlint', 'workflow'],
    ['squawk', 'migration'],
  ];
  return plural
    .filter(([name]) => targets[name].length > 0)
    .map(
      ([name, noun]) => `${targets[name].length} ${noun}${targets[name].length === 1 ? '' : 's'}`,
    )
    .join(', ');
}

function usage(message?: string): never {
  if (message) console.error(`review:changed: ${message}`);
  console.error('review:changed: usage: check-changed-static.ts [--ref <git-ref>]');
  process.exit(2);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let ref = 'origin/main';
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--ref') usage(`unknown argument: ${argv[index]}`);
    ref = argv[index + 1] ?? '';
    index += 1;
    if (ref.length === 0 || ref.startsWith('--')) usage('--ref needs a git ref');
  }

  let cwd: string;
  try {
    cwd = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
  } catch (error) {
    console.error(`review:changed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  let targets: Record<Target, string[]>;
  try {
    targets = classify(changedPaths(ref, cwd), cwd);
  } catch (error) {
    console.error(`review:changed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  const summary = describe(targets);
  if (summary.length === 0) {
    console.log(`review:changed: no shell, workflow or migration change since ${ref}`);
    return;
  }
  console.log(`review:changed: ${summary} since ${ref}`);

  const failed: Target[] = [];
  for (const name of Object.keys(targets) as Target[]) {
    const files = targets[name];
    if (files.length === 0) continue;

    let binary: string;
    try {
      binary = await ensureTool(name, cwd);
    } catch (error) {
      console.error(`review:changed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }

    const args = TOOLS[name].args(files);
    if (name === 'actionlint') {
      // Inline `run:` blocks are shell too; actionlint needs the binary path.
      try {
        args.unshift(`-shellcheck=${await ensureTool('shellcheck', cwd)}`);
      } catch (error) {
        console.error(`review:changed: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
      }
    }

    console.log(`\n${name} ${TOOLS[name].version} (${files.length} file(s))`);
    const result = spawnSync(binary, args, { cwd, stdio: 'inherit' });
    if (result.status === 0) continue;
    if (result.status === 1) {
      failed.push(name);
      continue;
    }
    console.error(`review:changed: ${name} could not run (exit ${result.status ?? 'signal'})`);
    process.exit(2);
  }

  if (failed.length > 0) {
    console.error(`\nreview:changed: ${failed.join(', ')} reported findings above`);
    process.exit(1);
  }
  console.log('\nreview:changed: clean');
}

if (import.meta.main) {
  await main();
}
