#!/usr/bin/env bun
/**
 * Database function marker check: a new `public` function is an API endpoint,
 * so its migration must say who the actor is.
 *
 * The `public` schema is the PostgREST surface. Any function there that
 * `authenticated` can execute is reachable over `/rest/v1/rpc`, whether or not
 * the app calls it. The actor must come from `auth.uid()`, never from a
 * parameter. A target id (a learner a teacher reads) is allowed only after a
 * permission check over that target.
 *
 * The check reads the added lines of the branch's migrations. A
 * `create [or replace] function public.<name>` needs a marker on the line above:
 *
 *   -- public-rpc: actor=auth.uid()
 *   -- public-rpc: target=<why the target is checked>
 *   -- public-rpc: no-actor=<why no user is involved>
 *
 * A `private.` function needs no marker: it is not exposed, and it is the
 * default for helpers. Existing migrations are not judged; this gate is for
 * what the branch adds.
 *
 * Usage: `check-db-functions.ts [--ref <git-ref>]` (default `origin/main`).
 * Exit: 0 clean, 1 an unmarked public function, 2 could not run.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitEnv } from './lib/git-env';

export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

export interface Finding {
  file: string;
  line: number;
  text: string;
}

const CREATE_PUBLIC = /\bcreate\s+(?:or\s+replace\s+)?function\s+public\./i;
const MARKER = /--\s*public-rpc:\s*(?:actor=auth\.uid\(\)|target=\S.*|no-actor=\S.*)\s*$/i;

class CheckError extends Error {}

function git(args: string[], cwd: string): string {
  const result = spawnSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8' });
  if (result.status !== 0) {
    throw new CheckError(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`);
  }
  return result.stdout;
}

/** The lines this branch adds to `files`, with their new-file line numbers. */
export function addedLines(ref: string, files: string[], cwd: string): AddedLine[] {
  const mergeBase = git(['merge-base', ref, 'HEAD'], cwd).trim();
  const added: AddedLine[] = [];
  for (const file of files) {
    const tracked =
      spawnSync('git', ['ls-files', '--error-unmatch', '--', file], { cwd, env: gitEnv() })
        .status === 0;
    if (!tracked) {
      readFileSync(join(cwd, file), 'utf8')
        .split('\n')
        .forEach((text, index) => added.push({ file, line: index + 1, text }));
      continue;
    }
    const diff = git(['diff', '--unified=0', '--no-color', mergeBase, '--', file], cwd);
    let next = 0;
    for (const raw of diff.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (hunk) {
        next = Number(hunk[1]);
        continue;
      }
      if (raw.startsWith('+') && !raw.startsWith('+++ ')) {
        added.push({ file, line: next, text: raw.slice(1) });
        next += 1;
      }
    }
  }
  return added;
}

/** A marker on the statement's own line, or on the non-empty line above it. */
function hasMarker(lines: AddedLine[], index: number): boolean {
  const line = lines[index];
  if (line === undefined) return false;
  if (MARKER.test(line.text.trim())) return true;
  const previous = lines[index - 1];
  if (previous === undefined || previous.file !== line.file) return false;
  if (previous.text.trim() === '') return false;
  return MARKER.test(previous.text.trim());
}

/** The public functions this branch adds without an actor marker. */
export function unmarkedPublicFunctions(lines: AddedLine[]): Finding[] {
  const findings: Finding[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || !CREATE_PUBLIC.test(line.text)) continue;
    if (hasMarker(lines, index)) continue;
    findings.push({ file: line.file, line: line.line, text: line.text.trim() });
  }
  return findings;
}

/** The check `review:changed` runs over the branch's migration files. */
export function checkPublicFunctionMarkers(files: string[], ref: string, cwd: string): Finding[] {
  if (files.length === 0) return [];
  return unmarkedPublicFunctions(addedLines(ref, files, cwd));
}

function main(): number {
  const argv = process.argv.slice(2);
  const refIndex = argv.indexOf('--ref');
  const ref = refIndex === -1 ? 'origin/main' : argv[refIndex + 1];
  if (argv.some((arg) => arg.startsWith('-') && arg !== '--ref' && arg !== ref)) {
    console.error('db-functions: usage: check-db-functions.ts [--ref <git-ref>]');
    return 2;
  }
  if (ref === undefined || ref.length === 0 || ref.startsWith('--')) {
    console.error('db-functions: --ref needs a git ref');
    return 2;
  }

  try {
    const cwd = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
    const mergeBase = git(['merge-base', ref, 'HEAD'], cwd).trim();
    const files = git(
      ['diff', '--name-only', '--diff-filter=AM', mergeBase, '--', 'supabase/migrations'],
      cwd,
    )
      .split('\n')
      .filter((file) => file.length > 0);
    const untracked = git(
      ['ls-files', '--others', '--exclude-standard', '--', 'supabase/migrations'],
      cwd,
    )
      .split('\n')
      .filter((file) => file.length > 0);
    const findings = checkPublicFunctionMarkers([...new Set([...files, ...untracked])], ref, cwd);

    if (findings.length === 0) {
      console.log('db-functions: clean');
      return 0;
    }
    for (const finding of findings) {
      console.error(
        `${finding.file}:${finding.line}: public function needs a marker on the line above`,
      );
      console.error(
        '  -- public-rpc: actor=auth.uid() | target=<why the target is checked> | no-actor=<why>',
      );
      console.error(`  ${finding.text}`);
    }
    return 1;
  } catch (error) {
    console.error(`db-functions: ${(error as Error).message}`);
    return 2;
  }
}

if (import.meta.main) {
  process.exit(main());
}
