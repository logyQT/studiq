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

  it('uses the title-row action and toolbar menu on the deck screen', () => {
    const source = readFileSync(
      join(process.cwd(), 'apps/web/src/components/flashcards/screens/deck-management-screen.tsx'),
      'utf8',
    );

    expect(source).toContain('headerActions={');
    expect(source).toContain('toolbarMenu={');
    expect(source).toContain('\n      growSearch');
  });
});
