import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScrollportBottomBar } from '@/components/shared/scrollport-bottom-bar';

const SHARED = 'apps/web/src/components/shared';
const DECK_DETAIL = 'apps/web/src/components/flashcards/screens/deck-detail-screen.tsx';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function stackBlock(source: string): string {
  const start = source.indexOf('<ScrollportBottomBar>');
  const end = source.indexOf('</ScrollportBottomBar>', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

function firstClassTokens(source: string): string[] {
  const match = /className="([^"]*)"/.exec(source);
  return (match?.[1] ?? '').split(/\s+/);
}

describe('collection bottom bars', () => {
  it('stacks the back-to-top bar above the bulk action bar in one normal-flow container', () => {
    const deck = stackBlock(read(DECK_DETAIL));
    const back = deck.indexOf('<ScrollBackToBar');
    const bulk = deck.indexOf('<BulkActionBar');
    expect(back).toBeGreaterThan(-1);
    expect(bulk).toBeGreaterThan(back);
    expect(deck.slice(back, bulk)).not.toContain('fixed');

    const collection = stackBlock(read(`${SHARED}/collection-screen.tsx`));
    expect(collection).toContain('<BulkActionBar');

    const stackTokens = firstClassTokens(read(`${SHARED}/scrollport-bottom-bar.tsx`));
    expect(stackTokens).toContain('flex-col');
    expect(stackTokens).not.toContain('flex-col-reverse');
    expect(stackTokens).toContain('fixed');
    expect(stackTokens).toContain('bottom-0');
    expect(stackTokens).toContain('pointer-events-none');

    const bulkTokens = firstClassTokens(read(`${SHARED}/bulk-action-bar.tsx`));
    expect(bulkTokens).toContain('pointer-events-auto');
    expect(bulkTokens).not.toContain('fixed');
    expect(bulkTokens).not.toContain('z-50');
  });

  it('renders the stack children in flow order inside its pinned box', () => {
    const html = renderToStaticMarkup(
      createElement(ScrollportBottomBar, null, [
        createElement('span', { key: 'top', 'data-top': '' }),
        createElement('span', { key: 'bottom', 'data-bottom': '' }),
      ]),
    );

    expect(html).toContain('data-scrollport-bottom-bar');
    expect(html.indexOf('data-top')).toBeLessThan(html.indexOf('data-bottom'));
  });

  it('pins the stack to the scrollport box and re-measures on layout changes', () => {
    const source = read(`${SHARED}/scrollport-bottom-bar.tsx`);

    expect(source).toContain('const el = resolveScrollContainer();');
    expect(source).toContain('const observer = observeBarGeometry(el, setGeometry);');
    expect(source).toContain("window.addEventListener('resize', observer.measure);");
    expect(source).toContain("window.removeEventListener('resize', observer.measure);");
    expect(source).toContain('observer.stop();');
    expect(source).toContain('{ left: geometry.left, width: geometry.width }');
  });
});
