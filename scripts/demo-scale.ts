/**
 * Demo scale helper — copies one seeded demo tenant's content rows.
 *
 * Usage:
 *   bun scripts/demo-scale.ts --yes                  # scale the English tenant to 30x
 *   bun scripts/demo-scale.ts --locale pl --yes      # scale the Polish tenant
 *   bun scripts/demo-scale.ts --copies 9 --yes       # add 9 copies (10x total)
 *   bun scripts/demo-scale.ts --dry-run              # print the plan, write nothing
 *   bun scripts/demo-scale.ts --json --yes           # machine-readable summary
 *
 * `--copies` is the number of extra copies, so the default 29 gives 30x total.
 * Scaled names carry a ` · <n>` suffix. The script refuses a tenant that
 * already has scaled groups. It copies collection content, groups, reports,
 * and their join rows; accounts and learning history stay as seeded.
 *
 * `--yes` is required because this writes rows. The database comes from
 * `SUPABASE_DB_URL`, `bunx supabase status --env`, or root `.env.local`.
 */
import { SQL } from 'bun';
import { join } from 'node:path';
import { fail, finish, flag, printJson, resolveDbUrl } from './seed/cli';

const USAGE = `usage: bun scripts/demo-scale.ts [--locale en|pl] [--copies N] [--yes] [--dry-run] [--json]
  --locale en|pl  demo tenant to scale (default: en)
  --copies N      extra copies to add (default: 29, for 30x total)
  --yes           confirm the database writes
  --dry-run       print the plan without a database connection`;

const TENANT_ORGS = {
  en: 'd0000000-0000-4000-8000-000000000001',
  pl: 'e0000000-0000-4000-8000-000000000001',
} as const;

type DemoLocale = keyof typeof TENANT_ORGS;

interface ScaleSummary {
  locale: DemoLocale;
  orgId: string;
  copies: number;
  totalMultiplier: number;
  topics: number;
  decks: number;
  flashcards: number;
  questionBanks: number;
  questions: number;
  quizzes: number;
  assignments: number;
  groups: number;
  reports: number;
}

function optionValue(args: string[], name: string, hint: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = args.find((arg) => arg.startsWith(prefix));
  if (inline !== undefined) {
    const value = inline.slice(prefix.length);
    if (!value) fail(`${USAGE}\n--${name} needs a value: ${hint}`);
    return value;
  }
  const index = args.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    fail(`${USAGE}\n--${name} needs a value: ${hint}`);
  }
  return value;
}

function readLocale(args: string[]): DemoLocale {
  const value = optionValue(args, 'locale', 'en or pl') ?? 'en';
  if (value !== 'en' && value !== 'pl') {
    fail(`${USAGE}\nunknown --locale "${value}": expected en or pl`);
  }
  return value;
}

function readCopies(args: string[]): number {
  const raw = optionValue(args, 'copies', 'an integer from 1 to 99') ?? '29';
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 99) {
    fail(`${USAGE}\n--copies must be an integer from 1 to 99 (got "${raw}")`);
  }
  return value;
}

/** The refusal message for a tenant that already has scaled groups. */
function scaledRefusal(existing: number, locale: DemoLocale, orgId: string): string | undefined {
  if (existing <= 0) return undefined;
  return (
    `demo-scale: tenant ${orgId} already has scaled groups; reset it with ` +
    `bun scripts/demo-seed.ts --locale ${locale} --yes before scaling again`
  );
}

function strayArgs(args: string[]): string[] {
  const flags = new Set(['--yes', '--dry-run', '--json', '--help']);
  const options = ['--locale', '--copies'];
  return args.filter(
    (arg, index) =>
      !flags.has(arg) &&
      !arg.startsWith('--locale=') &&
      !arg.startsWith('--copies=') &&
      !options.includes(arg) &&
      !options.includes(args[index - 1] ?? ''),
  );
}

