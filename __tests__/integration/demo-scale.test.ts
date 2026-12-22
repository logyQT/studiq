import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORG_ID = 'd0000000-0000-4000-8000-000000000001';
const SOURCE_GROUP_ID = 'd0000000-0000-4000-8003-000000000001';
const REPORTER_ID = 'd0000000-0000-4000-8001-000000000004';
const TEACHER_ID = 'd0000000-0000-4000-8001-000000000002';
const GROUP_REPORT_ID = 'd0000000-0000-4000-8022-000000000001';
const QUESTION_REPORT_ID = 'd0000000-0000-4000-8022-000000000002';
const GROUP_MESSAGE_ID = 'd0000000-0000-4000-8022-000000000003';
const QUESTION_MESSAGE_ID = 'd0000000-0000-4000-8022-000000000004';
const TEST_TIMEOUT = 120_000;

const localDatabaseUrl = (() => {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) return null;
  const { hostname } = new URL(raw);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? raw : null;
})();

function requireLocalDatabaseUrl(): string {
  if (!localDatabaseUrl) {
    throw new Error(
      "demo-scale needs SUPABASE_DB_URL pointing at this checkout's local Supabase. " +
        'Run through `bun run env:run -- bun run test:integration` against this worktree’s stack.',
    );
  }
  return localDatabaseUrl;
}

async function withSql<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

function runScript(script: string, args: string[]) {
  return spawnSync('bun', [join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, SUPABASE_DB_URL: requireLocalDatabaseUrl() },
  });
}

function reseedDemoTenant(): void {
  const result = runScript('demo-seed.ts', ['--locale', 'en', '--yes']);
  expect(result.status, result.stderr).toBe(0);
}

/** Insert one question-target report and one group-target report, each with a message, and link one card to a question. */
async function seedReportFixtures(sql: postgres.Sql): Promise<void> {
  const [question] = await sql<{ id: string }[]>`
    SELECT id FROM public.questions
    WHERE organization_id = ${ORG_ID}
    ORDER BY id LIMIT 1
  `;
  const [card] = await sql<{ id: string }[]>`
    SELECT id FROM public.flashcards
    WHERE organization_id = ${ORG_ID}
    ORDER BY id LIMIT 1
  `;
  if (!question || !card) throw new Error('demo tenant has no question or flashcard to link');

  await sql`UPDATE public.flashcards SET question_id = ${question.id} WHERE id = ${card.id}`;
  await sql`
    INSERT INTO public.question_reports (
      id, question_id, group_id, organization_id, reported_by, teacher_id,
      reporter_last_read_at, teacher_last_read_at, created_at, updated_at
    )
    VALUES
      (${GROUP_REPORT_ID}, NULL, ${SOURCE_GROUP_ID}, ${ORG_ID}, ${REPORTER_ID}, ${TEACHER_ID},
       now() - interval '1 day', now() - interval '1 day', now() - interval '1 day', now() - interval '1 day'),
      (${QUESTION_REPORT_ID}, ${question.id}, NULL, ${ORG_ID}, ${REPORTER_ID}, ${TEACHER_ID},
       now() - interval '1 day', now() - interval '1 day', now() - interval '1 day', now() - interval '1 day')
  `;
  await sql`
    INSERT INTO public.question_report_messages (id, report_id, sender_id, body, created_at)
    VALUES
      (${GROUP_MESSAGE_ID}, ${GROUP_REPORT_ID}, ${REPORTER_ID}, 'group report message', now() - interval '1 day'),
      (${QUESTION_MESSAGE_ID}, ${QUESTION_REPORT_ID}, ${REPORTER_ID}, 'question report message', now() - interval '1 day')
  `;
}

