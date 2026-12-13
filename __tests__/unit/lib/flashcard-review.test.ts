import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  FlashcardReview,
  type FlashcardReviewProps,
} from '@/components/flashcards/flashcard-review';

/**
 * The shared review block is the product's card and the landing band's card. The
 * three states pinned here are the ones that differ from a plain card: the
 * decorative watermark stays out of the accessibility tree, the reveal hint keeps
 * its line box on both sides of the flip, and the ratings are not usable before
 * the answer is.
 */
function render(overrides: Partial<FlashcardReviewProps> = {}) {
  return renderToStaticMarkup(
    createElement(FlashcardReview, {
      cardKey: 'card',
      front: 'Pytanie kontrolne',
      back: 'Odpowiedź kontrolna',
      isFlipped: false,
      onFlip: () => {},
      ariaLabel: 'Fiszka',
      hint: 'Kliknij, aby odkryć odpowiedź',
      ratingLabels: { again: 'Nie pamiętam', hard: 'Trudne', good: 'Dobrze', easy: 'Łatwe' },
      onRate: () => {},
      ...overrides,
    }),
  );
}

describe('FlashcardReview', () => {
  it('keeps the decorative watermark out of the accessibility tree', () => {
    const html = render();

    expect(html).toMatch(/<div aria-hidden="true"[^>]*pointer-events-none/);
    // 24 × 24 glyphs stay rendered for sighted visitors.
    expect(html.match(/\?/g)).toHaveLength(576);
  });

  it('keeps the hint’s line box on both sides of the flip', () => {
    const question = render();
    const answer = render({ isFlipped: true });

    expect(question).toContain('Kliknij, aby odkryć odpowiedź');
    expect(question).not.toMatch(/<p class="[^"]*invisible[^"]*">/);

    // Hidden, never removed: the <p> stays in the markup so its line box holds and
    // the step line, the next-review line and the rating grid keep their place.
    expect(answer).toContain('Kliknij, aby odkryć odpowiedź');
    expect(answer).toMatch(/<p class="[^"]*invisible[^"]*">/);
  });

  it('mounts a fresh card with the answer face already hidden, without backface-visibility', () => {
    const faceStyles = [
      ...render().matchAll(/class="absolute inset-0[^"]*"[^>]*style="([^"]*)"/g),
    ].map(([, style]) => style);
    const flipped = [
      ...render({ isFlipped: true }).matchAll(/class="absolute inset-0[^"]*"[^>]*style="([^"]*)"/g),
    ].map(([, style]) => style);

    // The next deck card mounts on the question side: the answer face must carry no opacity of its
    // own for a mount animation to fade down from, or the incoming answer shows before its question.
    expect(faceStyles).toHaveLength(2);
    expect(faceStyles[0]).toContain('opacity:1');
    expect(faceStyles[1]).toContain('opacity:0');
    expect(flipped[0]).toContain('opacity:0');
    expect(flipped[1]).toContain('opacity:1');
    // WebKit paints a face's z-indexed children even when the face points away; the swap must not
    // depend on that property.
    expect(render()).not.toContain('backface-visibility');
  });

  it('disables the ratings until the answer is revealed', () => {
    const unflipped = render();
    const flipped = render({ isFlipped: true });

    expect(unflipped.match(/<button[^>]*disabled=""/g)).toHaveLength(4);
    expect(flipped.match(/<button[^>]*disabled=""/g)).toBeNull();
    // The button's own disabled opacity would stack on the block's opacity-30
    // and fade the ratings further than they already are.
    expect(unflipped).toContain('disabled:opacity-100');
  });

  it('marks each rating with its own hue on the edge, not an inline glow', () => {
    const html = render({ isFlipped: true });
    const edges = [...html.matchAll(/border-(destructive|amber-600|orange-600|success)\/40/g)];

    // A glow is the one thing this block used to add inline; four distinct edges
    // are what replaced it, in scale order (again → hard → good → easy).
    expect(html).not.toContain('box-shadow');
    expect(edges.map((match) => match[1])).toEqual([
      'destructive',
      'orange-600',
      'amber-600',
      'success',
    ]);
  });

  it('names each rating button by its label alone and describes it by its outcome', () => {
    const html = render({
      isFlipped: true,
      ratingHints: { 1: '<1 min', 2: '5 min', 3: '10 min', 4: '4 d' },
    });

    // The name stays the label; the outcome is the description, so a screen reader hears both.
    for (const [label, hint] of [
      ['Nie pamiętam', '&lt;1 min'],
      ['Trudne', '5 min'],
      ['Dobrze', '10 min'],
      ['Łatwe', '4 d'],
    ]) {
      expect(html).toContain(`aria-label="${label}"`);
      expect(html).toMatch(new RegExp(`aria-description="${hint}"[^>]*>`));
    }
  });
});
