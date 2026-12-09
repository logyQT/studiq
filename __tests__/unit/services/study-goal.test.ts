import { AccountType, type RequestContext } from '@studiq/authz';
import { FlashcardPracticeController } from '@studiq/server/controllers/flashcard-practice.controller';
import { failure, success } from '@studiq/server/lib/service-result';
import {
  MAX_DAILY_REVIEW_GOAL,
  MAX_NEW_CARDS_PER_DAY,
  UpdateStudySettingsSchema,
  UserStudySettingsSchema,
} from '@studiq/server/models/study-settings.model';
import { FlashcardPracticeService } from '@studiq/server/services/flashcard-practice.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { asService } from '#test/helpers/service-double';
import { asSupabaseClient } from '#test/helpers/supabase-double';
import { requiredValue } from '#test/mocks/recorded';
import { GOAL_PRESETS, goalProgress, MAX_GOAL, parseGoalInput } from '@/lib/goal-progress';

// #656: the daily review goal. The column and the chart line existed; nothing could set the
// goal and nothing showed progress towards it.
// #1352: the new cards per day were enforced everywhere, but a student could not change them.

vi.mock('@studiq/server/lib/authz', () => ({
  buildQueryFilter: vi.fn(() => ({})),
  Permission: { FLASHCARD_READ: 'flashcard.read' },
}));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `getSettings` answers `ServiceResult<unknown>`; this narrows the counter the test reads. */
function reviewedToday(data: unknown): unknown {
  if (!isRecord(data) || !('reviewedToday' in data)) throw new Error('expected reviewedToday');
  return data.reviewedToday;
}

const ctx: RequestContext = {
  userId: 'student-1',
  accountType: AccountType.STUDENT,
  traceId: 't',
  url: '',
  method: 'PUT',
  activeOrgId: null,
  orgRoleId: null,
  groupIds: [],
  permissionScopes: {},
};

describe('UpdateStudySettingsSchema', () => {
  it.each([0, 30, MAX_DAILY_REVIEW_GOAL])('accepts %d', (dailyReviewGoal) => {
    expect(UpdateStudySettingsSchema.safeParse({ dailyReviewGoal }).success).toBe(true);
  });

  it.each([
    ['negative', -1],
    ['too big', MAX_DAILY_REVIEW_GOAL + 1],
    ['fractional', 2.5],
    ['text', '30'],
    ['null', null],
  ])('rejects %s', (_name, dailyReviewGoal) => {
    expect(UpdateStudySettingsSchema.safeParse({ dailyReviewGoal }).success).toBe(false);
  });

  it.each([0, 20, MAX_NEW_CARDS_PER_DAY])('accepts %d new cards per day', (newCardsPerDay) => {
    expect(UpdateStudySettingsSchema.safeParse({ newCardsPerDay }).success).toBe(true);
  });

  it.each([
    ['negative', -1],
    ['too big', MAX_NEW_CARDS_PER_DAY + 1],
    ['fractional', 2.5],
    ['text', '20'],
    ['null', null],
    ['not a number', Number.NaN],
  ])('rejects %s new cards per day', (_name, newCardsPerDay) => {
    expect(UpdateStudySettingsSchema.safeParse({ newCardsPerDay }).success).toBe(false);
  });

  it.each([true, false])('accepts showRatingHints %s on its own', (showRatingHints) => {
    expect(UpdateStudySettingsSchema.parse({ showRatingHints })).toStrictEqual({ showRatingHints });
  });

  it.each([
    ['text', 'yes'],
    ['number', 1],
    ['null', null],
  ])('rejects showRatingHints as %s', (_name, showRatingHints) => {
    expect(UpdateStudySettingsSchema.safeParse({ showRatingHints }).success).toBe(false);
  });

  it('accepts one field or both, and keeps the one that is missing out of the result', () => {
    expect(UpdateStudySettingsSchema.parse({ newCardsPerDay: 60 })).toStrictEqual({
      newCardsPerDay: 60,
    });
    expect(UpdateStudySettingsSchema.parse({ dailyReviewGoal: 10 })).toStrictEqual({
      dailyReviewGoal: 10,
    });
    expect(
      UpdateStudySettingsSchema.parse({ dailyReviewGoal: 10, newCardsPerDay: 60 }),
    ).toStrictEqual({ dailyReviewGoal: 10, newCardsPerDay: 60 });
  });

  it.each([
    ['an empty body', {}],
    ['an undefined goal', { dailyReviewGoal: undefined }],
    ['an undefined limit', { newCardsPerDay: undefined }],
  ])('needs at least one field: refuses %s', (_name, body) => {
    expect(UpdateStudySettingsSchema.safeParse(body).success).toBe(false);
  });

  it('refuses a body with one valid and one invalid field', () => {
    expect(
      UpdateStudySettingsSchema.safeParse({ dailyReviewGoal: 10, newCardsPerDay: -1 }).success,
    ).toBe(false);
  });

  it('serves a paused limit of 0 in the response schema', () => {
    const served = {
      userId: '00000000-0000-4000-8000-000000000001',
      learningSteps: [1, 10],
      newCardsPerDay: 0,
      leechThreshold: 8,
      newCardsIntroduced: 0,
      dailyResetDate: '2026-12-01',
    };
    expect(UserStudySettingsSchema.safeParse(served).success).toBe(true);
  });

  it('ignores fields a student may not change', () => {
    const parsed = UpdateStudySettingsSchema.parse({ dailyReviewGoal: 5, leechThreshold: 1 });
    expect(parsed).toEqual({ dailyReviewGoal: 5 });
  });
});