describe('demo-scale script', () => {
  beforeEach(async () => {
    reseedDemoTenant();
    await withSql(seedReportFixtures);
  }, TEST_TIMEOUT);

  afterAll(() => {
    reseedDemoTenant();
  }, TEST_TIMEOUT);

  it(
    'copies a seeded demo tenant with equal assignment counters, remapped references and group-target reports',
    async () => {
      const before = await withSql(async (sql) => {
        const counts = await sql<Record<string, number>[]>`
        SELECT
          (SELECT count(*)::int FROM public.topics WHERE organization_id = ${ORG_ID}) AS topics,
          (SELECT count(*)::int FROM public.topic_groups tg JOIN public.topics t ON t.id = tg.topic_id WHERE t.organization_id = ${ORG_ID}) AS topic_groups,
          (SELECT count(*)::int FROM public.groups WHERE organization_id = ${ORG_ID}) AS groups,
          (SELECT count(*)::int FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id WHERE g.organization_id = ${ORG_ID}) AS group_members,
          (SELECT count(*)::int FROM public.flashcard_decks WHERE organization_id = ${ORG_ID}) AS decks,
          (SELECT count(*)::int FROM public.deck_groups dg JOIN public.flashcard_decks d ON d.id = dg.deck_id WHERE d.organization_id = ${ORG_ID}) AS deck_groups,
          (SELECT count(*)::int FROM public.flashcards WHERE organization_id = ${ORG_ID}) AS flashcards,
          (SELECT count(*)::int FROM public.flashcard_topic_assignments ft JOIN public.flashcards f ON f.id = ft.flashcard_id WHERE f.organization_id = ${ORG_ID}) AS card_topics,
          (SELECT count(*)::int FROM public.question_banks WHERE organization_id = ${ORG_ID}) AS banks,
          (SELECT count(*)::int FROM public.bank_groups bg JOIN public.question_banks b ON b.id = bg.bank_id WHERE b.organization_id = ${ORG_ID}) AS bank_groups,
          (SELECT count(*)::int FROM public.questions WHERE organization_id = ${ORG_ID}) AS questions,
          (SELECT count(*)::int FROM public.question_options o JOIN public.questions q ON q.id = o.question_id WHERE q.organization_id = ${ORG_ID}) AS options,
          (SELECT count(*)::int FROM public.question_topic_assignments qt JOIN public.questions q ON q.id = qt.question_id WHERE q.organization_id = ${ORG_ID}) AS question_topics,
          (SELECT count(*)::int FROM public.quizzes WHERE organization_id = ${ORG_ID}) AS quizzes,
          (SELECT count(*)::int FROM public.quiz_questions qq JOIN public.quizzes q ON q.id = qq.quiz_id WHERE q.organization_id = ${ORG_ID}) AS quiz_questions,
          (SELECT count(*)::int FROM public.teacher_assignments WHERE organization_id = ${ORG_ID}) AS assignments,
          (SELECT count(*)::int FROM public.assignment_questions aq JOIN public.teacher_assignments a ON a.id = aq.assignment_id WHERE a.organization_id = ${ORG_ID}) AS assignment_questions,
          (SELECT count(*)::int FROM public.assignment_targets at JOIN public.teacher_assignments a ON a.id = at.assignment_id WHERE a.organization_id = ${ORG_ID}) AS assignment_targets,
          (SELECT count(*)::int FROM public.question_reports WHERE organization_id = ${ORG_ID}) AS reports,
          (SELECT count(*)::int FROM public.question_report_messages rm JOIN public.question_reports r ON r.id = rm.report_id WHERE r.organization_id = ${ORG_ID}) AS report_messages
      `;
        const assignments = await sql<
          { title: string; question_count: number; total_points: number }[]
        >`
        SELECT title, question_count, total_points
        FROM public.teacher_assignments
        WHERE organization_id = ${ORG_ID} AND title NOT LIKE '% · %'
        ORDER BY title
      `;
        return { counts: counts[0]!, assignments };
      });

      const result = runScript('demo-scale.ts', ['--copies', '1', '--yes', '--json']);
      expect(result.status, result.stderr).toBe(0);
      const summary = asJson<{ copies: number; totalMultiplier: number }>(
        JSON.parse(result.stdout),
      );
      expect(summary.copies).toBe(1);
      expect(summary.totalMultiplier).toBe(2);

      await withSql(async (sql) => {
        const after = await sql<Record<string, number>[]>`
        SELECT
          (SELECT count(*)::int FROM public.topics WHERE organization_id = ${ORG_ID}) AS topics,
          (SELECT count(*)::int FROM public.topic_groups tg JOIN public.topics t ON t.id = tg.topic_id WHERE t.organization_id = ${ORG_ID}) AS topic_groups,
          (SELECT count(*)::int FROM public.groups WHERE organization_id = ${ORG_ID}) AS groups,
          (SELECT count(*)::int FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id WHERE g.organization_id = ${ORG_ID}) AS group_members,
          (SELECT count(*)::int FROM public.flashcard_decks WHERE organization_id = ${ORG_ID}) AS decks,
          (SELECT count(*)::int FROM public.deck_groups dg JOIN public.flashcard_decks d ON d.id = dg.deck_id WHERE d.organization_id = ${ORG_ID}) AS deck_groups,
          (SELECT count(*)::int FROM public.flashcards WHERE organization_id = ${ORG_ID}) AS flashcards,
          (SELECT count(*)::int FROM public.flashcard_topic_assignments ft JOIN public.flashcards f ON f.id = ft.flashcard_id WHERE f.organization_id = ${ORG_ID}) AS card_topics,
          (SELECT count(*)::int FROM public.question_banks WHERE organization_id = ${ORG_ID}) AS banks,
          (SELECT count(*)::int FROM public.bank_groups bg JOIN public.question_banks b ON b.id = bg.bank_id WHERE b.organization_id = ${ORG_ID}) AS bank_groups,
          (SELECT count(*)::int FROM public.questions WHERE organization_id = ${ORG_ID}) AS questions,
          (SELECT count(*)::int FROM public.question_options o JOIN public.questions q ON q.id = o.question_id WHERE q.organization_id = ${ORG_ID}) AS options,
          (SELECT count(*)::int FROM public.question_topic_assignments qt JOIN public.questions q ON q.id = qt.question_id WHERE q.organization_id = ${ORG_ID}) AS question_topics,
          (SELECT count(*)::int FROM public.quizzes WHERE organization_id = ${ORG_ID}) AS quizzes,
          (SELECT count(*)::int FROM public.quiz_questions qq JOIN public.quizzes q ON q.id = qq.quiz_id WHERE q.organization_id = ${ORG_ID}) AS quiz_questions,
          (SELECT count(*)::int FROM public.teacher_assignments WHERE organization_id = ${ORG_ID}) AS assignments,
          (SELECT count(*)::int FROM public.assignment_questions aq JOIN public.teacher_assignments a ON a.id = aq.assignment_id WHERE a.organization_id = ${ORG_ID}) AS assignment_questions,
          (SELECT count(*)::int FROM public.assignment_targets at JOIN public.teacher_assignments a ON a.id = at.assignment_id WHERE a.organization_id = ${ORG_ID}) AS assignment_targets,
          (SELECT count(*)::int FROM public.question_reports WHERE organization_id = ${ORG_ID}) AS reports,
          (SELECT count(*)::int FROM public.question_report_messages rm JOIN public.question_reports r ON r.id = rm.report_id WHERE r.organization_id = ${ORG_ID}) AS report_messages
      `;
        for (const [table, value] of Object.entries(after[0]!)) {
          expect(value, `${table} row count doubles with one copy`).toBe(before.counts[table]! * 2);
        }

        const copiedAssignments = await sql<
          { title: string; question_count: number; total_points: number }[]
        >`
        SELECT title, question_count, total_points
        FROM public.teacher_assignments
        WHERE organization_id = ${ORG_ID} AND title LIKE '% · 1'
        ORDER BY title
      `;
        expect(copiedAssignments.length).toBe(before.assignments.length);
        const copiedByTitle = new Map(
          copiedAssignments.map((row) => [row.title.replace(/ · 1$/, ''), row]),
        );
        for (const source of before.assignments) {
          const copied = copiedByTitle.get(source.title);
          expect(copied, `copy of ${source.title}`).toBeDefined();
          expect(copied!.question_count, `${source.title} question_count`).toBe(
            source.question_count,
          );
          expect(copied!.total_points, `${source.title} total_points`).toBe(source.total_points);
        }

        const [topicGroups] = await sql<{ total: number; copied: number; source: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE g.name LIKE '% · 1')::int AS copied,
          count(*) FILTER (WHERE g.name NOT LIKE '% · %')::int AS source
        FROM public.topic_groups tg
        JOIN public.topics t ON t.id = tg.topic_id
        JOIN public.groups g ON g.id = tg.group_id
        WHERE t.organization_id = ${ORG_ID} AND t.name LIKE '% · 1'
      `;
        expect(topicGroups!.total).toBeGreaterThan(0);
        expect(topicGroups!.copied).toBe(topicGroups!.total);
        expect(topicGroups!.source).toBe(0);

        const [deckGroups] = await sql<{ total: number; copied: number; source: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE g.name LIKE '% · 1')::int AS copied,
          count(*) FILTER (WHERE g.name NOT LIKE '% · %')::int AS source
        FROM public.deck_groups dg
        JOIN public.flashcard_decks d ON d.id = dg.deck_id
        JOIN public.groups g ON g.id = dg.group_id
        WHERE d.organization_id = ${ORG_ID} AND d.name LIKE '% · 1'
      `;
        expect(deckGroups!.total).toBeGreaterThan(0);
        expect(deckGroups!.copied).toBe(deckGroups!.total);
        expect(deckGroups!.source).toBe(0);

        const [bankGroups] = await sql<{ total: number; copied: number; source: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE g.name LIKE '% · 1')::int AS copied,
          count(*) FILTER (WHERE g.name NOT LIKE '% · %')::int AS source
        FROM public.bank_groups bg
        JOIN public.question_banks b ON b.id = bg.bank_id
        JOIN public.groups g ON g.id = bg.group_id
        WHERE b.organization_id = ${ORG_ID} AND b.name LIKE '% · 1'
      `;
        expect(bankGroups!.total).toBeGreaterThan(0);
        expect(bankGroups!.copied).toBe(bankGroups!.total);
        expect(bankGroups!.source).toBe(0);

        const [targets] = await sql<{ total: number; copied: number; source: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE g.name LIKE '% · 1')::int AS copied,
          count(*) FILTER (WHERE g.name NOT LIKE '% · %')::int AS source
        FROM public.assignment_targets at
        JOIN public.teacher_assignments a ON a.id = at.assignment_id
        JOIN public.groups g ON g.id = at.group_id
        WHERE a.organization_id = ${ORG_ID} AND a.title LIKE '% · 1'
      `;
        expect(targets!.total).toBeGreaterThan(0);
        expect(targets!.copied).toBe(targets!.total);
        expect(targets!.source).toBe(0);

        const [assignmentQuestions] = await sql<
          { total: number; copied: number; source: number }[]
        >`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE b.name LIKE '% · 1')::int AS copied,
          count(*) FILTER (WHERE b.name NOT LIKE '% · %')::int AS source
        FROM public.assignment_questions aq
        JOIN public.teacher_assignments a ON a.id = aq.assignment_id
        JOIN public.questions q ON q.id = aq.question_id
        JOIN public.question_banks b ON b.id = q.bank_id
        WHERE a.organization_id = ${ORG_ID} AND a.title LIKE '% · 1'
      `;
        expect(assignmentQuestions!.total).toBeGreaterThan(0);
        expect(assignmentQuestions!.copied).toBe(assignmentQuestions!.total);
        expect(assignmentQuestions!.source).toBe(0);

        const [linkedCards] = await sql<{ total: number; copied: number; source: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE b.name LIKE '% · 1')::int AS copied,
          count(*) FILTER (WHERE b.name NOT LIKE '% · 1')::int AS source
        FROM public.flashcards f
        JOIN public.flashcard_decks d ON d.id = f.deck_id
        JOIN public.questions q ON q.id = f.question_id
        JOIN public.question_banks b ON b.id = q.bank_id
        WHERE f.organization_id = ${ORG_ID} AND d.name LIKE '% · 1'
      `;
        expect(linkedCards!.total).toBeGreaterThan(0);
        expect(linkedCards!.copied).toBe(linkedCards!.total);
        expect(linkedCards!.source).toBe(0);

        const [snapshots] = await sql<{ total: number; mismatches: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE
            aq.snapshot->>'id' <> aq.question_id::text
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements(aq.snapshot->'question_answers') elem
              WHERE NOT EXISTS (
                SELECT 1 FROM public.question_options o
                WHERE o.id = (elem->>'id')::uuid AND o.question_id = aq.question_id
              )
            )
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(aq.snapshot_key->'correctOptionIds') cid
              WHERE NOT EXISTS (
                SELECT 1 FROM public.question_options o
                WHERE o.id = cid::uuid AND o.question_id = aq.question_id AND o.is_correct
              )
            )
          )::int AS mismatches
        FROM public.assignment_questions aq
        JOIN public.teacher_assignments a ON a.id = aq.assignment_id
        WHERE a.organization_id = ${ORG_ID} AND a.title LIKE '% · 1' AND aq.snapshot IS NOT NULL
      `;
        expect(snapshots!.total).toBeGreaterThan(0);
        expect(snapshots!.mismatches).toBe(0);

        const copiedGroupReports = await sql<
          { id: string; group_id: string; question_id: string | null }[]
        >`
        SELECT r.id, r.group_id, r.question_id
        FROM public.question_reports r
        JOIN public.groups g ON g.id = r.group_id
        WHERE r.organization_id = ${ORG_ID} AND g.name LIKE '% · 1'
      `;
        expect(copiedGroupReports.length).toBe(1);
        expect(copiedGroupReports[0]!.question_id).toBeNull();
        expect(copiedGroupReports[0]!.group_id).not.toBe(SOURCE_GROUP_ID);

        const groupMessages = await sql<{ id: string; report_id: string; body: string }[]>`
        SELECT id, report_id, body FROM public.question_report_messages
        WHERE report_id = ${copiedGroupReports[0]!.id}
      `;
        expect(groupMessages).toHaveLength(1);
        expect(groupMessages[0]!.body).toBe('group report message');
        expect(groupMessages[0]!.id).not.toBe(GROUP_MESSAGE_ID);

        const copiedQuestionReports = await sql<
          { id: string; question_id: string; group_id: string | null }[]
        >`
        SELECT r.id, r.question_id, r.group_id
        FROM public.question_reports r
        JOIN public.questions q ON q.id = r.question_id
        JOIN public.question_banks b ON b.id = q.bank_id
        WHERE r.organization_id = ${ORG_ID} AND b.name LIKE '% · 1'
      `;
        expect(copiedQuestionReports.length).toBe(1);
        expect(copiedQuestionReports[0]!.group_id).toBeNull();

        const questionMessages = await sql<{ id: string; report_id: string; body: string }[]>`
        SELECT id, report_id, body FROM public.question_report_messages
        WHERE report_id = ${copiedQuestionReports[0]!.id}
      `;
        expect(questionMessages).toHaveLength(1);
        expect(questionMessages[0]!.body).toBe('question report message');
        expect(questionMessages[0]!.id).not.toBe(QUESTION_MESSAGE_ID);
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'rolls back the whole copy when a copied row insert fails',
    async () => {
      const before = await withSql(async (sql) => {
        const [counts] = await sql<Record<string, number>[]>`
        SELECT
          (SELECT count(*)::int FROM public.topics WHERE organization_id = ${ORG_ID}) AS topics,
          (SELECT count(*)::int FROM public.groups WHERE organization_id = ${ORG_ID}) AS groups,
          (SELECT count(*)::int FROM public.flashcard_decks WHERE organization_id = ${ORG_ID}) AS decks,
          (SELECT count(*)::int FROM public.questions WHERE organization_id = ${ORG_ID}) AS questions,
          (SELECT count(*)::int FROM public.teacher_assignments WHERE organization_id = ${ORG_ID}) AS assignments
      `;
        const [collision] = await sql<{ id: string }[]>`
        SELECT (substr(h, 1, 12) || '4' || substr(h, 14, 3) || '8' || substr(h, 18, 15))::uuid AS id
        FROM (SELECT md5(${`scale:rm:${GROUP_MESSAGE_ID}:1`}) AS h) s
      `;
        await sql`
        INSERT INTO public.question_report_messages (id, report_id, sender_id, body, created_at)
        VALUES (${collision!.id}, ${GROUP_REPORT_ID}, ${REPORTER_ID}, 'collision', now())
      `;
        return { counts: counts!, collisionId: collision!.id };
      });

      const result = runScript('demo-scale.ts', ['--copies', '1', '--yes']);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('question_report_messages_pkey');

      await withSql(async (sql) => {
        const [scaledGroups] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM public.groups
        WHERE organization_id = ${ORG_ID} AND name LIKE '% · %'
      `;
        expect(scaledGroups!.count).toBe(0);

        const [counts] = await sql<Record<string, number>[]>`
        SELECT
          (SELECT count(*)::int FROM public.topics WHERE organization_id = ${ORG_ID}) AS topics,
          (SELECT count(*)::int FROM public.groups WHERE organization_id = ${ORG_ID}) AS groups,
          (SELECT count(*)::int FROM public.flashcard_decks WHERE organization_id = ${ORG_ID}) AS decks,
          (SELECT count(*)::int FROM public.questions WHERE organization_id = ${ORG_ID}) AS questions,
          (SELECT count(*)::int FROM public.teacher_assignments WHERE organization_id = ${ORG_ID}) AS assignments
      `;
        for (const [table, value] of Object.entries(counts!)) {
          expect(value, `${table} unchanged after rollback`).toBe(before.counts[table]!);
        }
        await sql`DELETE FROM public.question_report_messages WHERE id = ${before.collisionId}`;
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'refuses a tenant that already has scaled groups and names the reset path',
    async () => {
      const first = runScript('demo-scale.ts', ['--copies', '1', '--yes']);
      expect(first.status, first.stderr).toBe(0);

      const countsBefore = await withSql(async (sql) => {
        const [row] = await sql<{ groups: number; topics: number }[]>`
        SELECT
          (SELECT count(*)::int FROM public.groups WHERE organization_id = ${ORG_ID}) AS groups,
          (SELECT count(*)::int FROM public.topics WHERE organization_id = ${ORG_ID}) AS topics
      `;
        return row!;
      });

      const second = runScript('demo-scale.ts', ['--copies', '1', '--yes']);
      expect(second.status).toBe(1);
      expect(second.stderr).toContain(`tenant ${ORG_ID} already has scaled groups`);
      expect(second.stderr).toContain('bun scripts/demo-seed.ts --locale en --yes');

      await withSql(async (sql) => {
        const [row] = await sql<{ groups: number; topics: number }[]>`
        SELECT
          (SELECT count(*)::int FROM public.groups WHERE organization_id = ${ORG_ID}) AS groups,
          (SELECT count(*)::int FROM public.topics WHERE organization_id = ${ORG_ID}) AS topics
      `;
        expect(row).toEqual(countsBefore);
      });
    },
    TEST_TIMEOUT,
  );
});