function scaleSql(orgId: string, copies: number): { base: string; inserts: string } {
  const base = `
CREATE OR REPLACE FUNCTION pg_temp.demo_scale_uuid(seed text) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT (substr(h, 1, 12) || '4' || substr(h, 14, 3) || '8' || substr(h, 18, 15))::uuid
  FROM (SELECT md5(seed) AS h) s
$$;
CREATE TEMP TABLE base_topics ON COMMIT DROP AS
  SELECT * FROM public.topics WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_topic_groups ON COMMIT DROP AS
  SELECT tg.* FROM public.topic_groups tg JOIN base_topics t ON t.id = tg.topic_id;
CREATE TEMP TABLE base_decks ON COMMIT DROP AS
  SELECT * FROM public.flashcard_decks WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_deck_groups ON COMMIT DROP AS
  SELECT dg.* FROM public.deck_groups dg JOIN base_decks d ON d.id = dg.deck_id;
CREATE TEMP TABLE base_flashcards ON COMMIT DROP AS
  SELECT f.* FROM public.flashcards f JOIN base_decks d ON d.id = f.deck_id;
CREATE TEMP TABLE base_card_topics ON COMMIT DROP AS
  SELECT ft.* FROM public.flashcard_topic_assignments ft JOIN base_flashcards f ON f.id = ft.flashcard_id;
CREATE TEMP TABLE base_banks ON COMMIT DROP AS
  SELECT * FROM public.question_banks WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_bank_groups ON COMMIT DROP AS
  SELECT bg.* FROM public.bank_groups bg JOIN base_banks b ON b.id = bg.bank_id;
CREATE TEMP TABLE base_questions ON COMMIT DROP AS
  SELECT q.* FROM public.questions q JOIN base_banks b ON b.id = q.bank_id;
CREATE TEMP TABLE base_question_options ON COMMIT DROP AS
  SELECT o.* FROM public.question_options o JOIN base_questions q ON q.id = o.question_id;
CREATE TEMP TABLE base_question_topics ON COMMIT DROP AS
  SELECT qt.* FROM public.question_topic_assignments qt JOIN base_questions q ON q.id = qt.question_id;
CREATE TEMP TABLE base_quizzes ON COMMIT DROP AS
  SELECT * FROM public.quizzes WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_quiz_questions ON COMMIT DROP AS
  SELECT qq.* FROM public.quiz_questions qq JOIN base_quizzes q ON q.id = qq.quiz_id;
CREATE TEMP TABLE base_assignments ON COMMIT DROP AS
  SELECT * FROM public.teacher_assignments WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_assignment_questions ON COMMIT DROP AS
  SELECT aq.* FROM public.assignment_questions aq JOIN base_assignments a ON a.id = aq.assignment_id;
CREATE TEMP TABLE base_assignment_targets ON COMMIT DROP AS
  SELECT at.* FROM public.assignment_targets at JOIN base_assignments a ON a.id = at.assignment_id;
CREATE TEMP TABLE base_groups ON COMMIT DROP AS
  SELECT * FROM public.groups WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_group_members ON COMMIT DROP AS
  SELECT gm.* FROM public.group_members gm JOIN base_groups g ON g.id = gm.group_id;
CREATE TEMP TABLE base_reports ON COMMIT DROP AS
  SELECT * FROM public.question_reports WHERE organization_id = '${orgId}';
CREATE TEMP TABLE base_report_messages ON COMMIT DROP AS
  SELECT rm.* FROM public.question_report_messages rm JOIN base_reports r ON r.id = rm.report_id;
CREATE TEMP TABLE map_topic ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:topic:' || b.id || ':' || r) AS new_id
  FROM base_topics b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_deck ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:deck:' || b.id || ':' || r) AS new_id
  FROM base_decks b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_card ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:card:' || b.id || ':' || r) AS new_id
  FROM base_flashcards b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_bank ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:bank:' || b.id || ':' || r) AS new_id
  FROM base_banks b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_question ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:question:' || b.id || ':' || r) AS new_id
  FROM base_questions b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_quiz ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:quiz:' || b.id || ':' || r) AS new_id
  FROM base_quizzes b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_assignment ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:assignment:' || b.id || ':' || r) AS new_id
  FROM base_assignments b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_group ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:group:' || b.id || ':' || r) AS new_id
  FROM base_groups b CROSS JOIN generate_series(1, ${copies}) r;
CREATE TEMP TABLE map_report ON COMMIT DROP AS
  SELECT b.id AS old_id, r, pg_temp.demo_scale_uuid('scale:report:' || b.id || ':' || r) AS new_id
  FROM base_reports b CROSS JOIN generate_series(1, ${copies}) r;
`;

  const inserts = `
INSERT INTO public.topics (id, organization_id, created_by, name, created_at, visibility, updated_at)
SELECT m.new_id, t.organization_id, t.created_by, t.name || ' · ' || m.r, t.created_at, t.visibility, t.updated_at
FROM base_topics t JOIN map_topic m ON m.old_id = t.id;
INSERT INTO public.groups (id, organization_id, name, description, created_at, is_default, created_by)
SELECT m.new_id, g.organization_id, g.name || ' · ' || m.r, g.description, g.created_at, false, g.created_by
FROM base_groups g JOIN map_group m ON m.old_id = g.id;
INSERT INTO public.topic_groups (topic_id, group_id)
SELECT m.new_id, mg.new_id
FROM base_topic_groups tg
JOIN map_topic m ON m.old_id = tg.topic_id
JOIN map_group mg ON mg.old_id = tg.group_id AND mg.r = m.r;
INSERT INTO public.group_members (id, group_id, user_id, role, joined_at)
SELECT pg_temp.demo_scale_uuid('scale:gm:' || m.new_id || ':' || gm.user_id),
       m.new_id, gm.user_id, gm.role, gm.joined_at
FROM base_group_members gm JOIN map_group m ON m.old_id = gm.group_id;
INSERT INTO public.question_banks (id, organization_id, created_by, name, description, created_at, updated_at, visibility)
SELECT m.new_id, b.organization_id, b.created_by, b.name || ' · ' || m.r, b.description, b.created_at, b.updated_at, b.visibility
FROM base_banks b JOIN map_bank m ON m.old_id = b.id;
INSERT INTO public.bank_groups (bank_id, group_id)
SELECT m.new_id, mg.new_id
FROM base_bank_groups bg
JOIN map_bank m ON m.old_id = bg.bank_id
JOIN map_group mg ON mg.old_id = bg.group_id AND mg.r = m.r;
INSERT INTO public.questions (id, created_by, type, content, explanation, created_at, updated_at, organization_id, visibility, bank_id, status, version, model_answer)
SELECT qm.new_id, q.created_by, q.type, q.content, q.explanation, q.created_at, q.updated_at, q.organization_id, q.visibility, bm.new_id, q.status, q.version, q.model_answer
FROM base_questions q
JOIN map_question qm ON qm.old_id = q.id
JOIN map_bank bm ON bm.old_id = q.bank_id AND bm.r = qm.r;
INSERT INTO public.question_options (id, question_id, content, is_correct, order_index, match_group, match_side, spelling_answer)
SELECT pg_temp.demo_scale_uuid('scale:opt:' || o.id || ':' || qm.r),
       qm.new_id, o.content, o.is_correct, o.order_index, o.match_group, o.match_side, o.spelling_answer
FROM base_question_options o JOIN map_question qm ON qm.old_id = o.question_id;
INSERT INTO public.question_topic_assignments (question_id, topic_id)
SELECT qm.new_id, tm.new_id
FROM base_question_topics qt
JOIN map_question qm ON qm.old_id = qt.question_id
JOIN map_topic tm ON tm.old_id = qt.topic_id AND tm.r = qm.r;
INSERT INTO public.flashcard_decks (id, organization_id, created_by, name, description, created_at, updated_at, visibility)
SELECT m.new_id, d.organization_id, d.created_by, d.name || ' · ' || m.r, d.description, d.created_at, d.updated_at, d.visibility
FROM base_decks d JOIN map_deck m ON m.old_id = d.id;
INSERT INTO public.deck_groups (deck_id, group_id)
SELECT m.new_id, mg.new_id
FROM base_deck_groups dg
JOIN map_deck m ON m.old_id = dg.deck_id
JOIN map_group mg ON mg.old_id = dg.group_id AND mg.r = m.r;
INSERT INTO public.flashcards (id, organization_id, created_by, front, back, created_at, visibility, deck_id, question_id)
SELECT cm.new_id, f.organization_id, f.created_by, f.front, f.back, f.created_at, f.visibility, dm.new_id, qm.new_id
FROM base_flashcards f
JOIN map_card cm ON cm.old_id = f.id
JOIN map_deck dm ON dm.old_id = f.deck_id AND dm.r = cm.r
LEFT JOIN map_question qm ON qm.old_id = f.question_id AND qm.r = cm.r;
INSERT INTO public.flashcard_topic_assignments (flashcard_id, topic_id)
SELECT cm.new_id, tm.new_id
FROM base_card_topics ft
JOIN map_card cm ON cm.old_id = ft.flashcard_id
JOIN map_topic tm ON tm.old_id = ft.topic_id AND tm.r = cm.r;
INSERT INTO public.quizzes (id, organization_id, created_by, name, description, created_at, updated_at)
SELECT m.new_id, q.organization_id, q.created_by, q.name || ' · ' || m.r, q.description, q.created_at, q.updated_at
FROM base_quizzes q JOIN map_quiz m ON m.old_id = q.id;
INSERT INTO public.quiz_questions (quiz_id, question_id, order_index, points)
SELECT qm.new_id, mm.new_id, qq.order_index, qq.points
FROM base_quiz_questions qq
JOIN map_quiz qm ON qm.old_id = qq.quiz_id
JOIN map_question mm ON mm.old_id = qq.question_id AND mm.r = qm.r;
INSERT INTO public.teacher_assignments (
  id, organization_id, created_by, quiz_id, title, description, status,
  deadline, start_time, time_limit_min, shuffle_questions, shuffle_answers,
  show_results, max_attempts, passing_score, question_count, total_points,
  created_at, updated_at, seal_org_wide, closed_at, allow_same_item_retake,
  attempt_item_count, unseen_only
)
SELECT am.new_id, a.organization_id, a.created_by, qm.new_id, a.title || ' · ' || am.r, a.description, a.status,
       a.deadline, a.start_time, a.time_limit_min, a.shuffle_questions, a.shuffle_answers,
       a.show_results, a.max_attempts, a.passing_score, a.question_count, a.total_points,
       a.created_at, a.updated_at, a.seal_org_wide, a.closed_at, a.allow_same_item_retake,
       a.attempt_item_count, a.unseen_only
FROM base_assignments a
JOIN map_assignment am ON am.old_id = a.id
JOIN map_quiz qm ON qm.old_id = a.quiz_id AND qm.r = am.r;
INSERT INTO public.assignment_questions (
  id, assignment_id, question_id, order_index, points, snapshot, snapshot_key,
  snapshot_version, withhold_from_review, released_at, taught_item
)
SELECT pg_temp.demo_scale_uuid('scale:aq:' || aq.id || ':' || am.r),
       am.new_id, qm.new_id, aq.order_index, aq.points,
       CASE WHEN aq.snapshot IS NULL THEN NULL ELSE jsonb_build_object(
         'id', qm.new_id,
         'content', q.content,
         'type', q.type,
         'question_answers', COALESCE((
           SELECT jsonb_agg(
             jsonb_build_object(
               'id', pg_temp.demo_scale_uuid('scale:opt:' || o.id || ':' || am.r),
               'content', o.content,
               'order_index', o.order_index,
               'match_group', o.match_group,
               'match_side', o.match_side
             ) ORDER BY o.order_index, o.id
           )
           FROM base_question_options o
           WHERE o.question_id = aq.question_id
         ), '[]'::jsonb)
       ) END,
       CASE WHEN aq.snapshot_key IS NULL THEN NULL ELSE jsonb_build_object(
         'explanation', q.explanation,
         'modelAnswer', q.model_answer,
         'correctOptionIds', COALESCE((
           SELECT jsonb_agg(pg_temp.demo_scale_uuid('scale:opt:' || o.id || ':' || am.r))
           FROM base_question_options o
           WHERE o.question_id = aq.question_id AND o.is_correct
         ), '[]'::jsonb)
       ) END,
       aq.snapshot_version, aq.withhold_from_review, aq.released_at, aq.taught_item
FROM base_assignment_questions aq
JOIN map_assignment am ON am.old_id = aq.assignment_id
JOIN map_question qm ON qm.old_id = aq.question_id AND qm.r = am.r
JOIN base_questions q ON q.id = aq.question_id;
UPDATE public.teacher_assignments a
SET question_count = src.question_count, total_points = src.total_points
FROM base_assignments src
JOIN map_assignment am ON am.old_id = src.id
WHERE a.id = am.new_id;
INSERT INTO public.assignment_targets (id, assignment_id, group_id, student_id, assigned_at)
SELECT pg_temp.demo_scale_uuid('scale:target:' || at.id || ':' || am.r),
       am.new_id, mg.new_id, at.student_id, at.assigned_at
FROM base_assignment_targets at
JOIN map_assignment am ON am.old_id = at.assignment_id
LEFT JOIN map_group mg ON mg.old_id = at.group_id AND mg.r = am.r;
INSERT INTO public.question_reports (
  id, question_id, organization_id, reported_by, teacher_id,
  reporter_last_read_at, teacher_last_read_at, created_at, updated_at,
  group_id, status, resolved_at, resolved_by
)
SELECT mr.new_id, qm.new_id, r.organization_id, r.reported_by, r.teacher_id,
       r.reporter_last_read_at, r.teacher_last_read_at,
       r.created_at + (mr.r || ' minutes')::interval,
       r.updated_at + (mr.r || ' minutes')::interval,
       gm.new_id, r.status, r.resolved_at, r.resolved_by
FROM base_reports r
JOIN map_report mr ON mr.old_id = r.id
LEFT JOIN map_question qm ON qm.old_id = r.question_id AND qm.r = mr.r
LEFT JOIN map_group gm ON gm.old_id = r.group_id AND gm.r = mr.r;
INSERT INTO public.question_report_messages (id, report_id, sender_id, body, created_at)
SELECT pg_temp.demo_scale_uuid('scale:rm:' || rm.id || ':' || mr.r),
       mr.new_id, rm.sender_id, rm.body, rm.created_at + (mr.r || ' minutes')::interval
FROM base_report_messages rm JOIN map_report mr ON mr.old_id = rm.report_id;
`;

  return { base, inserts };
}

