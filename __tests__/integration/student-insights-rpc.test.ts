import { readFileSync } from 'node:fs';
import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  cleanupQuestions,
  cleanupQuizAttempts,
  cleanupTeacherAssignments,
  createServiceClient,
  seedGroupMembership,
  seedOrgMembership,
} from '#test/integration/helpers';
import {
  createTypedServiceClient,
  latestShippedFunction,
  requiredAt,
} from '#test/integration/test-utils';

// #657: get_student_insights is SECURITY INVOKER and refuses to run for another user. A real seed
// student signs in with the anon key, the path a browser takes.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const STUDENT_ID = '00000000-0000-4000-8001-000000000005'; // student1@dev.local
const OTHER_USER_ID = '00000000-0000-4000-8001-000000000003';

/** Shape of `get_student_insights` — only the fields these tests read. */
type Insights = {
  days: number;
  studyTime: {
    totalMs: number;
    activeDays: number;
    avgMsPerActiveDay: number;
    byDay: Array<{ date: string; ms: number }>;
    byWeekday: number[];
  };
  mastery: Array<{
    topicId: string;
    name: string;
    quizAnswers: number;
    quizAccuracy: number | null;
    flashcardReviews: number;
    flashcardAccuracy: number | null;
    accuracy: number;
  }>;
  retention: Array<{ bucket: string; reviews: number; accuracy: number | null }>;
};

