#!/usr/bin/env bun
/**
 * Database function marker check: a new function in an exposed schema is an API
 * endpoint, so its migration must say who the actor is.
 *
 * `public` and `graphql_public` are the schemas PostgREST exposes. Any function
 * in one of them that `authenticated` can execute is reachable over
 * `/rest/v1/rpc`, whether or not the app calls it. The actor must come from
 * `auth.uid()`, never from a parameter. A target id (a learner a teacher reads)
 * is allowed only after a permission check over that target.
 *
 * The check judges the added lines of the branch's migrations, and reads the
 * line above a finding so an existing marker counts. A
 * `create [or replace] function` needs a marker on its line or the comment line
 * above when its schema is `public`, `graphql_public`, or absent — an unqualified
 * name resolves through `search_path` to `public`. A double-quoted schema
 * (`"public".x`, `"public"."x"`) is read the same way:
 *
 *   -- public-rpc: actor=auth.uid()
 *   -- public-rpc: target=<why the target is checked>
 *   -- public-rpc: no-actor=<why no user is involved>
 *
 *   create function public.x() ... -- public-rpc: actor=auth.uid()
 *
 * A function in any other explicit schema (`private`, `auth`, `storage`,
 * `extensions`) needs no marker: it is not exposed. Put helpers in a non-exposed
 * schema (`private`), which is the follow-up in #1947.
 *
 * The check is a review aid, not a proof. It reads text, so a `create` whose
 * keyword and name are not on the added line, a name assembled by `format()`,
 * and a comment between `function` and the name all evade it. Existing
 * migrations are not judged; this gate is for what the branch adds.
 *
 * Usage: `check-db-functions.ts [--ref <git-ref>]` (default `origin/main`).
 * Exit: 0 clean, 1 an unmarked exposed function, 2 bad usage or could not run.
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

/** `public` and `graphql_public` are the schemas PostgREST exposes. */
const EXPOSED_SCHEMAS = new Set(['public', 'graphql_public']);
/** `create [or replace] function` and the (optionally quoted) name after it. */
const CREATE_FUNCTION =
  /\bcreate\s+(?:or\s+replace\s+)?function\s+("[^"]*"|[\w$]+)(?:\s*\.\s*("[^"]*"|[\w$]+))?/i;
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

/** A marker on the statement's own line, or on the comment line above it. */
function hasMarker(lines: AddedLine[], index: number): boolean {
  const line = lines[index];
  if (line === undefined) return false;
  if (MARKER.test(line.text.trim())) return true;
  const previous = lines[index - 1];
  if (previous === undefined || previous.file !== line.file) return false;
  const previousText = previous.text.trim();
  // Only a comment-only line is the marker for the statement below. A trailing
  // comment on the previous statement belongs to that statement.
  if (!previousText.startsWith('--')) return false;
  return MARKER.test(previousText);
}

/** A quoted identifier without its double quotes: `"public"` and `public` are one schema. */
function unquote(identifier: string): string {
  return identifier.length >= 2 && identifier.startsWith('"') && identifier.endsWith('"')
    ? identifier.slice(1, -1)
    : identifier;
}

/** Whether the line creates a function in an exposed schema. */
function createsExposedFunction(text: string): boolean {
  const match = CREATE_FUNCTION.exec(text);
  if (match === null) return false;
  const schema = match[2] === undefined ? null : unquote(match[1] ?? '');
  // An unqualified name resolves through `search_path` to `public`, so it is
  // exposed until the name says otherwise.
  return schema === null || EXPOSED_SCHEMAS.has(schema.toLowerCase());
}

/** The exposed functions this branch adds without an actor marker. */
export function unmarkedPublicFunctions(lines: AddedLine[]): Finding[] {
  const findings: Finding[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    // A commented-out statement creates nothing, so `-- create function public.x`
    // is not a finding.
    if (line === undefined || line.text.trim().startsWith('--')) continue;
    if (!createsExposedFunction(line.text)) continue;
    if (hasMarker(lines, index)) continue;
    findings.push({ file: line.file, line: line.line, text: line.text.trim() });
  }
  return findings;
}

/** The check `review:changed` runs over the branch's migration files. */
export function checkPublicFunctionMarkers(files: string[], ref: string, cwd: string): Finding[] {
  if (files.length === 0) return [];
  const added = addedLines(ref, files, cwd);
  const contents = new Map<string, string[]>();
  return unmarkedPublicFunctions(added).filter((finding) => {
    // `added` holds additions only, so a marker on an unchanged line above the
    // statement is invisible to the pure check. Read the file at the finding,
    // and accept that line only when it is a comment-only line.
    let fileLines = contents.get(finding.file);
    if (fileLines === undefined) {
      fileLines = readFileSync(join(cwd, finding.file), 'utf8').split('\n');
      contents.set(finding.file, fileLines);
    }
    const previousText = fileLines[finding.line - 2]?.trim() ?? '';
    return !(previousText.startsWith('--') && MARKER.test(previousText));
  });
}

function main(): number {
  const argv = process.argv.slice(2);
  let ref = 'origin/main';
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--ref') {
      console.error(`db-functions: unknown argument: ${argv[index] ?? ''}`);
      console.error('db-functions: usage: check-db-functions.ts [--ref <git-ref>]');
      return 2;
    }
    ref = argv[index + 1] ?? '';
    index += 1;
    if (ref.length === 0 || ref.startsWith('--')) {
      console.error('db-functions: --ref needs a git ref');
      return 2;
    }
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
        `${finding.file}:${finding.line}: exposed function needs a marker on its line or the line above`,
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
