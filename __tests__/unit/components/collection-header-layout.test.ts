import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CollectionPageHeader } from '@/components/shared/collection-page-header';
import { PageToolbar } from '@/components/shared/page-toolbar';

function renderToolbar(growSearch: boolean): string {
  return renderToStaticMarkup(
    createElement(PageToolbar, {
      search: { value: '', onChange: () => {} },
      growSearch,
    }),
  );
}

describe('collection header layout', () => {
  it('places a trailing primary action at the end of the title row', () => {
    const markup = renderToStaticMarkup(
      createElement(CollectionPageHeader, {
        title: 'Flashcard Decks',
        trailing: createElement('button', { type: 'button' }, 'New Deck'),
      }),
    );

    expect(markup).toContain('justify-between');
    expect(markup.indexOf('Flashcard Decks')).toBeLessThan(markup.indexOf('New Deck'));
  });

  it('lets the toolbar search grow only when the screen opts in', () => {
    const defaultToolbar = renderToolbar(false);
    const grownToolbar = renderToolbar(true);

    expect(defaultToolbar).toContain('lg:max-w-md');
    expect(grownToolbar).toContain('lg:basis-0');
    expect(grownToolbar).not.toContain('lg:max-w-md');
  });

  it('places the title menu in the mobile header and at the toolbar end on larger screens', () => {
    const frame = readFileSync(
      join(process.cwd(), 'apps/web/src/components/shared/collection-screen.tsx'),
      'utf8',
    );
    expect(frame).toContain('className="sm:hidden"');
    expect(frame).toContain('placement="toolbar"');
    expect(frame).toContain('growSearch');
  });

  it('keeps every collection screen on the shared title-row action layout', () => {
    const screens = [
      'apps/web/src/components/flashcards/screens/deck-management-screen.tsx',
      'apps/web/src/components/flashcards/screens/topic-management-screen.tsx',
      'apps/web/src/components/questions/screens/question-bank-management-screen.tsx',
      'apps/web/src/app/(frontend)/edu/quizzes/quizzes-client.tsx',
    ];
    for (const file of screens) {
      const source = readFileSync(join(process.cwd(), file), 'utf8');
      expect(source).toContain('<CollectionScreen');
      expect(source).toContain('actions={');
      expect(source).not.toContain('CollectionTitleMenu');
    }
  });
});
