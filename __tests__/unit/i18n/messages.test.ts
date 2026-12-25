import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import adminEn from '@admin/i18n/messages/en.json';
import adminPl from '@admin/i18n/messages/pl.json';
import { translateErrorCode } from '@/lib/error-messages';
import { weekdayKey } from '@/lib/study-insights';
import { ROLE_TEMPLATE_NAMES } from '@studiq/authz';
import { APP_ERRORS } from '@studiq/server/lib/errors';
import { START_REFUSAL_CODES } from '#test/helpers/start-refusals';
import { createTranslator } from 'next-intl';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const locales = { en, pl } as const;

/**
 * #364 — `DeckDetailScreen` is rendered under two namespaces (`/app` and
 * `/edu`), so both carry the same bulk-action copy and both must pluralise.
 */
const DECK_VIEW_NAMESPACES = ['AppFlashcardDeckViewPage', 'EduDeckViewPage'] as const;

function deckViewTranslator(locale: 'en' | 'pl', namespace: (typeof DECK_VIEW_NAMESPACES)[number]) {
  return createTranslator({ locale, messages: locales[locale], namespace });
}

/**
 * #294 — a Russian verb shipped inside the Polish terms copy. Message values are
 * rendered verbatim, so a wrong-script word in legal copy is invisible to every
 * other check; guard the whole class here. Scoped to Cyrillic on purpose: the
 * files legitimately contain `—`, `©` and `⚠️`.
 */
const CYRILLIC = /\p{Script=Cyrillic}/u;

const MESSAGE_FILES = {
  'web:en': en,
  'web:pl': pl,
  'admin:en': adminEn,
  'admin:pl': adminPl,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function flattenMessages(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];

  if (isRecord(value)) {
    return Object.entries(value).flatMap(([key, child]) =>
      flattenMessages(child, prefix ? `${prefix}.${key}` : key),
    );
  }

  return [];
}

/**
 * The account page maps the API's `VALIDATION_PASSWORD_*` codes to `Errors.*`
 * messages and skips codes without a translation, so these keys must exist in
 * every locale or the user would silently lose the rule violation.
 */
const PASSWORD_RULE_CODES = [
  'VALIDATION_PASSWORD_TOO_SHORT',
  'VALIDATION_PASSWORD_MISSING_UPPERCASE',
  'VALIDATION_PASSWORD_MISSING_NUMBER',
] as const;

/**
 * #375 — the AI page's plan gate and its inline send-error alert read these
 * `AiChatPage` keys directly, so a missing translation would show the raw key
 * on a locked or blocked page.
 */
const AI_CHAT_PLAN_GATE_KEYS = [
  'locked_title',
  'locked_desc',
  'locked_cta',
  'error_title',
  'error_usage_limit',
  'error_request_too_large',
  'error_generic',
  'error_retry',
  'error_dismiss',
] as const;

/**
 * 2a-2 (D17) — the roles page renders the template picker's labels directly, so a
 * missing translation would show the raw key in the create dialog. The keys are
 * derived from the preset list, so adding or renaming a preset cannot ship one
 * (the hyphen in `template_read-only` is the preset name).
 */
const MANAGE_ROLES_TEMPLATE_KEYS = [
  'template_label',
  'template_hint',
  ...ROLE_TEMPLATE_NAMES.map((name) => `template_${name}`),
] as const;

/**
 * #139 — `DeckFormDialog` renders the group-required hint from these namespaces,
 * so a missing translation would show the raw key instead of the rule.
 */
const DECK_GROUP_REQUIRED_NAMESPACES = [
  'EduFlashcardDecksPage',
  'AppFlashcardDecksPage',
  'EduDeckViewPage',
  'AppFlashcardDeckViewPage',
] as const;

/**
 * #360 (STU-31) — the bank grid names its own empty state; the no-results copy and
 * the reset action come from `EmptyStates`, which is merged into every namespace
 * through `Common` (see `i18n/request.ts`).
 */
const QUESTION_BANK_EMPTY_STATE_KEYS = ['no_banks'] as const;

/**
 * The five collection screens render the shared frame, and the frame's
 * `BulkActionBar` looks its copy up in the screen's own namespace: the select-all
 * controls need the select-all triple and the no-results view needs the collection's
 * noun. #1243 shipped `EduFlashcardDecksPage.deselect_all` because nothing asserted
 * this per namespace.
 */
const COLLECTION_SCREEN_NAMESPACES = [
  ['EduFlashcardDecksPage', 'decks_count'],
  ['AppFlashcardDecksPage', 'decks_count'],
  ['EduFlashcardTopicsPage', 'topics_count'],
  ['AppFlashcardTopicsPage', 'topics_count'],
  ['QuestionBankManagement', 'banks_count'],
] as const;

/** The two deck *view* namespaces render the bulk action bar's select-all controls. */
const SELECT_ALL_KEYS = ['select_all', 'deselect_all', 'n_selected'] as const;

/**
 * #284 — the public /status page renders every `StatusPage` key directly, so a
 * missing translation would show a raw key on the page visitors reach from the
 * 404 screen. The exact set is asserted (not only en/pl parity) so removing a key
 * from both files fails.
 */
