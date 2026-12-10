/**
 * Mutation gate — break one thing on purpose, run one named test, revert.
 *
 * The method lives in `.agents/skills/mutation-gate/SKILL.md`; this file is the
 * part a human should not be trusted to redo by hand. Two harnesses in the
 * ADR-0014 arc classified `vitest run -t "<title>"` with a title that matched
 * nothing as "mutant survived": that run exits 0 and reports the test as
 * *skipped*, so the harness was decoration. This one classifies on
 * `numPassedTests + numFailedTests` and reports zero executed as `ERROR`.
 *
 * The proof is only worth as much as the revert, so the tool refuses to start
 * on a dirty tree, refuses to mutate a test, refuses a file git cannot restore
 * (untracked or ignored — no pre-image), and proves each revert with the
 * checkout's exit code *and* a diff, not with `git status` alone (which cannot
 * see an ignored file).
 *
 * A `KILLED` is re-checked: the test is run again without the mutation, and a
 * red re-run is `ERROR` / "flake suspected". That catches a test that is red
 * without the mutation; a **periodic** flake (green and red alternating) can
 * still read as a kill, so a kill that does not reproduce is not proof.
 *
 * An error is never proof: a missing dependency, a timeout or a broken harness
 * is `ERROR`, never `SURVIVED` and never `KILLED`.
 *
 * Usage:
 *   bun scripts/mutate.ts --file <path> --find <exact text> --replace <text> \
 *                         --test <test file> (--name "<exact title>" | --name-regex <pattern>) \
 *                         [--all] [--json] [--keep] [--fail-on-survived]
 *   bun scripts/mutate.ts --spec <mutations.json> [--json] [--fail-on-survived]
 *
 * `--name` is the test's exact title. vitest treats `-t` as a regex, so the
 * title is escaped and anchored before it reaches vitest: a title with
 * parentheses, brackets or `+` is a literal. vitest matches `-t` against the
 * full name, so the filter is `^(?:.* > )?<title>$`: `--name` matches the title
 * itself or a full name whose trailing segment is that title (`suite > title`).
 * Two tests with the same title in different suites both match — the tool
 * reports `matched N tests` and the caller disambiguates with the full name.
 * `--name-regex` passes a raw `-t` pattern through unchanged, for a family of
 * titles; pass exactly one of the two.
 *
 * `--spec` reads a JSON array of
 * `{ "file", "find", "replace", "test", "name" | "nameRegex", "all"? }` — one
 * PR's mutation table, reproducible from the body. A row's `name` is the exact
 * title; `nameRegex` is the pattern escape hatch. The spec file must be
 * committed, git-ignored, or outside the worktree: a dirty tree is refused, by
 * design. A row that comes back `ERROR` does not stop the table (its value is
 * the whole table); a row whose `--find` is malformed does, because the table is
 * wrong.
 *
 * `--fail-on-survived` makes a survivor exit 1. `ERROR` already does, and
 * `KILLED` never fails, so the flag cannot turn a broken test into a pass.
 *
 * `--json` writes one NDJSON line per mutation on stdout and nothing else:
 *   {"file":"…","find":"…","test":"…","title":"…","outcome":"KILLED|SURVIVED|ERROR","executed":<n>,"detail":"…"}
 *
 * Exit: 0 = no ERROR (and no SURVIVED with --fail-on-survived), 1 = at least
 * one ERROR or SURVIVED, 2 = usage/precondition failure.
 *
 * `scripts/mutate-diff.ts` runs its table through `planMutation`/`runMutation`,
 * so one file holds the mutation implementation.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseFlags } from './lib/flags';
import { exactTitleFilter } from './lib/test-title-filter';

/**
 * The worktree as the caller sees it now, not at import time: the diff runner
 * changes directory to the worktree root after it imports this module.
 */
function cwd(): string {
  return process.cwd();
}

/** One hung mutation must not hang a review; the diff runner passes a lower budget. */
export const RUN_TIMEOUT_MS = 180_000;
const DETAIL_LIMIT = 240;

