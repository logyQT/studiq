/**
 * Published-text guard: fails text that points at a machine the reader cannot open.
 *
 * A pull-request title, a body, a review or an issue is read on GitHub, where
 * `/workspaces/…`, `/home/…` and `~/…` exist for nobody. The rule lives in
 * AGENTS.md. `scripts/pr` calls this script for a pull request, and
 * `.github/workflows/pr-text.yml` calls it for a title or body edited on GitHub.
 *
 * Only an absolute location counts. A repo-relative name such as `.dev/env.json`
 * is documented vocabulary that every checkout writes, so it stays clean; an
 * absolute path is the signal.
 *
 * A host is not a path. `reproduced on localhost:3000` is a claim the reader
 * cannot check, but `curl localhost:3000/api/v1/me` is a command they run on
 * their own stack. A host inside code, fenced or inline, is a command. A path
 * inside code is still this machine's, so the path check covers it.
 *
 * Usage:
 *   bun scripts/check-public-text.ts [--title <text>] [--file <path>] [--stdin]
 *   bun scripts/check-public-text.ts --commits <rev-range>
 *
 * Sources combine, so one call checks everything `gh pr create` will publish.
 * Exit 0 clean, 1 findings, 2 bad usage. A marker
 * `<!-- allow-local-paths: <reason> -->` keeps its own line and, when it stands
 * alone, the paragraph under it; the reason is required.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The lookbehind keeps a path inside a URL (`https://example.com/tmp/x`) clean
// without a hand-written list of separators, so `Evidence=/workspaces/x` and a
// table cell `| /workspaces/x |` both match.
const MACHINE_PATH =
  /(?<![\w/])(?:\/workspaces(?=\/|\b)|\/home\/[^/\s]+(?=\/|\b)|\/Users\/[^/\s]+(?=\/|\b)|\/tmp(?=\/|\b)|~\/|file:\/\/)[^\s`"'<>|),;]*/g;
const LOCAL_HOST = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?\b/;
const INLINE_CODE = /`[^`]*`/g;
// A marker takes any reason except none, and except the placeholder the help
// text carries, so pasting this file's own usage cannot waive a document.
const MARKER = /<!--\s*allow-local-paths:\s*(.*?)\s*-->/g;
const FENCE = /^\s*(?:```|~~~)/;

type Hit = { source: string; line: number; text: string };

function usage(reason: string): never {
  console.error(`✖ ${reason}`);
  console.error(
    'Usage: bun scripts/check-public-text.ts [--title <text>] [--file <path>] [--stdin]\n' +
      '       bun scripts/check-public-text.ts --commits <range>',
  );
  process.exit(2);
}

/** The reason in a marker on this line, or null when no marker on it counts. */
function markerReason(line: string): string | null {
  for (const match of line.matchAll(MARKER)) {
    const reason = (match[1] ?? '').trim();
    if (reason !== '' && reason !== '<reason>') return reason;
  }
  return null;
}

/** Line indexes a marker waives: its own line, and the paragraph under a lone marker. */
function waived(lines: string[]): Set<number> {
  const allowed = new Set<number>();
  let fenced = false;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    // A marker inside a fenced example quotes the rule; it waives nothing.
    if (fenced) continue;
    if (markerReason(line) === null) continue;
    allowed.add(index);
    if (!(line.trim().startsWith('<!--') && line.trim().endsWith('-->'))) continue;
    for (let next = index + 1; next < lines.length && (lines[next] ?? '').trim() !== ''; next++) {
      allowed.add(next);
    }
  }
  return allowed;
}

/** True when a URL scheme opens before the position, where a path is not this machine's. */
function inUrl(line: string, index: number): boolean {
  let offset = 0;
  for (const part of line.split(/(\s+)/)) {
    if (index >= offset && index < offset + part.length) {
      const scheme = /([a-z][a-z0-9+.-]*):\/\//i.exec(part.slice(0, index - offset));
      return scheme !== null && scheme[1]?.toLowerCase() !== 'file';
    }
    offset += part.length;
  }
  return false;
}

/** The first path match that is not part of a URL. */
function firstPath(line: string): string | undefined {
  for (const match of line.matchAll(MACHINE_PATH)) {
    if (!inUrl(line, match.index)) return match[0];
  }
  return undefined;
}

function scan(source: string, text: string): Hit[] {
  const lines = text.split('\n');
  const allowed = waived(lines);
  const hits: Hit[] = [];
  let fenced = false;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (allowed.has(index)) continue;
    const path = firstPath(line);
    const host = fenced ? undefined : LOCAL_HOST.exec(line.replace(INLINE_CODE, ''))?.[0];
    const found = path ?? host;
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

/**
 * The text `gh pr create --fill` publishes. One commit: its whole message is the
 * title and the body. More than one: the title comes from the branch name and
 * the body lists the subjects only, unless `--fill-verbose` adds the bodies.
 */
function commits(range: string): Hit[] {
  let shas: string[];
  try {
    shas = execFileSync('git', ['rev-list', range], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    return usage(`Cannot list the commits of '${range}'.`);
  }
  const read = (format: string, sha: string) =>
    execFileSync('git', ['show', '-s', `--format=${format}`, sha], { encoding: 'utf8' });
  return shas.flatMap((sha) => {
    const source = `commit ${sha.slice(0, 7)}`;
    return scan(source, read(shas.length === 1 ? '%B' : '%s', sha));
  });
}

const args = process.argv.slice(2);
const FLAGS = new Set(['--stdin', '--file', '--title', '--commits']);
const sources: (() => Hit[])[] = [];
for (let index = 0; index < args.length; index++) {
  const flag = args[index];
  if (flag === '--stdin') {
    sources.push(() => scan('stdin', readFileSync(0, 'utf8')));
    continue;
  }
  const value = args[index + 1];
  if (flag !== '--file' && flag !== '--title' && flag !== '--commits') {
    usage(`Unknown argument '${flag ?? ''}'.`);
  }
  // A missing value must not swallow the next flag as its text.
  if (value === undefined || (value === '' && flag !== '--title') || FLAGS.has(value)) {
    usage(`'${flag}' needs a value.`);
  }
  if (flag === '--file') sources.push(() => scan(value, readSource(value)));
  else if (flag === '--title') sources.push(() => scan('title', value));
  else sources.push(() => commits(value));
  index++;
}
if (sources.length === 0) usage('Give a source to check.');

const hits = sources.flatMap((source) => source());
if (hits.length > 0) {
  console.error(
    `✖ ${hits.length} ${hits.length === 1 ? 'line points' : 'lines point'} at a machine the reader cannot open.`,
  );
  for (const hit of hits) console.error(`  ${hit.source}:${hit.line}: ${hit.text}`);
  console.error(
    '\nCite a commit SHA, a CI run URL or an uploaded attachment instead. To keep a\n' +
      'line on purpose, add <!-- allow-local-paths: <reason> --> above it, outside a\n' +
      'fenced block; a blank line starts the next paragraph.',
  );
  process.exit(1);
}