const STATUS_PAGE_KEYS = [
  'meta_title',
  'title',
  'loading',
  'operational',
  'problem',
  'unavailable',
  'last_checked',
] as const;

/**
 * #329 — the practice quiz review page used to render hard-coded English. Every
 * string now comes from this namespace, so a missing key would show the raw key
 * to a student mid-review; the exact set is asserted so a dropped key fails.
 */
const APP_QUIZ_REVIEW_KEYS = [
  'title',
  'back',
  'loading',
  'load_failed',
  'score_percent',
  'points_out_of',
  'correct_of',
  'correct_closed',
  'open_questions_line',
  'open_only_title',
  'open_only_desc',
  'badge_correct',
  'badge_incorrect',
  'badge_pending_review',
  'badge_self_check',
  'question_short',
  'type_mcq',
  'type_true_false',
  'type_open',
  'type_spelling',
  'correct_spelling',
  'your_answer',
  'no_answer',
  'explanation',
  'model_answer',
  'model_answer_not_captured',
] as const;

/** R14's held notice renders on the bank screen and the practice review through one component. */
const HELD_NOTICE_KEYS = ['held_notice_until', 'held_notice_released'] as const;

/**
 * #367 — the student assignment list used to render its scheduled/closed
 * sections as raw English literals, so the Polish page mixed „OCZEKUJĄCE (1)”
 * with `SCHEDULED (1)` / `Opens:` / `Closed:`. Every key now goes through
 * `next-intl`; the placeholder assertions catch a translation that drops
 * `{count}` / `{date}` and would render an empty date next to the label.
 */
const ASSIGNMENTS_LIST_PLACEHOLDERS = {
  scheduled: '{count}',
  scheduled_badge: null,
  opens: '{date}',
  closed: '{count}',
  closed_on: '{date}',
} as const;