export type Outcome = 'KILLED' | 'SURVIVED' | 'ERROR';
export interface Counts {
  KILLED: number;
  SURVIVED: number;
  ERROR: number;
}

/** How the one named test is selected: its exact title, or a raw `-t` pattern. */
export type Selector = { exact: string } | { regex: string };

/**
 * The CLI names one test by title; the diff runner runs every covering file in
 * one invocation, so a `SURVIVED` means all of them passed.
 */
export type TestSelection =
  { kind: 'title'; title: string; filter: string } | { kind: 'files'; files: string[] };

export interface PlannedMutation {
  file: string;
  find: string;
  replace: string;
  test: string;
  all: boolean;
}

export interface Mutation extends PlannedMutation {
  selector: Selector;
}

export interface Report {
  file: string;
  find: string;
  test: string;
  title: string;
  outcome: Outcome;
  executed: number;
  detail: string;
}

export interface MutationResult {
  report: Report;
  reverted: boolean;
}

export interface RunOptions {
  keep?: boolean;
  /** Wall-clock budget for one vitest run. */
  timeoutMs?: number;
}

/** The subset of vitest's JSON reporter this tool trusts. */
interface VitestReport {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  numTodoTests: number;
  testResults: Array<{
    message: string;
    assertionResults: Array<{ fullName: string; status: string; failureMessages: string[] }>;
  }>;
}

export interface RunResult {
  report: VitestReport | null;
  executed: number;
  failed: number;
  skipped: number;
  total: number;
  /** First line of the first failure, so a kill can be checked for its reason. */
  failure: string | null;
  /** Why there is no usable report, when that is the case. */
  note: string;
}

const HELP = `mutate — break one line, run one named test, revert

  bun scripts/mutate.ts --file <path> --find <exact text> --replace <text> \\
                        --test <test file> (--name "<exact title>" | --name-regex <pattern>) \\
                        [--all] [--json] [--keep] [--fail-on-survived]
  bun scripts/mutate.ts --spec <mutations.json> [--json] [--fail-on-survived]

  --find must match exactly once in the file, or pass --all.
  --name is the test title: regex metacharacters are literal. It matches the
  title itself or a full name whose trailing segment is that title (suite >
  title). Two tests with the same title in different suites report "matched N
  tests" — pass the full name to disambiguate. --name-regex is a raw vitest -t
  pattern. Pass exactly one of the two.
  The mutated file must be tracked by git: a mutation needs a pre-image to revert.
  After a KILLED the test is re-run unmutated; a red re-run is ERROR (a flake).
  In --spec mode a row that comes back ERROR does not stop the table.
  --fail-on-survived exits 1 when any row survived: the caller asked for a
  proof, and a test that cannot fail is not one.
  Exit: 0 = no ERROR, 1 = at least one ERROR or SURVIVED, 2 = usage/precondition.
`;

/** The CLI's parsed state, set by `main` so an import cannot parse a host's argv. */
let flags: { values: Map<string, string>; boolean: Set<string> } = {
  values: new Map(),
  boolean: new Set(),
};
let json = false;
let failOnSurvived = false;

/** Progress goes to stdout normally, and to stderr in `--json` mode so stdout stays NDJSON. */
function say(line: string): void {
  (json ? process.stderr : process.stdout).write(`${line}\n`);
}

function usage(message: string): never {
  process.stderr.write(`mutate: ${message}\n`);
  process.exit(2);
}

function required(name: string): string {
  const value = flags.values.get(name);
  if (value === undefined || value === '') usage(`${name} is required`);
  return value;
}

/** The vitest `-t` filter: an escaped, anchored title, or a raw pattern. */
function selectorFilter(selector: Selector): string {
  return 'exact' in selector ? exactTitleFilter(selector.exact) : selector.regex;
}

/** What a report calls the selector; for a pattern, the pattern itself. */
function selectorTitle(selector: Selector): string {
  return 'exact' in selector ? selector.exact : selector.regex;
}

