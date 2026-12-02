/**
 * Published-text guard: fails text that points at a machine the reader cannot open.
 *
 * A pull-request body, a review or an issue is read on GitHub, where
 * `/workspaces/…`, `.dev/…` and `~/…` exist for nobody. The rule lives in
 * AGENTS.md. `scripts/pr` calls this script for a pull-request body, and
 * `.github/workflows/pr-text.yml` calls it for a body edited on GitHub.
 *
 * A host is not a path. `reproduced on localhost:3000` is a claim the reader
 * cannot check, but `curl localhost:3000/api/v1/me` is a command they run on
 * their own stack. The host check skips fenced code; the path check does not,
 * because a path in a command is still this machine's.
 *
 * Usage:
 *   bun scripts/check-public-text.ts --file <path>
 *   bun scripts/check-public-text.ts --stdin
 *   bun scripts/check-public-text.ts --commits <rev-range>
 *
 * Exit 0 clean, 1 findings, 2 bad usage. To keep a line on purpose, add
 * `<!-- allow-local-paths: <reason> -->` to the text.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The leading boundary keeps a URL such as `https://example.com/tmp/x` clean.
const MACHINE_PATH =
  /(?:^|[\s(`"'><[])(\/workspaces\/?|\/home\/[^/\s]+\/|\/Users\/[^/\s]+\/|\/tmp\/?|~\/|file:\/\/|\.dev\/|\.tmp\/)/;
const LOCAL_HOST = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?\b/;
const ALLOW = /<!--\s*allow-local-paths:\s*\S/;

type Hit = { source: string; line: number; text: string };

function usage(reason: string): never {
  console.error(`✖ ${reason}`);
  console.error(
    'Usage: bun scripts/check-public-text.ts --file <path> | --stdin | --commits <range>',
  );
  process.exit(2);
}

function scan(source: string, text: string): Hit[] {
  if (ALLOW.test(text)) return [];
  const hits: Hit[] = [];
  let fenced = false;
  for (const [index, line] of text.split('\n').entries()) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    const found = MACHINE_PATH.exec(line)?.[1] ?? (fenced ? undefined : LOCAL_HOST.exec(line)?.[0]);
    if (found) hits.push({ source, line: index + 1, text: found });
  }
  return hits;
}

function readSource(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return usage(`Cannot read '${path}'.`);
  }
}

/** The text `gh pr create --fill` takes from the commits of the branch. */
function commits(range: string): Hit[] {
  let shas: string[];
  try {
    shas = execFileSync('git', ['rev-list', range], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    return usage(`Cannot list the commits of '${range}'.`);
  }
  return shas.flatMap((sha) =>
    scan(
      `commit ${sha.slice(0, 7)}`,
      execFileSync('git', ['show', '-s', '--format=%B', sha], { encoding: 'utf8' }),
    ),
  );
}

const args = process.argv.slice(2);
const flag = args[0] ?? '';
const value = args[1] ?? '';

let hits: Hit[];
if (flag === '--stdin' && args.length === 1) {
  hits = scan('stdin', readFileSync(0, 'utf8'));
} else if (flag === '--file' && args.length === 2) {
  hits = scan(value, readSource(value));
} else if (flag === '--commits' && args.length === 2) {
  hits = commits(value);
} else {
  usage(args.length === 0 ? 'Give a source to check.' : `Unknown argument '${args.join(' ')}'.`);
}

if (hits.length > 0) {
  console.error(`✖ ${hits.length} line(s) point at a machine the reader cannot open.`);
  for (const hit of hits) console.error(`  ${hit.source}:${hit.line}: ${hit.text}`);
  console.error(
    '\nCite a commit SHA, a CI run URL or an uploaded attachment instead. To keep a\n' +
      'line on purpose, add <!-- allow-local-paths: <reason> --> to the text.',
  );
  process.exit(1);
}
