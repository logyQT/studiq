/**
 * The argument parser the two mutation scripts share.
 *
 * `scripts/mutate.ts` and `scripts/mutate-diff.ts` accept the same shapes — a
 * value flag (`--file <path>` or `--file=<path>`, an empty value is legal), a
 * switch, and `--help` — so one parser reads both. A second copy of this loop
 * is how the two CLIs quietly disagree about `--flag=value`.
 *
 * The parser leaves on a bad argument (exit 2) and on `--help` (exit 0): a CLI
 * cannot act on a table it misread, and a usage message is not a table.
 */
export interface ParsedFlags {
  values: Map<string, string>;
  boolean: Set<string>;
}

export interface FlagSpec {
  /** The program name a message starts with, e.g. `mutate`. */
  label: string;
  takesValue: readonly string[];
  switches: readonly string[];
  /** Printed for `--help`, then the process exits 0. */
  help: string;
}

function fail(label: string, message: string): never {
  process.stderr.write(`${label}: ${message}\n`);
  process.exit(2);
}

export function parseFlags(argv: readonly string[], spec: FlagSpec): ParsedFlags {
  const values = new Map<string, string>();
  const boolean = new Set<string>();
  const withValue = new Set(spec.takesValue);
  const isSwitch = new Set(spec.switches);

  const usage: (message: string) => never = (message) => fail(spec.label, message);

  let index = 0;
  while (index < argv.length) {
    const arg = argv[index] ?? '';
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(spec.help);
      process.exit(0);
    }
    const separator = arg.indexOf('=');
    const flag = separator > 0 ? arg.slice(0, separator) : arg;
    const inline = separator > 0 ? arg.slice(separator + 1) : null;

    if (isSwitch.has(flag)) {
      if (inline !== null) usage(`${flag} does not take a value`);
      boolean.add(flag);
      index += 1;
      continue;
    }
    if (!withValue.has(flag)) usage(`unknown argument '${arg}'`);
    if (inline !== null) {
      values.set(flag, inline);
      index += 1;
      continue;
    }
    const next = argv[index + 1];
    // An empty value is legal for --replace (delete the snippet); a missing one is not.
    if (next === undefined || next.startsWith('--')) {
      usage(`${flag} needs a value`);
    }
    values.set(flag, next);
    index += 2;
  }
  return { values, boolean };
}