/** `--name` (exact title) and `--name-regex` (raw pattern) are mutually exclusive. */
function selectorFromFlags(): Selector {
  const exact = flags.values.get('--name');
  const regex = flags.values.get('--name-regex');
  if (exact !== undefined && regex !== undefined) {
    usage('--name and --name-regex are mutually exclusive: pass exactly one');
  }
  if (exact !== undefined) {
    if (exact === '') usage('--name is required');
    return { exact };
  }
  if (regex !== undefined) {
    if (regex === '') usage('--name-regex is required');
    return { regex };
  }
  usage('pass --name "<exact title>" or --name-regex <pattern>');
}

function git(args: string[]): { code: number; out: string; err: string } {
  const result = Bun.spawnSync({
    cmd: ['git', ...args],
    cwd: cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode ?? 1,
    out: result.stdout.toString().trim(),
    err: result.stderr.toString().trim(),
  };
}

/** `git status --porcelain`, one entry per line, or the reason git cannot answer. */
function status(): string {
  const result = git(['status', '--porcelain']);
  if (result.code !== 0) usage(`not a git worktree (${result.err || 'git status failed'})`);
  return result.out;
}

function requireClean(stage: string): void {
  const dirty = status();
  if (dirty === '') return;
  usage(
    `the worktree is not clean ${stage} — the method depends on an exact revert.\n${dirty}\n` +
      'Commit, stash or restore these paths, then re-run.',
  );
}

export function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function vitestBin(): string {
  let dir = cwd();
  for (;;) {
    const candidate = join(dir, 'node_modules', '.bin', 'vitest');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) usage('cannot find node_modules/.bin/vitest — run `bun install`');
    dir = parent;
  }
}

function firstLine(text: string): string {
  const line = text.split('\n')[0]?.trim() ?? '';
  return line.length > DETAIL_LIMIT ? `${line.slice(0, DETAIL_LIMIT)}…` : line;
}