describe.each(Object.entries(locales))('i18n messages (%s)', (_locale, messages) => {
  it('translates every password rule the account page surfaces', () => {
    for (const code of PASSWORD_RULE_CODES) {
      const message = messages.Errors[code as keyof typeof messages.Errors];

      expect(message, `Errors.${code}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  it('translates every AI chat plan-gate and send-error key', () => {
    const aiChatPage = messages.AiChatPage as Record<string, string>;

    for (const key of AI_CHAT_PLAN_GATE_KEYS) {
      const message = aiChatPage[key];

      expect(message, `AiChatPage.${key}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  it('translates every manage-roles template-picker key', () => {
    const manageRolesPage = messages.ManageRolesPage as Record<string, string>;

    for (const key of MANAGE_ROLES_TEMPLATE_KEYS) {
      const message = manageRolesPage[key];

      expect(message, `ManageRolesPage.${key}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  it('translates the usage-limit and rate-limit error codes the AI alert shows', () => {
    for (const code of ['ERROR_USAGE_LIMIT_EXCEEDED', 'ERROR_RATE_LIMITED'] as const) {
      const message = messages.Errors[code];

      expect(message, `Errors.${code}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  /**
   * #367 — every scheduled/closed label on /app/assignments is translated, and
   * the interpolated ones keep their placeholder so the date/count still render.
   */
  it('translates the assignment list scheduled and closed labels', () => {
    const assignmentsPage = messages.AppAssignmentsPage as Record<string, string>;

    for (const [key, placeholder] of Object.entries(ASSIGNMENTS_LIST_PLACEHOLDERS)) {
      const message = assignmentsPage[key];

      expect(message, `AppAssignmentsPage.${key}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);

      if (placeholder) {
        expect(message, `AppAssignmentsPage.${key}`).toContain(placeholder);
      }
    }
  });

  it('shows the password requirements hint', () => {
    expect(messages.AccountPage.password_requirements).toBeTypeOf('string');
    expect(messages.AccountPage.password_requirements).not.toHaveLength(0);
  });

  it('shows the member count in the manage-members header', () => {
    const message = (messages.ManageMembersPage as Record<string, string>).total_count;

    expect(message).toContain('{count}');
  });

  it('translates the offline save hint in every deck namespace', () => {
    for (const namespace of ['EduFlashcardDecksPage', 'AppFlashcardDecksPage'] as const) {
      const message = (messages[namespace] as Record<string, string>).save_failed_offline;

      expect(message, `${namespace}.save_failed_offline`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  it('translates the deck group-required hint in every deck namespace', () => {
    for (const namespace of DECK_GROUP_REQUIRED_NAMESPACES) {
      const message = (messages[namespace] as Record<string, string>).groups_required;

      expect(message, `${namespace}.groups_required`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  it('translates the groups list sort label', () => {
    const copy = messages.ManageGroupsPage as Record<string, string>;

    expect(copy.sort_label, 'ManageGroupsPage.sort_label').toBeTypeOf('string');
    expect(copy.sort_label, 'ManageGroupsPage.sort_label').not.toHaveLength(0);
  });

  it('translates every question-bank empty / no-results key', () => {
    const namespace = messages.QuestionBankManagement as Record<string, string>;

    for (const key of QUESTION_BANK_EMPTY_STATE_KEYS) {
      const message = namespace[key];

      expect(message, `QuestionBankManagement.${key}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  /**
   * #1243 — the shared frame resolves its copy in the screen's namespace, so every
   * collection screen that renders it must carry the same keys in both locales.
   * Dropping one fails here instead of printing a raw key in selection mode.
   */
  it('translates the shared frame copy in every collection namespace', () => {
    for (const [namespace, countKey] of COLLECTION_SCREEN_NAMESPACES) {
      const copy = messages[namespace] as Record<string, string>;

      for (const key of [...SELECT_ALL_KEYS, 'no_results_subject', countKey]) {
        expect(copy[key], `${namespace}.${key}`).toBeTypeOf('string');
        expect(copy[key], `${namespace}.${key}`).not.toHaveLength(0);
      }
      // `n_selected` is interpolated and the count lines are ICU plurals, so both
      // must carry the `count` argument — an ICU plural would render `#` as text.
      expect(copy.n_selected, `${namespace}.n_selected`).toContain('{count}');
      expect(copy[countKey], `${namespace}.${countKey}`).toContain('{count');
    }
  });

  /**
   * #1844 — the quiz library renders the shared collection toolbar, cards and
   * empty view in its own namespace. A key that exists in one locale only would
   * print the raw key on that locale's page.
   */
  it('translates the quiz library toolbar and empty copy in both locales', () => {
    for (const localeMessages of Object.values(locales)) {
      const copy = localeMessages.EduQuizzesPage as Record<string, string>;

      for (const key of [
        'search_placeholder',
        'owner_mine',
        'no_results_subject',
        'delete_title',
        'delete_desc',
        'deleted',
        'delete_failed',
      ]) {
        expect(copy[key], `EduQuizzesPage.${key}`).toBeTypeOf('string');
        expect(copy[key], `EduQuizzesPage.${key}`).not.toHaveLength(0);
      }
    }
  });

  it('keeps the shared content sort copy in Common only', () => {
    const keys = ['sort_newest', 'sort_recent', 'sort_oldest', 'sort_name_asc', 'sort_name_desc'];

    for (const localeMessages of Object.values(locales)) {
      const common = localeMessages.Common as Record<string, string>;
      for (const key of keys) {
        expect(common[key], `Common.${key}`).toBeTypeOf('string');
        expect(common[key], `Common.${key}`).not.toHaveLength(0);
      }

      for (const [namespace, group] of Object.entries(localeMessages)) {
        if (namespace === 'Common') continue;
        for (const key of keys) {
          expect(
            Object.prototype.hasOwnProperty.call(group, key),
            `${namespace}.${key} overrides Common.${key}`,
          ).toBe(false);
        }
      }
    }
  });

  it('has the same EduQuizzesPage keys in en and pl', () => {
    expect(Object.keys(en.EduQuizzesPage).toSorted()).toEqual(
      Object.keys(pl.EduQuizzesPage).toSorted(),
    );
  });

  it('translates the select-all controls in every deck view namespace', () => {
    for (const namespace of DECK_VIEW_NAMESPACES) {
      const copy = messages[namespace] as Record<string, string>;

      for (const key of SELECT_ALL_KEYS) {
        expect(copy[key], `${namespace}.${key}`).toBeTypeOf('string');
        expect(copy[key], `${namespace}.${key}`).not.toHaveLength(0);
      }
      expect(copy.n_selected, `${namespace}.n_selected`).toContain('{count}');
    }
  });

  /**
   * #319 — the endless session summary explains why „Przeglądaj ponownie” is
   * absent instead of silently omitting it; a missing key would render the raw
   * key inside the dialog.
   */
  it('translates the exhausted-session summary state', () => {
    const sessionPage = messages.AppFlashcardSessionPage as Record<string, string>;

    for (const key of ['all_caught_up', 'all_caught_up_desc'] as const) {
      const message = sessionPage[key];

      expect(message, `AppFlashcardSessionPage.${key}`).toBeTypeOf('string');
      expect(message).not.toHaveLength(0);
    }
  });

  /**
   * #335 — the /app sidebar entry and the page it opens are labelled by two
   * different keys, so they silently drifted („Talie” vs „Talie fiszek”). Pin
   * them together; the /edu sidebar keeps `flashcard_decks` on purpose.
   */
  it('labels the student deck list and its page title consistently', () => {
    const sidebarLabel = messages.DashboardLayout.app_flashcard_decks;

    expect(sidebarLabel, 'DashboardLayout.app_flashcard_decks').toBeTypeOf('string');
    expect(sidebarLabel).not.toHaveLength(0);
    expect(sidebarLabel).toBe(messages.AppFlashcardDecksPage.title);
  });

  it('uses distinct copy for the success and failure paths', () => {
    expect(messages.AccountPage.password_updated).not.toBe(
      messages.AccountPage.password_update_failed,
    );
  });

  it('translates exactly the quiz review page keys', () => {
    const quizReviewPage = messages.AppQuizReviewPage as Record<string, string>;

    expect(Object.keys(quizReviewPage).toSorted()).toEqual([...APP_QUIZ_REVIEW_KEYS].toSorted());

    for (const key of APP_QUIZ_REVIEW_KEYS) {
      const message = quizReviewPage[key];

      expect(message, `AppQuizReviewPage.${key}`).toBeTypeOf('string');
      expect(message, `AppQuizReviewPage.${key}`).not.toHaveLength(0);
    }
  });

  /**
   * The bank screen and the practice review render one shared `HeldNotice` (R14), so both take
   * their copy from this one namespace. A dropped `{count}` or `{date}` placeholder would render
   * as empty text in the sentence.
   */
  it('translates the held notice with its count and date placeholders', () => {
    const heldNotice = messages.HeldNotice as Record<string, string>;

    expect(Object.keys(heldNotice).toSorted()).toEqual(HELD_NOTICE_KEYS.toSorted());

    for (const key of HELD_NOTICE_KEYS) {
      expect(heldNotice[key], `HeldNotice.${key}`).toContain('{count');
    }
    expect(heldNotice.held_notice_until).toContain('{date}');
  });

  it('translates exactly the public status page keys', () => {
    const statusPage = messages.StatusPage as Record<string, string>;

    expect(Object.keys(statusPage).toSorted()).toEqual([...STATUS_PAGE_KEYS].toSorted());

    for (const key of STATUS_PAGE_KEYS) {
      const message = statusPage[key];

      expect(message, `StatusPage.${key}`).toBeTypeOf('string');
      expect(message, `StatusPage.${key}`).not.toHaveLength(0);
    }
  });

  /**
   * #295 — the /terms cookie list prints each `cookies_item*` verbatim inside its own
   * <li>, so a separator must be a colon + space, never a bare `;` (PUB-06).
   */
  it('separates the cookie category from its description', () => {
    const termsPage = messages.TermsPage as Record<string, string>;

    for (const key of ['cookies_item1', 'cookies_item2', 'cookies_item3'] as const) {
      const message = termsPage[key];

      expect(message, `TermsPage.${key}`).toBeTypeOf('string');
      expect(message, `TermsPage.${key}`).toMatch(/^[^;]+: \S/);
    }

    for (const [key, message] of Object.entries(termsPage)) {
      expect(message, `TermsPage.${key}`).not.toMatch(/;\S/);
    }
  });
});

describe('groups list sort label', () => {
  it('uses the requested copy in each locale', () => {
    expect(en.ManageGroupsPage.sort_label).toBe('Sort');
    expect(pl.ManageGroupsPage.sort_label).toBe('Sortowanie');
  });

  it('has no total group count message in either locale', () => {
    expect(en.ManageGroupsPage).not.toHaveProperty('count');
    expect(pl.ManageGroupsPage).not.toHaveProperty('count');
  });
});

/**
 * `Errors` as next-intl sees it: `mergeCommon` (`i18n/request.ts`) spreads `Common` under every
 * namespace, which is how the assessment refusals — stored in `Common` — reach
 * `translateErrorCode`'s `useTranslations('Errors')`.
 */
function errorCopy(messages: (typeof locales)[keyof typeof locales]): Record<string, string> {
  return { ...messages.Common, ...messages.Errors };
}

/**
 * #1258 — three phase-5 refusal codes shipped without catalogue copy, so `translateErrorCode`
 * fell back to the generic server error and the student saw nothing actionable. Assert the whole
 * `APP_ERRORS` map (a new code without copy fails here) and the resolution the page performs.
 */
describe('error copy for the API codes (#1258)', () => {
  it.each(Object.entries(locales))('%s translates every APP_ERRORS code', (_locale, messages) => {
    const errors = errorCopy(messages);

    for (const { code } of Object.values(APP_ERRORS)) {
      expect(errors[code], code).toBeTypeOf('string');
      expect(errors[code], code).not.toHaveLength(0);
    }
  });

  /**
   * #1273 — the student detail page toasts `translateErrorCode(...)` for a refused start. Every
   * code the start endpoint answers with must resolve to its own sentence, not the fallback.
   */
  it.each(Object.entries(locales))(
    '%s resolves every start refusal to its own copy',
    (locale, messages) => {
      const errors = errorCopy(messages);
      const tErr = createTranslator({
        locale,
        messages: { Errors: errors },
        namespace: 'Errors',
      });
      const fallback = tErr('ERROR_INTERNAL_SERVER');

      for (const code of START_REFUSAL_CODES) {
        const message = translateErrorCode(tErr, code);

        expect(message, `${locale}: ${code}`).toBe(errors[`ERROR_${code}`]);
        // `INTERNAL_SERVER` is the fallback itself: its copy must exist, not differ from it.
        if (code !== 'INTERNAL_SERVER') {
          expect(message, `${locale}: ${code}`).not.toBe(fallback);
        }
      }
    },
  );
});

/**
 * #1673 — Polish needs the accusative and `we` before `wtorek`, and the old template
 * printed `w: wtorek`. The message branches on the weekday key, so pin all seven forms
 * in both locales: one wrong day is as visible as the one the operator reported.
 */
const BUSIEST_DAY = [
  ['monday', 'w poniedziałek', 'Monday'],
  ['tuesday', 'we wtorek', 'Tuesday'],
  ['wednesday', 'w środę', 'Wednesday'],
  ['thursday', 'w czwartek', 'Thursday'],
  ['friday', 'w piątek', 'Friday'],
  ['saturday', 'w sobotę', 'Saturday'],
  ['sunday', 'w niedzielę', 'Sunday'],
] as const;

function insightsTranslator(locale: 'en' | 'pl') {
  return createTranslator({ locale, messages: locales[locale], namespace: 'StudentInsights' });
}

describe('study time busiest day (#1673)', () => {
  it('names the weekday in the accusative with the right Polish preposition', () => {
    const t = insightsTranslator('pl');

    for (const [dayIndex, phrase] of BUSIEST_DAY) {
      expect(t('busiest_day', { day: 'ignored', dayIndex }), dayIndex).toBe(
        `Najwięcej uczysz się ${phrase}.`,
      );
    }
  });

  it('keeps the English line unchanged for every weekday', () => {
    const t = insightsTranslator('en');

    for (const [dayIndex, , day] of BUSIEST_DAY) {
      expect(t('busiest_day', { day, dayIndex }), dayIndex).toBe(`You study most on ${day}.`);
    }
  });

  /** An unexpected key must not throw or drop the sentence: `other` falls back to the day name. */
  it('falls back to the day name for a weekday the select does not know', () => {
    const t = insightsTranslator('pl');

    expect(t('busiest_day', { day: 'wtorek', dayIndex: 'unexpected' })).toBe(
      'Najwięcej uczysz się wtorek.',
    );
  });

  /** The helper's keys are what the message branches on; a renamed key would hit `other`. */
  it('maps every weekday index to the key the message branches on', () => {
    BUSIEST_DAY.forEach(([key], index) => {
      expect(weekdayKey(index), String(index)).toBe(key);
    });
  });
});

describe('deck view bulk action copy (#364)', () => {
  it.each(DECK_VIEW_NAMESPACES)('%s pluralises the Polish bulk copy', (namespace) => {
    const t = deckViewTranslator('pl', namespace);

    expect(t('bulk_delete_title', { count: 1 })).toBe('Usunąć 1 fiszkę?');
    expect(t('bulk_delete_title', { count: 3 })).toBe('Usunąć 3 fiszki?');
    expect(t('bulk_delete_title', { count: 5 })).toBe('Usunąć 5 fiszek?');
    expect(t('bulk_delete_desc', { count: 1 })).toMatch(/^Ta fiszka /);
    expect(t('bulk_delete_desc', { count: 2 })).toMatch(/^Te fiszki /);
    expect(t('bulk_copied', { count: 2 })).toBe('Skopiowano 2 fiszki');
    expect(t('bulk_copied', { count: 5 })).toBe('Skopiowano 5 fiszek');
    expect(t('bulk_deleted', { count: 2 })).toBe('Usunięto 2 fiszki');
    expect(t('bulk_moved', { count: 1 })).toBe('Fiszkę przeniesiono do nowej talii');
    expect(t('bulk_moved', { count: 2 })).toBe('Fiszki przeniesiono do nowej talii');
    expect(t('bulk_topics_updated', { count: 2 })).toBe('Zaktualizowano tematy dla 2 fiszek');
  });

  it.each(DECK_VIEW_NAMESPACES)('%s pluralises the English bulk copy', (namespace) => {
    const t = deckViewTranslator('en', namespace);

    expect(t('bulk_delete_title', { count: 1 })).toBe('Delete 1 flashcard?');
    expect(t('bulk_delete_title', { count: 2 })).toBe('Delete 2 flashcards?');
    expect(t('bulk_delete_desc', { count: 2 })).toBe(
      'This will permanently delete 2 flashcards. This action cannot be undone.',
    );
    expect(t('bulk_copied', { count: 2 })).toBe('2 flashcards copied');
    expect(t('bulk_deleted', { count: 2 })).toBe('2 flashcards deleted');
    expect(t('bulk_moved', { count: 2 })).toBe('Flashcards moved to new deck');
    expect(t('bulk_topics_updated', { count: 2 })).toBe('Topics updated for 2 flashcards');
  });

  /**
   * A new key added to only one locale would render the raw key or a
   * MISSING_MESSAGE, so pin the bulk keys in both locales.
   */
  it.each(DECK_VIEW_NAMESPACES)('%s has every bulk key in en and pl', (namespace) => {
    const BULK_KEYS = [
      'bulk_delete_title',
      'bulk_delete_desc',
      'bulk_copied',
      'bulk_deleted',
      'bulk_moved',
      'bulk_topics_updated',
    ] as const;

    for (const key of BULK_KEYS) {
      for (const [locale, messages] of Object.entries(locales)) {
        const message = messages[namespace][key];

        expect(message, `${locale}:${namespace}.${key}`).toBeTypeOf('string');
        expect(message, `${locale}:${namespace}.${key}`).not.toHaveLength(0);
      }
    }
  });
});

/**
 * Served QA printed `MISSING_MESSAGE: EduDeckViewPage.menu_remove_topic (en)`: the page asked
 * for the singular key while that locale carried only the plural spelling. Every component the
 * page renders is handed the page's translator, so collect every literal key they ask for and
 * require it in both locales. A `Common` key counts, because `mergeCommon` folds that namespace
 * into every other one.
 */
describe('deck view page keys', () => {
  /** The deck page and the components it renders with its own translator. */
  const DECK_VIEW_FILES = [
    'apps/web/src/components/flashcards/screens/deck-detail-screen.tsx',
    'apps/web/src/components/flashcards/dialogs/deck-detail-dialogs.tsx',
    'apps/web/src/components/flashcards/dialogs/deck-dialogs.tsx',
    'apps/web/src/components/flashcards/dialogs/bulk-dialogs.tsx',
    'apps/web/src/components/flashcards/dialogs/create-card-dialog.tsx',
    'apps/web/src/components/flashcards/dialogs/single-card-dialogs.tsx',
    'apps/web/src/components/flashcards/dialogs/topic-dialogs.tsx',
    'apps/web/src/components/flashcards/cards/flashcard-card.tsx',
    'apps/web/src/components/flashcards/shared/flashcard-toolbar.tsx',
  ] as const;

  /** A literal first argument of `t`, `t.rich` or `t.markup`; dynamic keys are out of scope. */
  const KEY = /\bt(?:\.rich|\.markup)?\('([^']+)'/g;

  function usedKeys(): string[] {
    const keys = new Set<string>();
    for (const file of DECK_VIEW_FILES) {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8');
      for (const match of source.matchAll(KEY)) keys.add(match[1] ?? '');
    }
    return [...keys];
  }

  it.each(DECK_VIEW_NAMESPACES)(
    '%s defines every key the page asks for, in en and pl',
    (namespace) => {
      const keys = usedKeys();
      // A broken extractor must not pass vacuously.
      expect(keys.length).toBeGreaterThan(50);

      for (const [locale, messages] of Object.entries(locales)) {
        const table: Record<string, string> = messages[namespace];
        const common: Record<string, string> = messages.Common;
        for (const key of keys) {
          const message = table[key] ?? common[key];
          expect(message, `${locale}:${namespace}.${key}`).toBeTypeOf('string');
        }
      }
    },
  );
});

const quizReview = (locale: 'en' | 'pl') =>
  createTranslator({ locale, messages: locales[locale], namespace: 'AppQuizReviewPage' });

describe('quiz review copy (#329)', () => {
  it('pluralises the open-question lines in Polish', () => {
    const t = quizReview('pl');

    expect(t('open_questions_line', { count: 1 })).toBe(
      'Pytanie otwarte: 1 — sprawdź samodzielnie',
    );
    expect(t('open_questions_line', { count: 2 })).toBe(
      'Pytania otwarte: 2 — sprawdź samodzielnie',
    );
    expect(t('open_questions_line', { count: 5 })).toBe(
      'Pytań otwartych: 5 — sprawdź samodzielnie',
    );
    expect(t('open_only_desc', { count: 1 })).toBe(
      'Masz 1 pytanie otwarte do samodzielnego sprawdzenia.',
    );
    expect(t('open_only_desc', { count: 2 })).toBe(
      'Masz 2 pytania otwarte do samodzielnego sprawdzenia.',
    );
    expect(t('open_only_desc', { count: 5 })).toBe(
      'Masz 5 pytań otwartych do samodzielnego sprawdzenia.',
    );
  });

  it('pluralises the open-question lines in English', () => {
    const t = quizReview('en');

    expect(t('open_questions_line', { count: 1 })).toBe('1 open question — check it yourself');
    expect(t('open_questions_line', { count: 2 })).toBe('2 open questions — check them yourself');
    expect(t('open_only_desc', { count: 1 })).toBe('You have 1 open answer to check yourself.');
    expect(t('open_only_desc', { count: 2 })).toBe('You have 2 open answers to check yourself.');
  });

  /**
   * The mixed practice state must never print a percentage, so it leads with the
   * closed-question fraction; the all-closed state keeps the legacy percentage.
   */
  it('renders the closed-question fraction in both locales', () => {
    expect(quizReview('pl')('correct_closed', { score: 2, total: 9 })).toBe(
      'Poprawnie: 2 z 9 pytań zamkniętych',
    );
    expect(quizReview('en')('correct_closed', { score: 2, total: 9 })).toBe(
      'Correct: 2 of 9 graded questions',
    );
    expect(quizReview('en')('correct_closed', { score: 1, total: 1 })).toBe(
      'Correct: 1 of 1 graded question',
    );
  });

  it('interpolates the score, points and question-number placeholders', () => {
    const t = quizReview('pl');

    expect(t('score_percent', { percentage: 66 })).toBe('Wynik: 66%');
    expect(t('points_out_of', { score: 2, total: 10 })).toBe('2 z 10 punktów');
    expect(t('correct_of', { score: 7, total: 9 })).toBe('7 z 9 poprawnych');
    expect(t('question_short', { number: 3 })).toBe('P3');
    expect(quizReview('en')('question_short', { number: 3 })).toBe('Q3');
  });
});

describe('i18n message parity', () => {
  /**
   * #335 — the deck wording is split on purpose: the student area says „Fiszki”
   * and the educator area keeps „Talie”. Editing the shared `flashcard_decks`
   * value would rename the /edu sidebar again, so pin both sides here.
   */
  it('keeps the student and educator deck labels separate', () => {
    expect(pl.DashboardLayout.app_flashcard_decks).toBe('Fiszki');
    expect(en.DashboardLayout.app_flashcard_decks).toBe('Flashcards');
    expect(pl.DashboardLayout.flashcard_decks).toBe('Talie');
    expect(en.DashboardLayout.flashcard_decks).toBe('Decks');
  });

  it('has the same AccountPage keys in en and pl', () => {
    expect(Object.keys(en.AccountPage).toSorted()).toEqual(Object.keys(pl.AccountPage).toSorted());
  });

  it('has the same BillingPage keys in en and pl', () => {
    expect(Object.keys(en.BillingPage).toSorted()).toEqual(Object.keys(pl.BillingPage).toSorted());
  });

  it('has every billing status label in both locales', () => {
    for (const status of [
      'active',
      'trialing',
      'past_due',
      'unpaid',
      'canceled',
      'incomplete',
      'incomplete_expired',
      'paused',
      'free',
      'none',
    ]) {
      expect(pl.BillingPage).toHaveProperty(`status_${status}`);
      expect(en.BillingPage).toHaveProperty(`status_${status}`);
    }
  });

  /**
   * #360 — the bank grid renders the same namespace on `/app/questions` and
   * `/edu/questions`; a key present in only one locale would show a raw key.
   */
  it('has the same QuestionBankManagement keys in en and pl', () => {
    expect(Object.keys(en.QuestionBankManagement).toSorted()).toEqual(
      Object.keys(pl.QuestionBankManagement).toSorted(),
    );
  });

  it('has the same AiChatPage keys in en and pl', () => {
    expect(Object.keys(en.AiChatPage).toSorted()).toEqual(Object.keys(pl.AiChatPage).toSorted());
  });

  it('has the same AppAssignmentsPage keys in en and pl', () => {
    expect(Object.keys(en.AppAssignmentsPage).toSorted()).toEqual(
      Object.keys(pl.AppAssignmentsPage).toSorted(),
    );
  });

  /** #1519 — a key present in only one locale would show a raw key on the assignment page. */
  it('has the same AppAssignmentDetailPage keys in en and pl', () => {
    expect(Object.keys(en.AppAssignmentDetailPage).toSorted()).toEqual(
      Object.keys(pl.AppAssignmentDetailPage).toSorted(),
    );
  });

  /**
   * #319 — the session summary dialog resolves its keys dynamically (mode suffix,
   * exhausted state), so a key present in only one locale would silently show the
   * raw key to that locale's users.
   */
  it('has the same AppFlashcardSessionPage keys in en and pl', () => {
    expect(Object.keys(en.AppFlashcardSessionPage).toSorted()).toEqual(
      Object.keys(pl.AppFlashcardSessionPage).toSorted(),
    );
  });

  /**
   * #341 — the stats “Interwał” cell formats the interval magnitude with its unit,
   * so a missing key would throw at render time and 1 min / 1 day would be unreadable.
   */
  it('has the same AppStatsPage keys in en and pl', () => {
    expect(Object.keys(en.AppStatsPage).toSorted()).toEqual(
      Object.keys(pl.AppStatsPage).toSorted(),
    );
  });

  /**
   * #329 — the practice review page renders from `AppQuizReviewPage` in both
   * locales; a key present in only one would show the raw key mid-review.
   */
  it('has the same AppQuizReviewPage keys in en and pl', () => {
    expect(Object.keys(en.AppQuizReviewPage).toSorted()).toEqual(
      Object.keys(pl.AppQuizReviewPage).toSorted(),
    );
  });

  it('translates the stats interval unit labels', () => {
    for (const locale of Object.values(locales)) {
      const statsPage = locale.AppStatsPage as Record<string, string>;

      for (const key of ['interval_minutes', 'interval_days'] as const) {
        expect(statsPage[key], `AppStatsPage.${key}`).toBeTypeOf('string');
        expect(statsPage[key]).not.toHaveLength(0);
      }
    }
  });
});

describe('i18n message script hygiene', () => {
  it.each(Object.entries(MESSAGE_FILES))(
    '%s contains no Cyrillic characters',
    (_name, messages) => {
      const offenders = flattenMessages(messages)
        .filter(([, text]) => CYRILLIC.test(text))
        .map(([key]) => key);

      expect(offenders).toEqual([]);
    },
  );
});

type JsonToken = { type: 'punctuation' | 'string' | 'literal'; value: string };

/** Strings keep their escapes; any other run is a number, `true`, `false` or `null`. */
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:]+/g;

function tokenizeJson(text: string): JsonToken[] {
  return [...text.matchAll(JSON_TOKEN)].map(([value]) => ({
    type: value.startsWith('"')
      ? 'string'
      : value.length === 1 && '{}[],:'.includes(value)
        ? 'punctuation'
        : 'literal',
    value,
  }));
}

/**
 * #1722 — `JSON.parse` keeps the last value of a repeated key, so the earlier
 * line is unreachable and an edit to it silently does nothing. Parse the raw
 * text again and throw on a key repeated inside one object; the error names the
 * file and the dotted path.
 */
function assertNoDuplicateKeys(file: string, text: string): void {
  const tokens = tokenizeJson(text);
  let index = 0;

  function fail(reason: string): never {
    throw new Error(`${file}: ${reason}`);
  }

  function consume(symbol: string): boolean {
    const current = tokens[index];
    if (current?.type !== 'punctuation' || current.value !== symbol) return false;
    index += 1;
    return true;
  }

  function take(symbol: string): void {
    if (!consume(symbol)) fail(`expected "${symbol}"`);
  }

  function parseKey(literal: string): string {
    const value: unknown = JSON.parse(literal);
    if (typeof value !== 'string') fail('expected a string key');
    return value;
  }

  function readValue(prefix: string): void {
    const current = tokens[index];
    if (!current) fail('unexpected end of file');
    if (current.value === '{') {
      index += 1;
      readObject(prefix);
      return;
    }
    if (current.value === '[') {
      index += 1;
      readArray(prefix);
      return;
    }
    if (current.type === 'punctuation') fail(`unexpected "${current.value}"`);
    index += 1;
  }

  function readObject(prefix: string): void {
    const seen = new Set<string>();
    if (consume('}')) return;
    for (;;) {
      const keyToken = tokens[index];
      if (keyToken?.type !== 'string') fail('expected a string key');
      index += 1;
      const key = parseKey(keyToken.value);
      const keyPath = prefix ? `${prefix}.${key}` : key;
      if (seen.has(key)) fail(`duplicate key "${keyPath}"`);
      seen.add(key);
      take(':');
      readValue(keyPath);
      if (consume(',')) continue;
      take('}');
      return;
    }
  }

  function readArray(prefix: string): void {
    if (consume(']')) return;
    for (let item = 0; ; item += 1) {
      readValue(`${prefix}[${item}]`);
      if (consume(',')) continue;
      take(']');
      return;
    }
  }

  readValue('');
  if (tokens[index]) fail('trailing content after the root value');
}

/**
 * #1722 — a duplicate key shipped in a message file and only a post-merge check
 * caught it. A broken scanner must not pass every file, so the literal probe
 * below proves the detector fires at depth.
 */
const STRICT_MESSAGE_PATHS = [
  'apps/web/src/i18n/messages/en.json',
  'apps/web/src/i18n/messages/pl.json',
  'apps/admin/src/i18n/messages/en.json',
  'apps/admin/src/i18n/messages/pl.json',
] as const;

describe('i18n message duplicate keys (#1722)', () => {
  it('rejects a repeated key inside a nested object', () => {
    expect(() =>
      assertNoDuplicateKeys('probe.json', '{"a": {"b": "first", "b": "second"}}'),
    ).toThrow('probe.json: duplicate key "a.b"');
  });

  it.each(STRICT_MESSAGE_PATHS)('%s parses without a duplicate key', (file) => {
    const text = readFileSync(path.join(process.cwd(), file), 'utf8');

    expect(() => assertNoDuplicateKeys(file, text)).not.toThrow();
  });
});

describe('language switcher copy (#634)', () => {
  /**
   * One shared panel serves the footer, the navbar menu, the sidebar menu and
   * the mobile sheet, so a key present in only one locale would print a raw
   * `LanguageSwitcher.*` key in that surface.
   */
  it('has the same LanguageSwitcher keys in en and pl', () => {
    expect(Object.keys(en.LanguageSwitcher).toSorted()).toEqual(
      Object.keys(pl.LanguageSwitcher).toSorted(),
    );
  });

  it('carries the visible label and the announcement placeholder in both locales', () => {
    for (const [locale, messages] of Object.entries(locales)) {
      expect(messages.LanguageSwitcher.label, locale).toBeTruthy();
      expect(messages.LanguageSwitcher.changed, locale).toContain('{language}');
    }
  });

  it('names the avatar menu button for the focus handoff', () => {
    expect(en.Navbar.user_menu).toBe('User menu');
    expect(pl.Navbar.user_menu).toBe('Menu użytkownika');
  });

  /** The language row now uses `LanguageSwitcher.label`; the old key is dead. */
  it('drops the unused DashboardLayout.language key', () => {
    expect(en.DashboardLayout).not.toHaveProperty('language');
    expect(pl.DashboardLayout).not.toHaveProperty('language');
  });
});

describe('branding preview controls', () => {
  it('names the top-bar discard action differently from the settings form button', () => {
    for (const [locale, messages] of Object.entries(locales)) {
      expect(messages.BrandingPreview.discard, locale).toBeTruthy();
      expect(messages.ManageSettingsPage.discard_changes, locale).toBeTruthy();
      expect(messages.BrandingPreview.discard, locale).not.toBe(
        messages.ManageSettingsPage.discard_changes,
      );
    }
  });
});

/** #1323 — the count of references the caller cannot see reads right at one and at many. */
describe('QuestionUsage.hidden', () => {
  it.each([
    ['en', 1, '+1 owned by another teacher'],
    ['en', 2, '+2 owned by other teachers'],
    ['pl', 1, '+1 innego nauczyciela'],
    ['pl', 2, '+2 innych nauczycieli'],
  ] as const)('%s with %i reads "%s"', (locale, count, expected) => {
    const t = createTranslator({ locale, messages: locales[locale], namespace: 'QuestionUsage' });

    expect(t('hidden', { count })).toBe(expected);
  });
});
