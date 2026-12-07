/**
 * Call-site guard for the phone create control (#1802 correction).
 *
 * The collection screens are hook-driven, so the unit environment cannot mount
 * them; their one-tap wiring is pinned at the source level, the contract style of
 * `group-list-surfaces.test.ts`. The rendered button and the frame's handler are
 * pinned in `mobile-create-fab.test.ts` and `collection-create-fab.test.ts`.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SCREENS = path.join(process.cwd(), 'apps/web/src/components');
const DECK_DETAIL = path.join(SCREENS, 'flashcards/screens/deck-detail-screen.tsx');

/** The text from `start` (inclusive) to the next `end` marker. */
function between(source: string, start: string, end: string): string {
  const from = source.lastIndexOf(start);
  expect(from, `missing ${start}`).toBeGreaterThan(-1);
  const to = source.indexOf(end, from);
  expect(to, `missing ${end}`).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe('deck detail phone create', () => {
  const source = readFileSync(DECK_DETAIL, 'utf8');
  const fab = between(source, '{!selection.isSelecting &&', '<ScrollBackToBar');

  it('opens the card drawer in one tap, with the existing new-flashcard copy', () => {
    expect(fab).toContain('<MobileCreateFab');
    expect(fab).toContain("label={t('new_flashcard')}");
    expect(fab).toContain('createCardOpen: true');
  });

  it('keeps the deck update and flashcard create gates, and hides while selecting', () => {
    expect(fab).toContain('canUpdateDeck');
    expect(fab).toContain("permission('flashcard.create'");
    expect(fab).toContain('!selection.isSelecting');
  });

  it('keeps the deck header menu and drops the cards-section menu', () => {
    expect(source).toContain('<ActionMenu');
    expect(source).not.toContain('MobileActionMenu');
  });

  it('puts "Create with Agent" in the header menu under the below-sm query', () => {
    const header = between(source, 'actions={', 'secondary={');

    expect(header).toContain('<DeckAgentAction');
    expect(header).toContain("label={t('generate')}");
    expect(header).toContain('isPhone={isPhone}');
    expect(source).toContain('useMediaQuery(BELOW_SM_QUERY)');
  });
});

describe('collection phone create', () => {
  const cases = [
    { file: 'flashcards/screens/deck-management-screen.tsx', label: 'new_deck' },
    { file: 'flashcards/screens/topic-management-screen.tsx', label: 'new_topic' },
    { file: 'questions/screens/question-bank-management-screen.tsx', label: 'new_bank' },
  ];

  for (const { file, label } of cases) {
    it(`${label}: the fab creates and the menu keeps the other actions`, () => {
      const source = readFileSync(path.join(SCREENS, file), 'utf8');
      const menu = between(source, 'mobileActions={[', ']}');

      expect(source).toContain(
        `createAction={{ label: t('${label}'), onClick: screen.openCreate }}`,
      );
      expect(menu).not.toContain("t('" + label + "')");
      expect(menu).not.toContain('screen.openCreate');
    });
  }
});