describe('get_student_insights (#657)', () => {
  let student: SupabaseClient<Database>;

  beforeAll(async () => {
    student = createClient<Database>(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await student.auth.signInWithPassword({
      email: 'student1@dev.local',
      password: 'pass',
    });
    if (error) throw new Error(`sign-in failed: ${error.message}`);
  });

  it('answers the three blocks for the caller', async () => {
    const { data, error } = await student.rpc('get_student_insights', {
      p_user_id: STUDENT_ID,
      p_days: 30,
    });

    expect(error).toBeNull();
    const insightsData = asJson<Insights>(data);
    expect(insightsData.days).toBe(30);
    expect(Array.isArray(insightsData.mastery)).toBe(true);
    expect(insightsData.studyTime.byWeekday).toHaveLength(7);
    expect(insightsData.retention.map((b) => b.bucket)).toEqual([
      'd0',
      'd1',
      'd2_3',
      'd4_7',
      'd8_14',
      'd15_30',
      'd31_plus',
    ]);
  });

  it('keeps the window between 1 and 365 days', async () => {
    const wide = await student.rpc('get_student_insights', { p_user_id: STUDENT_ID, p_days: 9999 });
    const narrow = await student.rpc('get_student_insights', {
      p_user_id: STUDENT_ID,
      p_days: 0,
    });

    expect(asJson<Insights>(wide.data).days).toBe(365);
    expect(asJson<Insights>(narrow.data).days).toBe(1);
  });

  it('refuses to run for another user (42501)', async () => {
    const { error } = await student.rpc('get_student_insights', {
      p_user_id: OTHER_USER_ID,
      p_days: 30,
    });

    expect(error?.code).toBe('42501');
  });
});

// The rules the statistics rest on, proven with rows built here. Everything belongs to a
// throwaway student (created and deleted by this file), so the numbers are exact instead of a
// delta against the seed and nothing the file writes outlives it:
//  * mastery leaves out assignment attempts (a teacher may withhold their results), even after
//    the assignment is deleted, and open questions (an ungraded free-text answer is stored
//    `is_correct = false`);
//  * study time counts both flashcard sessions and quizzes, assignment quizzes included, and
//    caps every source at two hours;
//  * the weekday series is ISO (index 0 = Monday);
//  * the retention curve buckets the gap to the previous review of the same card and anchors
//    it to a review that may lie outside the window.

/** ISO weekday index (0 = Monday) of a UTC date. */
function weekday(date: Date): number {
  return (date.getUTCDay() + 6) % 7;
}

describe('get_student_insights rules (#657 review)', () => {
  const service = createTypedServiceClient();
  const TEACHER_ID = '00000000-0000-4000-8001-000000000003';
  const ORG = '00000000-0000-4000-8000-000000000001';
  const MARK = `zz657-${Date.now()}`;
  const EMAIL = `${MARK}@dev.local`;
  const PASSWORD = 'zz657-pass';
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const now = new Date();
  // The most recent Monday at noon UTC; today when it is Monday and already past noon.
  const monday = new Date(now);
  monday.setUTCHours(12, 0, 0, 0);
  let onMostRecentMonday = false;
  while (!onMostRecentMonday) {
    onMostRecentMonday = weekday(monday) === 0 && monday <= now;
    if (!onMostRecentMonday) monday.setUTCDate(monday.getUTCDate() - 1);
  }

  let student: SupabaseClient<Database>;
  let studentId = '';
  let quizTopic = '';
  let cardTopic = '';

  const insights = async () => {
    const { data, error } = await student.rpc('get_student_insights', {
      p_user_id: studentId,
      p_days: 30,
    });
    expect(error).toBeNull();
    return asJson<Insights>(data);
  };
  const daysAgo = (days: number) => new Date(now.getTime() - days * DAY).toISOString();

  beforeAll(async () => {
    const { data: created, error: userError } = await service.auth.admin.createUser({
      email: EMAIL,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: { account_type: 'student' },
      user_metadata: { name: MARK, account_type: 'student' },
    });
    if (userError) throw new Error(`createUser failed: ${userError.message}`);
    studentId = created.user.id;

    student = createClient<Database>(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: signInError } = await student.auth.signInWithPassword({
      email: EMAIL,
      password: PASSWORD,
    });
    if (signInError) throw new Error(`sign-in failed: ${signInError.message}`);

    // Topics and questions owned by the student, so the RPC's SECURITY INVOKER reads see them.
    const { data: topics, error: topicError } = await service
      .from('topics')
      .insert([
        { name: `${MARK} quiz`, created_by: studentId, visibility: 'personal' },
        { name: `${MARK} cards`, created_by: studentId, visibility: 'personal' },
      ])
      .select('id, name');
    if (topicError) throw topicError;
    quizTopic = topics.find((topic) => topic.name === `${MARK} quiz`)!.id;
    cardTopic = topics.find((topic) => topic.name === `${MARK} cards`)!.id;

    const question = (
      type: 'mcq' | 'open',
    ): Omit<Database['public']['Tables']['questions']['Insert'], 'bank_id'> => ({
      type,
      content: `${MARK}-${type}`,
      created_by: studentId,
      visibility: 'personal',
    });
    const { data: bank, error: bankError } = await service
      .from('question_banks')
      .insert({ created_by: studentId, name: MARK, visibility: 'personal' })
      .select('id')
      .single();
    if (bankError) throw bankError;
    const { data: questions, error: qError } = await service
      .from('questions')
      .insert([
        { ...question('mcq'), bank_id: bank.id },
        { ...question('open'), bank_id: bank.id },
      ])
      .select('id, type');
    if (qError) throw qError;
    const mcq = questions.find((q) => q.type === 'mcq')!.id;
    const open = questions.find((q) => q.type === 'open')!.id;
    await service
      .from('question_topic_assignments')
      .insert([mcq, open].map((question_id) => ({ question_id, topic_id: quizTopic })));

    const { data: deck, error: deckError } = await service
      .from('flashcard_decks')
      .insert({ created_by: studentId, name: MARK, visibility: 'personal' })
      .select('id')
      .single();
    if (deckError) throw deckError;
    const card = (n: number): Database['public']['Tables']['flashcards']['Insert'] => ({
      created_by: studentId,
      deck_id: deck.id,
      front: `${MARK} ${n}`,
      back: `${MARK} ${n}`,
      visibility: 'personal',
    });
    const { data: cards, error: cardError } = await service
      .from('flashcards')
      .insert([card(1), card(2), card(3)])
      .select('id, front');
    if (cardError) throw cardError;
    const cardA = cards.find((c) => c.front === `${MARK} 1`)!.id;
    const cardB = cards.find((c) => c.front === `${MARK} 2`)!.id;
    const cardC = cards.find((c) => c.front === `${MARK} 3`)!.id;
    await service.from('flashcard_topic_assignments').insert([
      { flashcard_id: cardA, topic_id: quizTopic },
      { flashcard_id: cardB, topic_id: cardTopic },
    ]);

    const createAssignment = async () => {
      const { data, error } = await service
        .from('teacher_assignments')
        .insert({ created_by: TEACHER_ID, organization_id: ORG, title: MARK })
        .select('id')
        .single();
      if (error) throw error;
      return data.id;
    };
    const assignment = await createAssignment();
    // An assignment deleted after the attempt was taken: the FK nulls `assignment_id`, only
    // the durable marker keeps the attempt out of the mastery.
    const deletedAssignment = await createAssignment();

    const finished = (ms: number, extra: Record<string, unknown> = {}) => ({
      user_id: studentId,
      config: { marker: MARK },
      started_at: new Date(now.getTime() - ms).toISOString(),
      completed_at: now.toISOString(),
      ...extra,
    });
    const { data: attempts, error: tError } = await service
      .from('quiz_attempts')
      .insert([
        finished(60_000), // practice: 1 min
        finished(30_000, { assignment_id: assignment }),
        finished(20_000, { assignment_id: deletedAssignment }),
        // 8 h elapsed: the quiz half of the two-hour cap
        finished(8 * HOUR, { assignment_id: assignment }),
      ])
      .select('id, assignment_id, is_assignment_attempt');
    if (tError) throw tError;
    const practice = attempts.find((a) => !a.is_assignment_attempt)!.id;
    const assignmentAttempt = attempts.find((a) => a.assignment_id === assignment)!.id;
    const orphan = attempts.find((a) => a.assignment_id === deletedAssignment)!.id;
    // The mastery reads the stored type (#1605), so every fixture row carries the type the
    // submit path writes; `is_correct` stays the signal each case turns on.
    const { error: sError } = await service.from('student_answers').insert([
      { attempt_id: practice, question_id: mcq, question_type: 'mcq', is_correct: true },
      { attempt_id: practice, question_id: open, question_type: 'open', is_correct: true },
      { attempt_id: assignmentAttempt, question_id: mcq, question_type: 'mcq', is_correct: true },
      { attempt_id: orphan, question_id: mcq, question_type: 'mcq', is_correct: true },
    ]);
    if (sError) throw sError;

    // Deleting the assignment nulls `assignment_id` on the finished attempt (ON DELETE SET NULL).
    const { error: delError } = await service
      .from('teacher_assignments')
      .delete()
      .eq('id', deletedAssignment);
    if (delError) throw delError;

    const session = (completed: Date, ms: number) => ({
      user_id: studentId,
      started_at: new Date(completed.getTime() - ms).toISOString(),
      completed_at: completed.toISOString(),
      duration_ms: ms,
      cards_studied: 657,
      mode: 'review',
    });
    const { error: fError } = await service
      .from('flashcard_study_sessions')
      .insert([session(now, 8 * HOUR), session(monday, 600_000)]);
    if (fError) throw fError;

    // cardA: a 31-day gap anchored on a review outside the window, then 1, 2, 4 and 8 days.
    // cardB: a single 15-day gap. cardC: one review only, so no gap at all.
    const review = (flashcard_id: string, days: number, was_correct: boolean) => ({
      user_id: studentId,
      flashcard_id,
      was_correct,
      practiced_at: daysAgo(days),
    });
    const { error: rError } = await service
      .from('flashcard_practice')
      .insert([
        review(cardA, 60, true),
        review(cardA, 29, true),
        review(cardA, 28, false),
        review(cardA, 26, true),
        review(cardA, 22, true),
        review(cardA, 14, false),
        review(cardB, 16, true),
        review(cardB, 1, true),
        review(cardC, 3, true),
      ]);
    if (rError) throw rError;
  });

  afterAll(async () => {
    await service.from('teacher_assignments').delete().eq('title', MARK);
    // Cascades the profile and everything the student owns: attempts, answers, sessions,
    // reviews, cards, decks, topics, questions and the daily-activity rows the triggers wrote.
    if (studentId) await service.auth.admin.deleteUser(studentId);
  });

  it('caps every study-time source at two hours and counts assignment quizzes', async () => {
    const data = await insights();

    // 8 h session -> 2 h, a 10 min session, a 1 min practice quiz, a 30 s and a 20 s
    // assignment quiz, and an 8 h assignment quiz -> 2 h
    const total = 15_110_000;
    expect(data.studyTime.totalMs).toBe(total);
    const activeDays = new Set([now.toISOString().slice(0, 10), monday.toISOString().slice(0, 10)])
      .size;
    expect(data.studyTime.activeDays).toBe(activeDays);
    expect(data.studyTime.avgMsPerActiveDay).toBe(Math.round(total / activeDays));
  });

  it('buckets the weekdays ISO style, Monday first', async () => {
    const data = await insights();
    const expected = [0, 0, 0, 0, 0, 0, 0];
    expected[weekday(now)] = (expected[weekday(now)] ?? 0) + 14_510_000;
    expected[weekday(monday)] = (expected[weekday(monday)] ?? 0) + 600_000;

    expect(data.studyTime.byWeekday).toEqual(expected);
  });

  it('counts quiz answers and card reviews per topic, but no assignment or open answer', async () => {
    const data = await insights();

    expect(data.mastery).toEqual([
      {
        topicId: quizTopic,
        name: `${MARK} quiz`,
        // the one practice answer; the assignment and deleted-assignment answers add nothing
        quizAnswers: 1,
        quizAccuracy: 100,
        // cardA: five reviews in the window, three of them correct
        flashcardReviews: 5,
        flashcardAccuracy: 60,
        accuracy: 67,
      },
      {
        topicId: cardTopic,
        name: `${MARK} cards`,
        quizAnswers: 0,
        quizAccuracy: null,
        flashcardReviews: 2,
        flashcardAccuracy: 100,
        accuracy: 100,
      },
    ]);
  });

  const select = () =>
    service
      .from('quiz_attempts')
      .select('id, assignment_id, is_assignment_attempt')
      .eq('config->>marker', MARK);

  it('keeps the assignment marker database-controlled, so a client cannot flip it', async () => {
    const { data: rows, error } = await select();
    if (error) throw error;
    const practice = rows.find((row) => !row.assignment_id && !row.is_assignment_attempt)!;
    const assignmentAttempt = rows.find((row) => row.is_assignment_attempt)!;

    // The student can update their own attempt through PostgREST (RLS FOR ALL); the trigger
    // keeps the stored provenance. `.select()` proves the write reached the row instead of
    // being filtered by RLS, which would make this test vacuous.
    const { data: touchedPractice, error: practiceError } = await student
      .from('quiz_attempts')
      .update({ is_assignment_attempt: true })
      .eq('id', practice.id)
      .select('id');
    expect(practiceError).toBeNull();
    expect(touchedPractice).toHaveLength(1);
    const { data: touchedAssignment, error: assignmentError } = await student
      .from('quiz_attempts')
      .update({ is_assignment_attempt: false })
      .eq('id', assignmentAttempt.id)
      .select('id');
    expect(assignmentError).toBeNull();
    expect(touchedAssignment).toHaveLength(1);

    const { data: after } = await select();
    expect(after!.find((row) => row.id === practice.id)!.is_assignment_attempt).toBe(false);
    expect(after!.find((row) => row.id === assignmentAttempt.id)!.is_assignment_attempt).toBe(true);
  });

  it('buckets the retention curve by the gap to the previous review, and keeps empty buckets', async () => {
    const data = await insights();

    expect(data.retention).toEqual([
      { bucket: 'd0', reviews: 0, accuracy: null },
      // cardA, 28 days ago (one day after its 29-day review): wrong
      { bucket: 'd1', reviews: 1, accuracy: 0 },
      { bucket: 'd2_3', reviews: 1, accuracy: 100 },
      { bucket: 'd4_7', reviews: 1, accuracy: 100 },
      { bucket: 'd8_14', reviews: 1, accuracy: 0 },
      // cardB, yesterday (15 days after its first review)
      { bucket: 'd15_30', reviews: 1, accuracy: 100 },
      // cardA, 29 days ago: its previous review is 60 days old, outside the window
      { bucket: 'd31_plus', reviews: 1, accuracy: 100 },
    ]);
    // cardC was reviewed once, so it has no gap; cardA's first review is out of the window.
    expect(data.retention.reduce((sum, bucket) => sum + bucket.reviews, 0)).toBe(6);
  });
});

// #1605: a published assessment seals an item by hiding its `questions` row from the targeted
// learner. The RPC is SECURITY INVOKER, so the seal reached two reads of the mastery block: the
// `questions` join that filtered open answers, and the `question_topic_assignments` join that
// attributed an answer to a topic. Both read the sealed row. The aggregate must not move while
// the window is open. The fixture is asserted to seal the item for the signed-in student, so a
// service-role client (which ignores RLS) cannot pass it.

const PAST = () => new Date(Date.now() - 60_000).toISOString();
const FUTURE = () => new Date(Date.now() + 2 * 86_400_000).toISOString();

/** The caller's own `mastery` block, decoded from the RPC's `jsonb`. */
async function mastery(
  client: SupabaseClient<Database>,
  userId: string,
): Promise<Insights['mastery']> {
  const { data, error } = await client.rpc('get_student_insights', {
    p_user_id: userId,
    p_days: 30,
  });
  expect(error).toBeNull();
  return asJson<Insights>(data).mastery;
}

/** `public.rls_caller_answered_question` under a chosen caller's JWT claims. */
async function callerAnswered(userId: string, questionId: string): Promise<boolean> {
  const dbUrl = process.env.SUPABASE_DB_URL;
  if (!dbUrl) throw new Error('the predicate assertion needs SUPABASE_DB_URL');
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  try {
    const rows = await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`;
      return tx<{ answered: boolean }[]>`
        select public.rls_caller_answered_question(${questionId}) as answered
      `;
    });
    return requiredAt(rows, 0, 'the predicate row').answered;
  } finally {
    await sql.end();
  }
}

describe('get_student_insights keeps a sealed practice answer (#1605)', () => {
  const service = createServiceClient();
  const PASSWORD = 'Seed4Test!';
  const stamp = Date.now();
  const PREFIX = `zz1605-${stamp}`;

  const MIGRATION = 'supabase/migrations/20261129120000_student_insights_seal_independent.sql';
  const MIGRATION_SOURCE = readFileSync(MIGRATION, 'utf8');

  /**
   * The index just past the `;` that ends the statement at `start`. A plain `');'` search would
   * stop at the first nested `);` inside the policy, and the truncated text can still parse, so
   * the test would install less than it claims. Parentheses, quotes and dollar quotes decide
   * which `;` counts.
   */
  function statementEnd(source: string, start: number): number {
    let depth = 0;
    let quote: "'" | '"' | null = null;
    let tag: string | null = null;
    for (let i = start; i < source.length; i += 1) {
      const ch = source.charAt(i);
      if (tag !== null) {
        if (source.startsWith(tag, i)) {
          i += tag.length - 1;
          tag = null;
        }
        continue;
      }
      if (quote !== null) {
        if (ch === quote && source.charAt(i + 1) === quote) {
          i += 1;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === '$') {
        const dollar = /^\$([A-Za-z_]*)\$/.exec(source.slice(i));
        if (dollar !== null) {
          tag = dollar[0];
          i += tag.length - 1;
          continue;
        }
      }
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ';' && depth === 0) return i + 1;
    }
    throw new Error(`${MIGRATION} has no end for the policy statement at ${start}`);
  }

  /**
   * Install the shipped function and the shipped policy over the direct connection. A copy here
   * could pass while production ships something else, and a mutation to either statement has to
   * reach the database to turn this suite red.
   */
  async function installShippedDefinition(): Promise<void> {
    const dbUrl = process.env.SUPABASE_DB_URL;
    if (!dbUrl) {
      throw new Error(
        'student-insights-rpc installs its function from the migration: run it through ' +
          '`bun run env:run -- bunx vitest run __tests__/integration/student-insights-rpc.test.ts`',
      );
    }
    const predicateStart = MIGRATION_SOURCE.indexOf(
      'CREATE OR REPLACE FUNCTION public.rls_caller_answered_question',
    );
    const policyCreated = MIGRATION_SOURCE.indexOf('CREATE POLICY "Answered question topic links"');
    if (predicateStart < 0 || policyCreated < 0) {
      throw new Error(`${MIGRATION} no longer creates the answered-question topic link policy`);
    }
    // The tail from the predicate's CREATE through the policy's end carries the predicate's
    // REVOKE/GRANT too, so a fresh database never keeps the default PUBLIC execute.
    const sealDefinition = MIGRATION_SOURCE.slice(
      predicateStart,
      statementEnd(MIGRATION_SOURCE, policyCreated),
    );

    const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
    try {
      // One transaction, so a parallel suite never reads the table between the policy's DROP
      // and its CREATE.
      await sql.begin(async (tx) => {
        await tx.unsafe(latestShippedFunction('get_student_insights'));
        await tx.unsafe(sealDefinition);
      });
    } finally {
      await sql.end();
    }
  }

  let teacher!: BeforeResult;
  let student!: BeforeResult;
  let secondStudent!: BeforeResult;
  let session: SupabaseClient<Database>;
  let orgId = '';
  let groupId = '';
  let topicId = '';
  let sealedQuestion = '';
  let openQuestion = '';
  let secondStudentQuestion = '';
  let unansweredQuestion = '';
  let assignmentId = '';
  let attemptId = '';

  /** The item ids the signed-in student's own client can read. */
  const visibleToStudent = async (ids: string[] = []): Promise<string[]> => {
    const { data, error } = await session
      .from('questions')
      .select('id')
      .in('id', [sealedQuestion, openQuestion, ...ids]);
    if (error) throw new Error(`question read: ${error.message}`);
    return asJson<{ id: string }[]>(data)
      .map((row) => row.id)
      .toSorted();
  };

  /** The topic links the signed-in student's own client can read among `ids`. */
  const visibleLinks = async (ids: string[]): Promise<string[]> => {
    const { data, error } = await session
      .from('question_topic_assignments')
      .select('question_id')
      .in('question_id', ids);
    if (error) throw new Error(`topic link read: ${error.message}`);
    return asJson<{ question_id: string }[]>(data)
      .map((row) => row.question_id)
      .toSorted();
  };

  beforeAll(async () => {
    await installShippedDefinition();
    teacher = await before({ role: 'educator', org: true, groups: 1 });
    student = await before({ role: 'student' });
    secondStudent = await before({ role: 'student' });
    if (!teacher.orgId) throw new Error('the teacher fixture has no organisation');
    orgId = teacher.orgId;
    groupId = requiredAt(teacher.groups, 0, 'the seeded group');

    const { data: memberRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    const memberRoleId = asJson<{ id: string }>(memberRole).id;
    for (const user of [student, secondStudent]) {
      await seedOrgMembership({
        organizationId: orgId,
        userId: user.user.id,
        orgRoleId: memberRoleId,
      });
      await seedGroupMembership({ groupId, userId: user.user.id, role: 'member' });
    }

    session = createClient<Database>(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: signInError } = await session.auth.signInWithPassword({
      email: student.user.email,
      password: PASSWORD,
    });
    if (signInError) throw new Error(`sign-in failed: ${signInError.message}`);

    // A personal topic the student owns, so the RPC's `topics` join sees it under the student's RLS.
    const { data: topic, error: topicError } = await service
      .from('topics')
      .insert({ name: `${PREFIX} topic`, created_by: student.user.id, visibility: 'personal' })
      .select('id')
      .single();
    if (topicError) throw topicError;
    topicId = asJson<{ id: string }>(topic).id;

    const { data: bank, error: bankError } = await service
      .from('question_banks')
      .insert({
        created_by: teacher.user.id,
        organization_id: orgId,
        name: PREFIX,
        visibility: 'group',
      })
      .select('id')
      .single();
    if (bankError) throw bankError;
    const { data: questions, error: questionError } = await service
      .from('questions')
      .insert([
        {
          type: 'mcq',
          content: `${PREFIX} sealed`,
          created_by: teacher.user.id,
          organization_id: orgId,
          bank_id: asJson<{ id: string }>(bank).id,
          visibility: 'group',
        },
        {
          type: 'open',
          content: `${PREFIX} open`,
          created_by: teacher.user.id,
          organization_id: orgId,
          bank_id: asJson<{ id: string }>(bank).id,
          visibility: 'group',
        },
        {
          type: 'mcq',
          content: `${PREFIX} answered by the other student`,
          created_by: teacher.user.id,
          organization_id: orgId,
          bank_id: asJson<{ id: string }>(bank).id,
          visibility: 'group',
        },
        {
          type: 'mcq',
          content: `${PREFIX} answered by nobody`,
          created_by: teacher.user.id,
          organization_id: orgId,
          bank_id: asJson<{ id: string }>(bank).id,
          visibility: 'group',
        },
      ])
      .select('id, content');
    if (questionError) throw questionError;
    const questionId = (content: string) =>
      asJson<{ id: string; content: string }[]>(questions).find((row) => row.content === content)!
        .id;
    sealedQuestion = questionId(`${PREFIX} sealed`);
    openQuestion = questionId(`${PREFIX} open`);
    secondStudentQuestion = questionId(`${PREFIX} answered by the other student`);
    unansweredQuestion = questionId(`${PREFIX} answered by nobody`);
    await service
      .from('question_topic_assignments')
      .insert(
        [sealedQuestion, openQuestion, secondStudentQuestion, unansweredQuestion].map(
          (question_id) => ({ question_id, topic_id: topicId }),
        ),
      );

    // A finished practice attempt: one correct closed answer and one open answer. The open row is
    // deliberately `is_correct = true`, so counting it would prove the filter reads the type.
    const { data: attempt, error: attemptError } = await service
      .from('quiz_attempts')
      .insert({
        user_id: student.user.id,
        organization_id: orgId,
        started_at: new Date(Date.now() - 600_000).toISOString(),
        completed_at: new Date().toISOString(),
        total_questions: 2,
      })
      .select('id')
      .single();
    if (attemptError) throw attemptError;
    attemptId = asJson<{ id: string }>(attempt).id;
    const { error: answerError } = await service.from('student_answers').insert([
      {
        attempt_id: attemptId,
        question_id: sealedQuestion,
        question_type: 'mcq',
        is_correct: true,
      },
      { attempt_id: attemptId, question_id: openQuestion, question_type: 'open', is_correct: true },
    ]);
    if (answerError) throw answerError;

    // The second student answers one sealed item; nothing answers the other. The first student
    // must see neither topic link once the run seals both items.
    const { data: otherAttempt, error: otherAttemptError } = await service
      .from('quiz_attempts')
      .insert({
        user_id: secondStudent.user.id,
        organization_id: orgId,
        started_at: new Date(Date.now() - 600_000).toISOString(),
        completed_at: new Date().toISOString(),
        total_questions: 1,
      })
      .select('id')
      .single();
    if (otherAttemptError) throw otherAttemptError;
    const { error: otherAnswerError } = await service.from('student_answers').insert({
      attempt_id: asJson<{ id: string }>(otherAttempt).id,
      question_id: secondStudentQuestion,
      question_type: 'mcq',
      is_correct: true,
    });
    if (otherAnswerError) throw otherAnswerError;

    // The seal: a published run that targets the student's group, with an open window.
    const { data: assignment, error: assignmentError } = await service
      .from('teacher_assignments')
      .insert({
        created_by: teacher.user.id,
        organization_id: orgId,
        title: PREFIX,
        status: 'published',
        start_time: PAST(),
        deadline: FUTURE(),
      })
      .select('id')
      .single();
    if (assignmentError) throw assignmentError;
    assignmentId = asJson<{ id: string }>(assignment).id;
    await service.from('assignment_questions').insert(
      [sealedQuestion, secondStudentQuestion, unansweredQuestion].map(
        (question_id, order_index) => ({
          assignment_id: assignmentId,
          question_id,
          order_index,
          points: 1,
        }),
      ),
    );
    await service
      .from('assignment_targets')
      .insert({ assignment_id: assignmentId, group_id: groupId });
  });

  afterAll(async () => {
    await service.from('question_topic_assignments').delete().eq('topic_id', topicId);
    await service.from('topics').delete().eq('id', topicId);
    await cleanupTeacherAssignments(teacher.user.id);
    await cleanupQuizAttempts(student.user.id);
    await cleanupQuizAttempts(secondStudent.user.id);
    await cleanupQuestions(teacher.user.id, PREFIX);
    await cleanupOrganizationDeep(orgId);
  });

  it('counts the sealed practice answer in mastery, and leaves the open answer out', async () => {
    expect(await visibleToStudent(), 'the live run hides the sealed item (R1)').toEqual([
      openQuestion,
    ]);

    const topic = (await mastery(session, student.user.id)).find((row) => row.topicId === topicId);
    expect(topic, 'the student still sees the topic of their own answer').toMatchObject({
      quizAnswers: 1,
      quizAccuracy: 100,
    });
    // The service role sees every row, so this pins the student's aggregate to the true one.
    expect(await mastery(service, student.user.id)).toEqual(
      await mastery(session, student.user.id),
    );
  });

  it("hides another student's answered sealed item from the caller's topic links", async () => {
    expect(
      await visibleToStudent([secondStudentQuestion, unansweredQuestion]),
      'the live run hides both extra items (R1)',
    ).toEqual([openQuestion]);
    expect(
      await visibleLinks([sealedQuestion]),
      'the caller still reads the topic link of the item they answered',
    ).toEqual([sealedQuestion]);
    expect(
      await visibleLinks([secondStudentQuestion]),
      "another student's answer must not unlock the link",
    ).toEqual([]);
  });

  it('hides the topic link of a sealed item the caller never answered', async () => {
    expect(await visibleLinks([unansweredQuestion])).toEqual([]);
  });

  it('answers the predicate for the caller only', async () => {
    expect(await callerAnswered(student.user.id, sealedQuestion)).toBe(true);
    expect(await callerAnswered(student.user.id, secondStudentQuestion)).toBe(false);
    expect(await callerAnswered(secondStudent.user.id, secondStudentQuestion)).toBe(true);
    expect(await callerAnswered(secondStudent.user.id, unansweredQuestion)).toBe(false);
  });

  it('keeps the same mastery once the window closes', async () => {
    await service.from('teacher_assignments').update({ deadline: PAST() }).eq('id', assignmentId);

    expect(await visibleToStudent(), 'the closed window serves the item').toEqual(
      [sealedQuestion, openQuestion].toSorted(),
    );
    expect(await mastery(session, student.user.id)).toEqual(
      await mastery(service, student.user.id),
    );
    expect(
      (await mastery(session, student.user.id)).find((row) => row.topicId === topicId),
    ).toMatchObject({ quizAnswers: 1, quizAccuracy: 100 });
  });
});
