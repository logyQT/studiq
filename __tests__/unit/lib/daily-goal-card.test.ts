import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { requiredValue } from '#test/mocks/recorded';

// #656 review: the card must be fresh when the student comes back from studying, must not turn
// a failed load into "no goal" (one click would overwrite a real goal with 0), and has to be
// usable without colour or a mouse.
// #1352: the same card edits the new cards per day, through one shared field component.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** One namespace of a message file, failing loudly when the file no longer has it. */
function messageNamespace(locale: string, namespace: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(`apps/web/src/i18n/messages/${locale}.json`, 'utf8'),
  );
  if (!isRecord(parsed)) throw new Error('the message file is not an object');
  const entries = parsed[namespace];
  if (!isRecord(entries)) throw new Error(`${namespace} is missing from the message file`);
  return entries;
}

const card = readFileSync('apps/web/src/components/study/daily-goal-card.tsx', 'utf8');
const field = readFileSync('apps/web/src/components/study/preset-number-field.tsx', 'utf8');
const learn = readFileSync('apps/web/src/components/study/learn-content.tsx', 'utf8');
const progress = readFileSync('packages/ui/src/components/ui/progress.tsx', 'utf8');

describe('DailyGoalCard', () => {
  it('refetches on mount instead of serving the never-stale settings', () => {
    expect(card).toMatch(/url: SETTINGS_URL,\s*staleTime: 0/);
  });

  it('shows an error with a retry and never opens the editor before the settings loaded', () => {
    expect(card).toContain('isError');
    expect(card).toContain("t('load_error')");
    expect(card).toContain('refetch()');
    expect(card).toMatch(/if \(!settings\) return;/);
    expect(card).not.toContain('setValue(String(settings?.');
  });

  it('announces an invalid value as text, not only by colour', () => {
    expect(field).toContain('id={`${id}-error`}');
    expect(field).toContain('role="alert"');
    expect(field).toContain('`${id}-hint ${id}-error`');
  });

  it('gives each field its own id, so the two hints and errors do not collide', () => {
    expect(card).toContain('id="daily-goal"');
    expect(card).toContain('id="new-cards-per-day"');
  });

  it('moves focus into the field and back to the trigger', () => {
    expect(card).toContain('inputRef.current?.focus()');
    expect(card).toContain('triggerRef.current?.focus()');
  });

  it('names the presets and marks the current one', () => {
    expect(card).toContain("presetLabel={(count) => t('preset_label'");
    expect(card).toContain("presetLabel={(count) => t('new_cards_preset_label'");
    expect(field).toContain('aria-label={presetLabel(preset)}');
    expect(field).toContain('aria-pressed={parsed === preset}');
    expect(field).toContain('aria-pressed={parsed === 0}');
  });

  it('puts the edit button in the header action slot of the grid', () => {
    expect(card).toContain('<CardAction>');
    expect(card).not.toContain('flex-row items-start justify-between');
  });

  it('sends only the changed settings, and no request when nothing changed', () => {
    expect(card).toContain('changedSettings(baseline,');
    expect(card).toMatch(/Object\.keys\(changes\)\.length === 0/);
    expect(card).toContain('apiPut(SETTINGS_URL, changes)');
  });

  // The race behind this test: the editor opens before the refetch that follows the previous save
  // lands. Comparing with the live settings then sent the stale, untouched goal as a change.
  it('compares a save with what the editor showed, not with the live settings', () => {
    expect(card).toContain('setBaseline({');
    expect(card).not.toMatch(/changedSettings\(settings/);
  });

  it('refuses to save while either field is invalid', () => {
    expect(card).toContain('parsedGoal === null || parsedNewCards === null || save.isPending');
  });

  it('gives the bar its value semantics', () => {
    expect(card).toContain('aria-valuetext=');
    expect(progress).toContain('value={value}');
  });
});

describe('the learn screen with paused new cards', () => {
  it('explains a limit of 0 instead of only "all caught up"', () => {
    expect(learn).toContain('settings?.newCardsPerDay === 0');
    expect(learn).toContain("t('new_cards_paused')");
  });

  for (const locale of ['pl', 'en']) {
    it(`${locale} has the message`, () => {
      expect(messageNamespace(locale, 'AppFlashcardStudyPage').new_cards_paused).toBeTruthy();
    });
  }
});

describe('StudyGoal messages', () => {
  for (const locale of ['pl', 'en']) {
    it(`${locale} has every key the card uses`, () => {
      const messages = messageNamespace(locale, 'StudyGoal');
      const keys = [...card.matchAll(/\bt\('([a-z_]+)'/g)].map((m) =>
        requiredValue(m[1], 'the translation key'),
      );
      for (const key of new Set(keys)) expect(messages[key], key).toBeTruthy();
    });
  }
});
