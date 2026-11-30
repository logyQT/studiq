/**
 * `main` requires the `qa-suite` context, and a skipped job reports success. The
 * gate job is what turns a red QA matrix into a red required check, so both its
 * shape (`needs`, `if`) and its guards are part of the gate: without `always()`
 * a failed shard skips it, and without the guards a failed router or a failed
 * shard reads as a pass.
 *
 * Vitest runs on Node, so `Bun.YAML` is not a global here. The workflow is
 * parsed by a Bun subprocess that reads the file on stdin and prints JSON.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WORKFLOW = fileURLToPath(new URL('../../../.github/workflows/verify.yml', import.meta.url));

type Step = { name?: string; env?: Record<string, string>; run?: string };
type Job = { name?: string; needs?: string[]; if?: string; steps?: Step[] };
type Workflow = { jobs?: Record<string, Job> };

const PARSE =
  "console.log(JSON.stringify(Bun.YAML.parse(require('node:fs').readFileSync(0, 'utf8'))))";

function parseWorkflow(): Workflow {
  const parsed: unknown = JSON.parse(
    execFileSync('bun', ['-e', PARSE], {
      input: readFileSync(WORKFLOW, 'utf8'),
      encoding: 'utf8',
    }),
  );
  if (typeof parsed !== 'object' || parsed === null) throw new Error('verify.yml is not a mapping');
  return parsed;
}

const workflow = parseWorkflow();
const gate = workflow.jobs?.['qa-suite-gate'];
if (!gate) throw new Error('verify.yml has no qa-suite-gate job');
const step = gate.steps?.[0];
const script = step?.run;
if (!step || script === undefined) throw new Error('qa-suite-gate has no run step');

/** The gate's run script with the two results GitHub would pass. */
function runGate(SCOPE: string, SHARDS: string) {
  return spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', SCOPE, SHARDS },
  });
}

describe('qa-suite-gate job in verify.yml', () => {
  it('reports the context name main requires', () => {
    expect(gate.name).toBe('qa-suite');
  });

  it('waits for the router and the QA matrix', () => {
    expect((gate.needs ?? []).toSorted()).toEqual(['qa-suite', 'scope']);
  });

  it('runs even when a dependency failed', () => {
    expect(gate.if).toBe('always()');
  });

  it('passes the dependency results through env, not the script', () => {
    expect(step.env).toMatchObject({
      SCOPE: '${{ needs.scope.result }}',
      SHARDS: "${{ needs['qa-suite'].result }}",
    });
    expect(script).not.toContain('${{');
  });

  it('fails when the router did not succeed', () => {
    expect(script).toMatch(/\[ "\$SCOPE" = "success" \] \|\| \{[^}]*exit 1; \}/);
    expect(runGate('failure', 'success').status).toBe(1);
    expect(runGate('failure', 'skipped').status).toBe(1);
  });

  it('passes only a succeeded or skipped matrix', () => {
    expect(script).toMatch(/^\s*success\|skipped\)/m);
    expect(script).toMatch(/^\s*\*\)[^\n]*exit 1/m);
    expect(runGate('success', 'success').status).toBe(0);
    expect(runGate('success', 'skipped').status).toBe(0);
    expect(runGate('success', 'failure').status).toBe(1);
    expect(runGate('success', 'cancelled').status).toBe(1);
  });
});
