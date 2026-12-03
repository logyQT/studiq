import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PlanLockedCard } from '@/components/shared/plan-locked-card';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

/**
 * The card is rendered inside a grid column, so its row must be keyed to its own
 * width: `flex-wrap` lets the CTA drop under the text on a ~300 px card, and the
 * `min-w-0` text block lets the text shrink to that width instead of forcing the
 * button off the row. A viewport `sm:flex-row` is what made the narrow `/edu`
 * card unreadable (#1679).
 */
const markup = renderToStaticMarkup(
  createElement(PlanLockedCard, {
    title: 'Analizy i słabe punkty',
    description: 'Wyniki grup i aktywność uczniów są częścią płatnego planu.',
    cta: 'Zobacz plany',
  }),
);

describe('PlanLockedCard', () => {
  it('wraps the CTA under the text and keeps the text block shrinkable', () => {
    expect(markup).toContain('flex-wrap');
    expect(markup).not.toContain('sm:flex-row');
    expect(markup).toContain('flex min-w-0 grow basis-52 items-start gap-2');
  });
});