async function summarise(
  sql: SQL,
  orgId: string,
): Promise<Omit<ScaleSummary, 'locale' | 'orgId' | 'copies' | 'totalMultiplier'>> {
  const rows = await sql<
    Array<{
      topics: number;
      decks: number;
      flashcards: number;
      questionBanks: number;
      questions: number;
      quizzes: number;
      assignments: number;
      groups: number;
      reports: number;
    }>
  >`
    SELECT
      (SELECT count(*)::int FROM public.topics WHERE organization_id = ${orgId}) AS topics,
      (SELECT count(*)::int FROM public.flashcard_decks WHERE organization_id = ${orgId}) AS decks,
      (SELECT count(*)::int FROM public.flashcards WHERE organization_id = ${orgId}) AS flashcards,
      (SELECT count(*)::int FROM public.question_banks WHERE organization_id = ${orgId}) AS "questionBanks",
      (SELECT count(*)::int FROM public.questions WHERE organization_id = ${orgId}) AS questions,
      (SELECT count(*)::int FROM public.quizzes WHERE organization_id = ${orgId}) AS quizzes,
      (SELECT count(*)::int FROM public.teacher_assignments WHERE organization_id = ${orgId}) AS assignments,
      (SELECT count(*)::int FROM public.groups WHERE organization_id = ${orgId}) AS groups,
      (SELECT count(*)::int FROM public.question_reports WHERE organization_id = ${orgId}) AS reports
  `;
  const row = rows[0];
  if (!row) throw new Error('summary query returned no row');
  return row;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (flag(args, 'help')) {
    console.log(USAGE);
    await finish(undefined, 0);
  }

  const stray = strayArgs(args);
  if (stray.length > 0) {
    fail(`${USAGE}\nunknown argument(s): ${stray.join(' ')}`);
  }

  const locale = readLocale(args);
  const copies = readCopies(args);
  const orgId = TENANT_ORGS[locale];
  const dryRun = flag(args, 'dry-run');
  const confirmed = flag(args, 'yes');
  const jsonOnly = flag(args, 'json');

  const totalMultiplier = copies + 1;
  if (dryRun) {
    if (jsonOnly) {
      printJson({ dryRun: { locale, orgId, copies, totalMultiplier } });
    } else {
      console.log(
        `demo-scale: would add ${copies} copies of tenant ${orgId} (${totalMultiplier}x total)`,
      );
    }
    await finish(undefined, 0);
    return;
  }

  if (!confirmed) {
    fail(
      `demo-scale would add ${copies} copies of tenant ${orgId} (${totalMultiplier}x total).\n` +
        'This writes rows, so it needs --yes. Run with --dry-run to print the plan first.',
    );
  }

  const dbUrl = await resolveDbUrl(join(import.meta.dir, '..'));
  if (!dbUrl) {
    fail(
      'missing SUPABASE_DB_URL: start this checkout’s stack or export SUPABASE_DB_URL before scaling',
    );
  }

  const sql = new SQL(dbUrl, { max: 1 });
  try {
    const existing = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM public.groups
      WHERE organization_id = ${orgId} AND name LIKE '% · %'
    `;
    const refusal = scaledRefusal(existing[0]?.count ?? 0, locale, orgId);
    if (refusal) {
      console.error(refusal);
      await finish(sql, 1);
    }

    const { base, inserts } = scaleSql(orgId, copies);
    await sql.begin(async (tx) => {
      await tx.unsafe(base);
      await tx.unsafe(inserts);
    });

    const summary: ScaleSummary = {
      locale,
      orgId,
      copies,
      totalMultiplier,
      ...(await summarise(sql, orgId)),
    };
    if (jsonOnly) {
      printJson(summary);
    } else {
      console.log(
        [
          `demo-scale: ${locale} tenant ${orgId} scaled to ${totalMultiplier}x`,
          `  topics ${summary.topics}, decks ${summary.decks}, flashcards ${summary.flashcards}`,
          `  banks ${summary.questionBanks}, questions ${summary.questions}, quizzes ${summary.quizzes}`,
          `  assignments ${summary.assignments}, groups ${summary.groups}, reports ${summary.reports}`,
        ].join('\n'),
      );
    }
    await finish(sql, 0);
  } catch (error) {
    console.error(`demo-scale failed: ${(error as Error).message}`);
    await finish(sql, 2);
  }
}

if (import.meta.main) await main();