type QueryResult = Record<string, unknown>;
type QueryChain = {
  select: Mock<(...args: unknown[]) => QueryChain>;
  eq: Mock<(...args: unknown[]) => QueryChain>;
  update: Mock<(...args: unknown[]) => QueryChain>;
  insert: Mock<(...args: unknown[]) => QueryChain>;
  order: Mock<(...args: unknown[]) => QueryChain>;
  limit: Mock<(...args: unknown[]) => QueryChain>;
  single: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  maybeSingle: Mock<(...args: unknown[]) => Promise<QueryResult>>;
  then: Promise<QueryResult>['then'];
};

/** A thenable query builder that resolves to `result` whatever is chained on it. */
function builder(result: QueryResult) {
  const promise = Promise.resolve(result);
  const b: QueryChain = {
    select: vi.fn(() => b),
    eq: vi.fn(() => b),
    update: vi.fn(() => b),
    insert: vi.fn(() => b),
    order: vi.fn(() => b),
    limit: vi.fn(() => b),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: promise.then.bind(promise),
  };
  return b;
}

describe('FlashcardPracticeService settings', () => {
  const today = new Date().toISOString().split('T')[0];
  let tables: Record<string, QueryChain>;
  let service: FlashcardPracticeService;
  const rpc = vi.fn();

  const settingsRow = {
    user_id: 'student-1',
    learning_steps: [1, 10],
    new_cards_per_day: 20,
    new_cards_introduced: 0,
    leech_threshold: 8,
    daily_reset_date: today,
    daily_review_goal: 0,
    show_rating_hints: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    rpc.mockResolvedValue({ data: 0, error: null });
    tables = {
      user_study_settings: builder({ data: settingsRow, error: null }),
      user_daily_activity: builder({ data: { reviews_count: 12 }, error: null }),
    };
    service = new FlashcardPracticeService(() =>
      Promise.resolve(asSupabaseClient({ from: vi.fn((table: string) => tables[table]), rpc })),
    );
  });

  it("reports the goal and today's reviews with the settings", async () => {
    tables.user_study_settings = builder({
      data: { ...settingsRow, daily_review_goal: 30 },
      error: null,
    });

    const result = await service.getSettings(ctx);

    expect(result.success && result.data).toMatchObject({
      dailyReviewGoal: 30,
      reviewedToday: 12,
    });
    expect(
      requiredValue(tables.user_daily_activity, 'user_daily_activity').eq,
    ).toHaveBeenCalledWith('user_id', 'student-1');
    expect(
      requiredValue(tables.user_daily_activity, 'user_daily_activity').eq,
    ).toHaveBeenCalledWith('date', today);
  });

  it('answers whether the rating hints are on', async () => {
    tables.user_study_settings = builder({
      data: { ...settingsRow, show_rating_hints: false },
      error: null,
    });

    const result = await service.getSettings(ctx);

    expect(result.success && result.data).toMatchObject({ showRatingHints: false });
  });

  it('reports 0 reviews when nothing was reviewed today', async () => {
    tables.user_daily_activity = builder({ data: null, error: null });

    const result = await service.getSettings(ctx);

    expect(result.success && reviewedToday(result.data)).toBe(0);
  });

  it('stores the goal for the caller only and answers the fresh settings', async () => {
    const result = await service.updateSettings(ctx, { dailyReviewGoal: 40 });

    const settings = requiredValue(tables.user_study_settings, 'user_study_settings');
    expect(settings.update).toHaveBeenCalledWith({ daily_review_goal: 40 });
    expect(settings.eq).toHaveBeenCalledWith('user_id', 'student-1');
    expect(result.success && result.data).toMatchObject({ reviewedToday: 12 });
  });

  // A body with one field must leave the other column out of the update. `toHaveBeenCalledWith`
  // ignores a property that is `undefined`, so the exact object is read from the call.
  it.each([
    [{ newCardsPerDay: 60 }, { new_cards_per_day: 60 }],
    [{ dailyReviewGoal: 40 }, { daily_review_goal: 40 }],
    [{ showRatingHints: false }, { show_rating_hints: false }],
    [
      { dailyReviewGoal: 40, newCardsPerDay: 0 },
      { daily_review_goal: 40, new_cards_per_day: 0 },
    ],
  ])('writes only the fields of %j', async (input, expected) => {
    const result = await service.updateSettings(ctx, input);

    const settings = requiredValue(tables.user_study_settings, 'user_study_settings');
    expect(settings.update.mock.calls).toHaveLength(1);
    expect(requiredValue(settings.update.mock.calls[0], 'the update call')[0]).toStrictEqual(
      expected,
    );
    expect(settings.eq).toHaveBeenCalledWith('user_id', 'student-1');
    expect(result.success).toBe(true);
  });

  const remaining = async (limit: number, introduced: number, available: number) => {
    tables.user_study_settings = builder({
      data: { ...settingsRow, new_cards_per_day: limit, new_cards_introduced: introduced },
      error: null,
    });
    rpc.mockResolvedValue({ data: available, error: null });
    const result = await service.getSettings(ctx);
    return result.success ? result.data : null;
  };

  describe('the remaining new cards after a change of the limit (#1352)', () => {
    it('is the limit minus what was introduced today', async () => {
      expect(await remaining(5, 3, 10)).toMatchObject({ newCardsPerDay: 5, remainingNewCards: 2 });
    });

    it('is 0, and nothing is undone, when the limit drops below what was introduced', async () => {
      expect(await remaining(2, 3, 10)).toMatchObject({
        newCardsPerDay: 2,
        newCardsIntroduced: 3,
        remainingNewCards: 0,
      });
    });

    it('is 0 for a paused limit', async () => {
      expect(await remaining(0, 0, 10)).toMatchObject({ newCardsPerDay: 0, remainingNewCards: 0 });
    });

    it('grows again when the limit is raised', async () => {
      expect(await remaining(60, 3, 10)).toMatchObject({ remainingNewCards: 10 });
    });
  });

  it('fails when the update fails', async () => {
    // The row exists (first read); the update is a separate builder that errors.
    const settings = builder({ data: settingsRow, error: null });
    settings.update = vi.fn(() =>
      builder({ data: null, error: { code: 'XX000', message: 'boom' } }),
    );
    tables.user_study_settings = settings;

    const result = await service.updateSettings(ctx, { dailyReviewGoal: 40 });

    expect(result.success).toBe(false);
  });
});