function runTest(
  bin: string,
  files: readonly string[],
  selection: TestSelection,
  timeoutMs: number,
): RunResult {
  const dir = mkdtempSync(join(tmpdir(), 'studiq-mutate-'));
  const out = join(dir, 'vitest.json');
  // A file selection runs every test in every file; there is no title to filter on.
  const filter = selection.kind === 'title' ? ['-t', selection.filter] : [];
  try {
    const result = Bun.spawnSync({
      cmd: [bin, 'run', ...files, ...filter, '--reporter=json', `--outputFile=${out}`],
      cwd: cwd(),
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    const empty: RunResult = {
      report: null,
      executed: 0,
      failed: 0,
      skipped: 0,
      total: 0,
      failure: null,
      note: '',
    };
    if (!existsSync(out)) {
      const stderr = result.stderr.toString().trim();
      const timedOut = result.exitCode === null;
      return {
        ...empty,
        note: timedOut
          ? `vitest did not finish within ${timeoutMs}ms`
          : `vitest wrote no JSON report (exit ${result.exitCode ?? 'signal'})${stderr ? `: ${firstLine(stderr)}` : ''}`,
      };
    }
    let report: VitestReport;
    try {
      report = JSON.parse(readFileSync(out, 'utf8')) as VitestReport;
    } catch {
      return { ...empty, note: 'vitest JSON report is unreadable (truncated run)' };
    }
    const assertions = report.testResults.flatMap((file) => file.assertionResults);
    const failure = assertions
      .flatMap((assertion) => assertion.failureMessages)
      .find((message) => message.trim() !== '');
    const suiteMessage = report.testResults
      .map((file) => file.message)
      .find((message) => message.trim() !== '');
    return {
      report,
      // Not numTotalTests: a `-t` filter that matches nothing still counts the
      // test as total and reports it skipped.
      executed: report.numPassedTests + report.numFailedTests,
      failed: report.numFailedTests,
      skipped: report.numPendingTests + report.numTodoTests,
      total: report.numTotalTests,
      failure: failure ? firstLine(failure) : suiteMessage ? firstLine(suiteMessage) : null,
      note: '',
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A baseline that cannot name one passing test makes every outcome meaningless. */
function baselineError(result: RunResult, selection: TestSelection, test: string): string | null {
  if (!result.report) return result.note || 'vitest produced no report';
  if (result.executed === 0) {
    return `no test matched "${selectionName(selection)}" in ${test} (0 executed, ${result.skipped} skipped)`;
  }
  // A title must name exactly one test; a file selection is every test in the files.
  if (selection.kind === 'title' && result.executed > 1) {
    return `the name matched ${result.executed} tests in ${test}; pass the exact full title`;
  }
  if (result.failed > 0)
    return `the test fails before the mutation: ${result.failure ?? 'no message'}`;
  return null;
}

/** What the selection is called in a message. */
function selectionName(selection: TestSelection): string {
  return selection.kind === 'title' ? selection.title : 'the covering tests';
}

export function classify(
  result: RunResult,
  selection: TestSelection,
  test: string,
): { outcome: Outcome; detail: string } {
  if (!result.report) {
    return { outcome: 'ERROR', detail: `${result.note}; an error is never proof` };
  }
  if (result.executed === 0) {
    const reason =
      result.total === 0
        ? `no test matched "${selectionName(selection)}" in ${test}: the suite produced no executable test after the mutation`
        : `all ${result.skipped} matched tests were skipped after the mutation`;
    return { outcome: 'ERROR', detail: `${reason}; an error is never proof` };
  }
  if (selection.kind === 'title' && result.executed > 1) {
    return {
      outcome: 'ERROR',
      detail: `the name matched ${result.executed} tests in ${test}; the kill cannot be attributed`,
    };
  }
  if (result.failed > 0) {
    return { outcome: 'KILLED', detail: result.failure ?? 'a covering test failed' };
  }
  return { outcome: 'SURVIVED', detail: 'the covering tests passed with the mutation applied' };
}

function relativeToCwd(file: string): string {
  const rel = relative(cwd(), resolve(cwd(), file));
  if (outside(rel)) usage(`'${file}' is outside the worktree; the revert runs here`);
  return rel;
}

/** `..`, `../x` or an absolute path (a different drive on Windows) — not a path inside. */
function outside(rel: string): boolean {
  return isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`);
}

/**
 * The only path this tool may write. Lexical containment is not enough — a
 * `../<cwd-basename>-probe/x` path can lose its `../` in string slicing and read
 * as inside — and a symlink can point out even when the lexical path is inside,
 * so the real path is checked too. `real` is the path `writeFileSync` will
 * actually touch.
 */
function locate(file: string): { rel: string; abs: string; real: string } {
  const rel = relativeToCwd(file);
  const abs = resolve(cwd(), file);
  const exists = existsSync(abs);
  const real = exists ? relative(realpathSync(cwd()), realpathSync(abs)) : rel;
  if (outside(real)) {
    usage(`'${file}' resolves outside the worktree; the revert runs here`);
  }
  return { rel, abs, real };
}

/**
 * A mutation is only revertible if git has a pre-image for the path. An ignored
 * or untracked file has none — and `git status` cannot even see it afterwards,
 * so the mutation would silently outlive the run. `via` names the link when the
 * path under test is a symlink's target.
 */
function requireTracked(rel: string, via?: string): void {
  const result = git(['ls-files', '--error-unmatch', '--', rel]);
  if (result.code !== 0) {
    const subject = via ? `${via} resolves to '${rel}', which is` : `'${rel}' is`;
    usage(
      `${subject} not tracked by git: a mutation there has no pre-image to revert. ` +
        'Commit it, or mutate a tracked file.',
    );
  }
}

/** Restore one path and prove it: the checkout's exit code, then a diff of that path. */
function revertPath(rel: string): string | null {
  const checkout = git(['checkout', '--', rel]);
  if (checkout.code !== 0) {
    return `git checkout -- ${rel} failed (exit ${checkout.code}): ${firstLine(checkout.err || checkout.out)}`;
  }
  const diff = git(['diff', '--quiet', '--', rel]);
  if (diff.code !== 0) {
    return `git checkout -- ${rel} left a diff (exit ${diff.code}); the mutation may still be applied`;
  }
  return null;
}

/** The mutator proves tests; editing them is the coordinator's job (TRIM), not this tool's. */
function assertNotATest(rel: string): void {
  const isTest = rel.split(sep).includes('__tests__') || /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel);
  if (isTest) {
    usage(
      `refusing to mutate the test file '${rel}'. This tool breaks production code and reverts it; ` +
        'removing an assertion is a TRIM, owned by whoever reviews the suite.',
    );
  }
}

/** The worktree-relative test files one mutation runs, in one vitest invocation. */
export interface Planned extends PlannedMutation {
  /** Worktree-relative path of the mutated file. */
  rel: string;
  /** Absolute path written to; never derived by string slicing. */
  abs: string;
  /** Worktree-relative test paths. */
  files: string[];
  /** The part of those files this mutation is read against. */
  selection: TestSelection;
}

/**
 * A kill has to survive its own unmutated re-run. A test that is red under the
 * mutation and red again without it did not prove the mutation — it was flaky,
 * and a flake manufactures a `KILLED` that no automated consumer can tell apart.
 * One confirm run catches this class only: a periodic (green/red) flake still
 * needs the reviewer to re-run the kill.
 */
function confirmFlake(result: RunResult, selection: TestSelection, test: string): string | null {
  if (!result.report) return result.note || 'the unmutated re-run produced no report';
  if (selection.kind === 'title' && result.executed !== 1) {
    return `the unmutated re-run executed ${result.executed} tests in ${test}, not one`;
  }
  if (selection.kind === 'files' && result.executed === 0) {
    return `the unmutated re-run executed no test in ${test}`;
  }
  if (result.failed > 0) {
    return `the test fails without the mutation (${result.failure ?? 'no message'})`;
  }
  return null;
}

function mutate(bin: string, planned: Planned, options: RunOptions): MutationResult {
  const { rel, abs, test, files, selection } = planned;
  const title = selection.kind === 'title' ? selection.title : test;
  const keep = options.keep === true;
  const timeoutMs = options.timeoutMs ?? RUN_TIMEOUT_MS;
  const base = { file: rel, find: planned.find, test, title };
  const report = (outcome: Outcome, executed: number, detail: string): Report => ({
    ...base,
    outcome,
    executed,
    detail,
  });
  const error = (executed: number, detail: string) => ({
    report: report('ERROR', executed, detail),
    reverted: !keep,
  });

  const original = readFileSync(abs, 'utf8');
  const occurrences = countOccurrences(original, planned.find);
  if (occurrences === 0) usage(`--find matched 0 times in ${rel}: nothing was mutated`);
  if (occurrences > 1 && !planned.all) {
    usage(
      `--find matched ${occurrences} times in ${rel}: pass a larger exact snippet, or --all to mutate every occurrence`,
    );
  }

  // The mutated run can only be read against a green baseline: a test that was
  // already red would "kill" every mutant, and a title that matches nothing
  // would "survive" all of them.
  const before = runTest(bin, files, selection, timeoutMs);
  const blocker = baselineError(before, selection, test);
  if (blocker) return error(before.executed, `baseline: ${blocker}; an error is never proof`);

  writeFileSync(abs, original.split(planned.find).join(planned.replace));
  let after: RunResult | null = null;
  let revertFailure: string | null = null;
  try {
    after = runTest(bin, files, selection, timeoutMs);
  } finally {
    if (keep) {
      process.stderr.write(
        `mutate: --keep left ${rel} mutated; restore it with git checkout -- ${rel}\n`,
      );
    } else {
      revertFailure = revertPath(rel);
      if (revertFailure === null) {
        const leftover = status();
        if (leftover !== '') revertFailure = `the worktree is dirty after the revert:\n${leftover}`;
      }
      if (revertFailure !== null)
        process.stderr.write(`mutate: REVERT FAILED — ${revertFailure}\n`);
    }
  }

  if (revertFailure !== null) {
    return {
      report: report('ERROR', after?.executed ?? 0, `REVERT FAILED — ${revertFailure}`),
      reverted: false,
    };
  }
  if (after === null)
    return error(0, 'the mutated run produced no result; an error is never proof');

  const { outcome, detail } = classify(after, selection, test);
  if (outcome !== 'KILLED')
    return { report: report(outcome, after.executed, detail), reverted: !keep };
  if (keep) {
    return {
      report: report(
        'KILLED',
        after.executed,
        `${detail} (flake check skipped: --keep left the mutation applied)`,
      ),
      reverted: false,
    };
  }

  const confirm = runTest(bin, files, selection, timeoutMs);
  const flake = confirmFlake(confirm, selection, test);
  if (flake) return error(confirm.executed, `flake suspected: ${flake}; an error is never proof`);
  return { report: report('KILLED', after.executed, detail), reverted: true };
}

function loadSpec(path: string): Mutation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolve(cwd(), path), 'utf8'));
  } catch (error) {
    usage(
      `cannot read the spec at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    usage('the spec must be a non-empty JSON array of mutations');
  }
  return parsed.map((entry: unknown, index: number) => {
    if (typeof entry !== 'object' || entry === null) usage(`spec[${index}] is not an object`);
    const record = entry as Record<string, unknown>;
    const field = (key: string): string => {
      const value = record[key];
      if (typeof value !== 'string' || value === '')
        usage(`spec[${index}].${key} must be a non-empty string`);
      return value;
    };
    if (record.all !== undefined && typeof record.all !== 'boolean') {
      usage(`spec[${index}].all must be a boolean`);
    }
    return {
      file: field('file'),
      find: field('find'),
      replace: typeof record.replace === 'string' ? record.replace : '',
      test: field('test'),
      selector: selectorOfSpec(record, index, field),
      all: record.all === true,
    };
  });
}

/** A spec row names its test exactly (`name`) or by pattern (`nameRegex`), never both. */
function selectorOfSpec(
  record: Record<string, unknown>,
  index: number,
  field: (key: string) => string,
): Selector {
  const hasName = record.name !== undefined;
  const hasRegex = record.nameRegex !== undefined;
  if (hasName && hasRegex) {
    usage(`spec[${index}]: name and nameRegex are mutually exclusive`);
  }
  if (!hasName && !hasRegex) {
    usage(`spec[${index}] needs name (exact title) or nameRegex (pattern)`);
  }
  return hasName ? { exact: field('name') } : { regex: field('nameRegex') };
}

/**
 * The CLI's test selection for one mutation: the title or pattern it names.
 */
function selectionFromSelector(selector: Selector): TestSelection {
  return { kind: 'title', title: selectorTitle(selector), filter: selectorFilter(selector) };
}

/**
 * Resolve one mutation against the worktree, or leave with exit 2: an identical
 * find and replace, a path outside the worktree, a file git cannot restore, or a
 * test path that does not exist. The diff runner checks attribution before it
 * gets here, but a path failure still ends the run: a table cannot be resumed.
 */
export function planMutation(mutation: PlannedMutation, selection: TestSelection): Planned {
  if (mutation.find === mutation.replace) {
    usage('--find and --replace are identical: that is not a mutation');
  }
  const file = locate(mutation.file);
  if (!existsSync(file.abs)) usage(`no such file: ${mutation.file}`);
  assertNotATest(file.rel);
  requireTracked(file.rel);
  // A tracked symlink can still point at an ignored file: the path is in the
  // index, but the bytes `writeFileSync` touches are not, so `git checkout`
  // restores the link and the mutation outlives a clean `git status`.
  if (file.real !== file.rel) requireTracked(file.real, `'${file.rel}'`);
  const named = selection.kind === 'files' ? selection.files : [mutation.test];
  const files = named.map((path) => {
    const entry = locate(path);
    if (!existsSync(entry.abs)) usage(`no such test file: ${path}`);
    return entry.rel;
  });
  const resolved: TestSelection = selection.kind === 'files' ? { kind: 'files', files } : selection;
  return {
    ...mutation,
    rel: file.rel,
    abs: file.abs,
    test: files.join(', '),
    files,
    selection: resolved,
  };
}

/** Break one planned mutation, run its test, revert. The one implementation. */
export function runMutation(planned: Planned, options: RunOptions = {}): MutationResult {
  return mutate(vitestBin(), planned, options);
}

/** A table may only start on a clean tree: the revert is the method's proof. */
export function requireCleanWorktree(stage = 'before the first mutation'): void {
  requireClean(stage);
}

export function outcomeCounts(reports: readonly Report[]): Counts {
  const counts: Counts = { KILLED: 0, SURVIVED: 0, ERROR: 0 };
  for (const report of reports) counts[report.outcome] += 1;
  return counts;
}

/**
 * The one exit rule: a table is green when nothing errored, and with
 * `--fail-on-survived` also when nothing survived. `KILLED` is never a failure.
 */
export function exitCode(counts: Counts, failOnSurvived = false): number {
  if (counts.ERROR > 0) return 1;
  if (failOnSurvived && counts.SURVIVED > 0) return 1;
  return 0;
}

function main(): void {
  flags = parseFlags(process.argv.slice(2), {
    label: 'mutate',
    // An empty value is legal for --replace (delete the snippet); a missing one is not.
    takesValue: ['--file', '--find', '--replace', '--test', '--name', '--name-regex', '--spec'],
    switches: ['--json', '--keep', '--all', '--fail-on-survived'],
    help: HELP,
  });
  json = flags.boolean.has('--json');
  failOnSurvived = flags.boolean.has('--fail-on-survived');
  const keep = flags.boolean.has('--keep');
  if (keep && flags.values.has('--spec')) {
    usage('--keep cannot be combined with --spec: a kept mutation would poison the next one');
  }
  const spec = flags.values.get('--spec');
  const mutations: Mutation[] = spec
    ? loadSpec(spec)
    : [
        {
          file: required('--file'),
          find: required('--find'),
          replace: flags.values.get('--replace') ?? '',
          test: required('--test'),
          selector: selectorFromFlags(),
          all: flags.boolean.has('--all'),
        },
      ];

  const planned: Planned[] = mutations.map((mutation) =>
    planMutation(mutation, selectionFromSelector(mutation.selector)),
  );

  requireCleanWorktree();
  const reports: Report[] = [];

  for (const [index, row] of planned.entries()) {
    const { rel, test, selection } = row;
    say(`\n[${index + 1}/${planned.length}] ${rel}`);
    say(`  find:    ${row.find.split('\n')[0]}`);
    say(`  replace: ${row.replace.split('\n')[0]}`);
    say(`  test:    ${test}`);
    if (selection.kind === 'title') say(`  title:   ${selection.title}`);
    const result = runMutation(row, { keep });
    const { report } = result;
    reports.push(report);
    if (json) {
      process.stdout.write(`${JSON.stringify(report)}\n`);
    } else {
      say(`  outcome: ${report.outcome} (${report.executed} executed) — ${report.detail}`);
      if (result.reverted) say('  revert:  clean');
    }
    if (report.outcome === 'ERROR' && status() !== '') {
      // A dirty tree is the one ERROR a table cannot continue past, but every
      // row still gets a line: a missing row reads as "fine" to a consumer.
      const remaining = planned.slice(index + 1);
      if (remaining.length > 0) {
        say('  stopping the table: the worktree is dirty after a failed revert');
      }
      for (const rest of remaining) {
        const skipped: Report = {
          file: rest.rel,
          find: rest.find,
          test: rest.test,
          title: rest.selection.kind === 'title' ? rest.selection.title : rest.test,
          outcome: 'ERROR',
          executed: 0,
          detail: 'not run: a previous row left the worktree dirty',
        };
        reports.push(skipped);
        if (json) process.stdout.write(`${JSON.stringify(skipped)}\n`);
        else say(`[${reports.length}/${planned.length}] ${rest.rel}: not run — dirty worktree`);
      }
      break;
    }
  }

  const counts = outcomeCounts(reports);
  say(
    `\n${reports.length} mutation(s): ${counts.KILLED} KILLED, ${counts.SURVIVED} SURVIVED, ${counts.ERROR} ERROR`,
  );
  const code = exitCode(counts, failOnSurvived);
  if (code !== 0) process.exit(code);
}

// Importable for tests and for `mutate-diff.ts` without running the CLI.
if (import.meta.main) {
  main();
}
