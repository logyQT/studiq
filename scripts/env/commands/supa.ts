import { spawnSync } from 'node:child_process';
import { UsageError } from '../atoms';
import { isSharedMode, isStackSelector, readStackName } from '../lib/contract';
import { EnvFailure } from '../lib/exit';
import { writeStderrLine } from '../lib/output';
import { assertOwnWorkdir } from '../lib/ownership';
import { REPO_ROOT, isThisCheckout } from '../lib/repo';
import { readStackList, type ListedStack } from '../lib/stack';

const ALL_MESSAGE =
  "env:supa: refusing 'stop --all' / 'restart --all' — it stops every Supabase stack " +
  "on the machine. Stop only this checkout's stack with 'stack stop --stack <name>'.";

const DESTROY_MESSAGE =
  "env:supa: refusing 'destroy' — stack deletion is owned by " +
  "'env:down --all --yes' (with ownership checks).";

const DB_RESET_MESSAGE =
  "env:supa: refusing 'db reset' — stop this checkout's stack with 'env:down --all' " +
  'and reset it explicitly.';

const NO_SCOPE_MESSAGE =
  "env:supa: 'stop'/'restart' requires --stack <name or id> or SUPABASE_STACK " +
  '(id prefixes are accepted); refusing an unscoped stack operation.';

const STACK_ID_REMOVED_MESSAGE =
  "env:supa: '--stack-id' was removed in supabase 3.3.0; " +
  "select a stack with '--stack <name or id>'.";

type GuardAction = 'start' | 'stop/restart';

/**
 * A stack selector and where it came from. A refusal names the argv flag only
 * when the caller typed one; an env-sourced value names the variable, so the
 * message never reports a `--stack` nobody passed.
 */
type ScopeSource = 'argv' | 'env';

interface Scope {
  value: string;
  source: ScopeSource;
}

/** A start may name a stack that does not exist yet; a stop/restart may not. */
type ScopeResolution = { stack: ListedStack } | { newName: Scope } | { problem: string };

/**
 * Global flags that consume the next token as their value. Every one must be
 * skipped together with its value before the command position is read, or a
 * value like the `json` in `--output-format json stop` would be mistaken for
 * the command.
 */
const VALUE_FLAGS = new Set([
  '--output-format',
  '-o',
  '--output',
  '--workdir',
  '--stack',
  '--profile',
  '--log-level',
  '--network-id',
  '--dns-resolver',
  '--agent',
  '--exclude',
  '-x',
  '--preparation',
  '--runtime',
  '--project-id',
  '--timeout',
  '--wait',
  '--port-block',
  '--app-port',
]);

/**
 * Boolean global flags. pflag also accepts a separated boolean value
 * (`true`/`false`, `yes`/`no`, `1`/`0`, `on`/`off`), which would otherwise be
 * read as the command.
 */
const BOOLEAN_FLAGS = new Set([
  '--debug',
  '--yes',
  '--experimental',
  '--frozen',
  '--wizard',
  '--json',
  '--quiet',
  '--verbose',
  '--version',
  '--help',
]);

const BOOLEAN_VALUES = new Set(['true', 'false', 'yes', 'no', '1', '0', 'on', 'off']);

/**
 * The CLI's command words (first two bare tokens), skipping flags and the values
 * of flags that take one (including a separated boolean value). `start --stack
 * stop` therefore has the command `start`; only a bare
 * `stop`/`restart`/`destroy` or `stack <verb>` is a guard target, and a stack
 * literally named `stop` stays a value.
 */
function commandWords(args: string[]): string[] {
  const words: string[] = [];
  for (let index = 0; index < args.length && words.length < 2; index += 1) {
    const token = args[index];
    if (!token) continue;
    if (token.startsWith('-')) {
      if (token.includes('=')) continue;
      if (VALUE_FLAGS.has(token)) {
        index += 1;
        continue;
      }
      if (BOOLEAN_FLAGS.has(token) && BOOLEAN_VALUES.has(args[index + 1] ?? '')) {
        index += 1;
      }
      continue;
    }
    words.push(token);
  }
  return words;
}