describe('FlashcardPracticeController.updateSettings', () => {
  const practice = { updateSettings: vi.fn() };
  const controller = new FlashcardPracticeController(asService<FlashcardPracticeService>(practice));

  beforeEach(() => vi.clearAllMocks());

  it('passes the parsed goal to the service', async () => {
    practice.updateSettings.mockResolvedValue(success({ dailyReviewGoal: 25 }));

    const response = await controller.updateSettings({ dailyReviewGoal: 25 }, ctx);

    expect(practice.updateSettings).toHaveBeenCalledWith(ctx, { dailyReviewGoal: 25 });
    expect(response).toMatchObject({ success: true, statusCode: 200 });
  });

  it('passes the parsed limit of new cards to the service', async () => {
    practice.updateSettings.mockResolvedValue(success({ newCardsPerDay: 60 }));

    const response = await controller.updateSettings({ newCardsPerDay: 60 }, ctx);

    expect(practice.updateSettings).toHaveBeenCalledWith(ctx, { newCardsPerDay: 60 });
    expect(response).toMatchObject({ success: true, statusCode: 200 });
  });

  it.each([
    { dailyReviewGoal: -5 },
    { dailyReviewGoal: 5000 },
    { newCardsPerDay: -1 },
    { newCardsPerDay: MAX_NEW_CARDS_PER_DAY + 1 },
    {},
    null,
  ])('answers 422 for %j without calling the service', async (body) => {
    const response = await controller.updateSettings(body, ctx);

    expect(response).toMatchObject({ success: false, statusCode: 422 });
    expect(practice.updateSettings).not.toHaveBeenCalled();
  });

  it('maps a service failure to its HTTP error', async () => {
    practice.updateSettings.mockResolvedValue(failure('INTERNAL_SERVER'));

    expect(await controller.updateSettings({ dailyReviewGoal: 5 }, ctx)).toMatchObject({
      success: false,
      statusCode: 500,
    });
  });
});