/**
 * Every `--stack <value>` / `--stack=<value>` — the only stack selector 3.3.0
 * accepts on these commands. `--stack-id` selects nothing, so this reader skips
 * it: `hasStackIdFlag` refuses a start or stop that still carries it, and a
 * read-only command forwards it, where the CLI answers `UnrecognizedOption`.
 */
function stackScopes(args: string[]): string[] {
  const scopes: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--stack') {
      const value = args[index + 1];
      if (value && !value.startsWith('-')) scopes.push(value);
      index += 1;
      continue;
    }
    if (token?.startsWith('--stack=')) {
      scopes.push(token.slice('--stack='.length));
    }
  }
  return scopes.filter((value) => value.length > 0);
}

/**
 * The stack selectors a start or stop actually targets. The CLI's `--stack`
 * default is `SUPABASE_STACK`, so the environment selects the stack when argv
 * names none, and it must pass the same ownership check.
 *
 * A selector is validated here, before the lookup: an argv value the CLI cannot
 * resolve reads as "no stack of this checkout has that name" (exit 6), which an
 * agent mistakes for an ownership refusal instead of bad input. The shape rule is
 * shared with `readStackName`, so both paths raise the same usage error (exit 2).
 */
function effectiveScopes(args: string[]): Scope[] {
  const scopes = stackScopes(args);
  if (scopes.length > 0) {
    for (const value of scopes) {
      if (!isStackSelector(value)) {
        throw new UsageError(
          `--stack '${value}' is not a valid stack name (letters, digits, - and _).`,
        );
      }
    }
    return scopes.map((value) => ({ value, source: 'argv' }));
  }
  const fromEnv = readStackName();
  return fromEnv ? [{ value: fromEnv, source: 'env' }] : [];
}

/** How a refusal names a selector: the argv flag it was typed as, or the variable. */
function selectorLabel(scope: Scope): string {
  return scope.source === 'argv' ? `--stack ${scope.value}` : `SUPABASE_STACK=${scope.value}`;
}

/**
 * `--stack-id` was removed in supabase 3.3.0, so it selects nothing. Without
 * this check a `stop --stack-id …` is refused as unscoped, which hides the real
 * reason. A read-only command keeps the flag; the CLI answers
 * `UnrecognizedOption`.
 */
function hasStackIdFlag(args: string[]): boolean {
  return args.some((token) => token === '--stack-id' || token.startsWith('--stack-id='));
}

function ownedByProblem(action: GuardAction, scope: Scope, stack: ListedStack): string {
  const owner = stack.projectRoot || 'another checkout';
  return (
    `env:supa: refusing to ${action} '${selectorLabel(scope)}': that stack is owned by ${owner}, ` +
    `not this checkout (${REPO_ROOT}).`
  );
}

function notFoundProblem(action: GuardAction, scope: Scope): string {
  return (
    `env:supa: refusing to ${action} '${selectorLabel(scope)}': ` +
    'no stack of this checkout has that name or id prefix.'
  );
}

/**
 * Resolve one stack selector against `stack list`, in the order the CLI uses:
 * a name this checkout owns first, then a unique id prefix among every stack.
 *
 * The CLI resolves a name per project and an id prefix machine-wide. One value
 * can therefore be another checkout's name and also a prefix of a foreign id.
 * Only a name this checkout owns counts as a name match; every other value
 * falls through to the id lookup, which refuses a foreign stack.
 *
 * Ownership is checked here, before anything spawns: an id prefix can select any
 * stack on the machine. A value that matches nothing is a new name for a start,
 * and an error for a stop/restart.
 */
function resolveScope(stacks: ListedStack[], scope: Scope, action: GuardAction): ScopeResolution {
  const { value } = scope;
  const ours = stacks.filter((stack) => stack.name === value && isThisCheckout(stack.projectRoot));
  if (ours.length > 0) return { stack: ours[0] as ListedStack };

  const matches = stacks.filter((stack) => stack.id === value || stack.id.startsWith(value));
  if (matches.length > 1) {
    return {
      problem: `env:supa: refusing to ${action} '${selectorLabel(scope)}': the id prefix matches more than one stack.`,
    };
  }
  if (matches.length === 0) return { newName: scope };
  const stack = matches[0] as ListedStack;
  if (!isThisCheckout(stack.projectRoot)) return { problem: ownedByProblem(action, scope, stack) };
  return { stack };
}

function reject(message: string, code: 2 | 6): number {
  writeStderrLine(message);
  return code;
}

/** `--workdir <path>` / `--workdir=<path>`, else `SUPABASE_WORKDIR`. */
function cliWorkdir(args: string[]): string | null {
  let workdir: string | null = process.env.SUPABASE_WORKDIR || null;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--workdir') {
      const value = args[index + 1];
      workdir = value && !value.startsWith('-') ? value : '';
      index += 1;
      continue;
    }
    if (token?.startsWith('--workdir=')) workdir = token.slice('--workdir='.length);
  }
  return workdir;
}

/**
 * The CLI resolves a stack against `--workdir`/`SUPABASE_WORKDIR`, so approving
 * a local stack name or id is not enough: a foreign workdir could make a start,
 * stop or restart operate on another checkout's stack. Only this checkout's
 * root is accepted, through the shared ownership guard.
 */
function foreignWorkdirProblem(args: string[]): string | null {
  const workdir = cliWorkdir(args);
  if (workdir === null) return null;
  if (workdir === '') {
    return `env:supa: refusing to run: --workdir '(empty)' is not this checkout (${REPO_ROOT}).`;
  }
  try {
    assertOwnWorkdir(workdir, '--workdir');
  } catch (error) {
    if (error instanceof EnvFailure) return `env:supa: ${error.message}`;
    throw error;
  }
  return null;
}

/** `--all` and pflag's `--all=true|false` all mean "every stack". */
function hasAllFlag(args: string[]): boolean {
  return args.some((arg) => arg === '--all' || arg.startsWith('--all='));
}

/**
 * Passthrough to `bunx supabase` from the checkout root.
 *
 * `supabase/config.toml` resolves `APP_URL` through `env()`, and the CLI reads
 * no values file, so the resolved APP_URL is exported around the child. Values
 * come from the process environment (varlock injects them for this command);
 * an explicit APP_URL wins, exactly like `env:supa`.
 *
 * Guards (the command position is parsed apart from flag values, so
 * `start --stack stop` is not mistaken for a stop): under `SUPABASE_SHARED=1`
 * every start-capable, stop-capable or destructive form is refused outright
 * (this checkout does not own the stack); otherwise `stop --all` /
 * `restart --all` and a `destroy` command are refused, `db reset` is refused,
 * `stop`/`restart` must select a stack with `--stack <name or id>` or a valid
 * `SUPABASE_STACK` (the CLI's default for that flag), a start or stop that still
 * carries the removed `--stack-id` is refused with its own message, and a
 * `--workdir`/`SUPABASE_WORKDIR` must resolve to this checkout's root
 * (otherwise the CLI could operate on another checkout's stack).
 *
 * Every `--stack` value, and a `SUPABASE_STACK` that supplies it, is resolved
 * against `stack list` before a start, stop or restart spawns anything: since
 * 3.3.0 the flag takes a name or a unique id prefix, and an id prefix can name
 * any stack on the machine. The CLI resolves a name per project and an id
 * prefix machine-wide, so one value can be both; the guard refuses a foreign
 * stack in either reading. A value that is not a name or an id prefix is a
 * usage error on both paths, before the lookup. An unreadable list therefore
 * refuses the command instead of forwarding a value that could reach a foreign
 * stack. Usage errors exit 2, ownership conflicts 6, and nothing is ever written
 * to stdout.
 */