describe('goalProgress', () => {
  it('is disabled without a goal', () => {
    expect(goalProgress(7, 0)).toEqual({
      enabled: false,
      done: 7,
      goal: 0,
      remaining: 0,
      percent: 0,
      reached: false,
    });
  });

  it('measures today against the goal', () => {
    expect(goalProgress(12, 30)).toEqual({
      enabled: true,
      done: 12,
      goal: 30,
      remaining: 18,
      percent: 40,
      reached: false,
    });
  });

  it('is reached at the goal and the bar stops at 100 % beyond it', () => {
    expect(goalProgress(30, 30)).toMatchObject({ reached: true, remaining: 0, percent: 100 });
    expect(goalProgress(45, 30)).toMatchObject({ reached: true, remaining: 0, percent: 100 });
  });

  it('clamps negative and fractional input', () => {
    expect(goalProgress(-4, 10)).toMatchObject({ done: 0, percent: 0 });
    expect(goalProgress(3.9, 10.8)).toMatchObject({ done: 3, goal: 10 });
  });
});

describe('parseGoalInput', () => {
  it.each([
    ['0', 0],
    ['30', 30],
    [' 50 ', 50],
    [String(MAX_GOAL), MAX_GOAL],
  ])('reads %j as %d', (raw, expected) => {
    expect(parseGoalInput(raw)).toBe(expected);
  });

  it.each(['', ' ', '-1', '2.5', '1e3', 'abc', String(MAX_GOAL + 1), '12 3'])(
    'refuses %j',
    (raw) => {
      expect(parseGoalInput(raw)).toBeNull();
    },
  );

  it('keeps the presets inside the allowed range', () => {
    for (const preset of GOAL_PRESETS) expect(parseGoalInput(String(preset))).toBe(preset);
  });

  it('uses the same bound as the API', () => {
    expect(MAX_GOAL).toBe(MAX_DAILY_REVIEW_GOAL);
  });
});