export function runSupa(args: string[]): number {
  const [first, second] = commandWords(args);
  // `db start` starts the stack's database (a mutation of the same stack), so
  // it shares the start classification for both shared mode and workdir checks.
  const dbStart = first === 'db' && second === 'start';
  const startCapable = first === 'start' || (first === 'stack' && second === 'start') || dbStart;
  const stopCapable =
    first === 'stop' ||
    first === 'restart' ||
    (first === 'stack' && (second === 'stop' || second === 'restart'));
  const destroyCommand = first === 'destroy' || (first === 'stack' && second === 'destroy');
  const dbReset = first === 'db' && second === 'reset';
  const migrationDown = first === 'migration' && second === 'down';
  const storageRm = first === 'storage' && second === 'rm';
  const mutating =
    startCapable || stopCapable || destroyCommand || dbReset || migrationDown || storageRm;

  // Shared mode disables every stack mutation: refuse before any ownership
  // check or spawn, naming the checkout that actually owns the stack. The flag
  // is parsed strictly (''/'0'/'1'), so an invalid value like `true` is a usage
  // error instead of silently allowing a mutation to forward.
  if (mutating) {
    let shared: boolean;
    try {
      shared = isSharedMode();
    } catch (error) {
      if (error instanceof UsageError) return reject(`env:supa: ${error.message}`, 2);
      throw error;
    }
    if (shared) {
      const owner = process.env.SUPABASE_SHARED_OWNER || 'owner unknown';
      const command = [first, second].filter(Boolean).join(' ');
      return reject(
        `env:supa: refusing '${command}' under SUPABASE_SHARED=1 — this checkout does not own ` +
          `the stack (owner: ${owner}); run it in the owning checkout.`,
        6,
      );
    }
  }

  if (stopCapable && hasAllFlag(args)) return reject(ALL_MESSAGE, 2);
  if (destroyCommand) return reject(DESTROY_MESSAGE, 2);
  if (dbReset) return reject(DB_RESET_MESSAGE, 2);

  // A foreign workdir can redirect a start as easily as a stop, so the
  // ownership check runs before the stack scope is resolved for either.
  if (startCapable || stopCapable) {
    const workdirProblem = foreignWorkdirProblem(args);
    if (workdirProblem) return reject(workdirProblem, 6);
  }

  const action: GuardAction = stopCapable ? 'stop/restart' : 'start';

  // A start or stop that carries the removed `--stack-id` is not scoped the way
  // its caller meant. Name the removal instead of reporting it as unscoped.
  if ((startCapable || stopCapable) && hasStackIdFlag(args)) {
    return reject(STACK_ID_REMOVED_MESSAGE, 2);
  }

  let scopes: Scope[] = [];
  if (startCapable || stopCapable) {
    try {
      scopes = effectiveScopes(args);
    } catch (error) {
      // A malformed SUPABASE_STACK is a usage error, not a stack to forward.
      if (error instanceof UsageError) return reject(`env:supa: ${error.message}`, 2);
      throw error;
    }
  }

  if (stopCapable && scopes.length === 0) return reject(NO_SCOPE_MESSAGE, 2);

  if ((startCapable || stopCapable) && scopes.length > 0) {
    const scope = scopes[0] as Scope;
    const stacks = readStackList();
    if (!stacks) {
      return reject(
        `env:supa: refusing to ${action} '${selectorLabel(scope)}': cannot read 'supabase stack list' to verify ownership.`,
        6,
      );
    }

    const targets = new Set<string>();
    for (const each of scopes) {
      const resolution = resolveScope(stacks, each, action);
      if ('problem' in resolution) return reject(resolution.problem, 6);
      // A stop/restart cannot create the stack it names; a start can.
      if ('newName' in resolution) {
        if (stopCapable) return reject(notFoundProblem(action, resolution.newName), 6);
        targets.add(`new:${resolution.newName.value}`);
        continue;
      }
      targets.add(resolution.stack.id);
    }
    if (targets.size > 1) {
      return reject(`env:supa: refusing to ${action}: '--stack' names more than one stack.`, 6);
    }
  }

  const appUrl = process.env.APP_URL || `http://localhost:${process.env.APP_PORT || '3000'}`;
  const result = spawnSync('bunx', ['supabase', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, APP_URL: appUrl },
    stdio: 'inherit',
  });

  if (result.error) {
    writeStderrLine(`env:supa: cannot run bunx: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}
