import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrevNext } from '@/components/shared/prev-next';
import en from '@/i18n/messages/en.json';

/**
 * #1687 — one pair for step flows. The copy comes from `Common` unless the
 * screen overrides it, and a bound is a disabled control rather than a control
 * that disappears: the pair keeps its shape on the first and the last step.
 */
function render(props: Parameters<typeof PrevNext>[0]): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en },
      createElement(PrevNext, props),
    ),
  );
}

/** Both controls, in document order: Previous first, then Next or the submit action. */
function controls(markup: string): string[] {
  return markup.match(/<button[\s\S]*?<\/button>/g) ?? [];
}

describe('PrevNext', () => {
  it('draws the pair with the Common copy when no labels are given', () => {
    const html = render({});

    expect(controls(html), 'one pair').toHaveLength(2);
    expect(html).toContain('>Previous<');
    expect(html).toContain('>Next<');
  });

  it('keeps both controls and disables the previous one on the first step', () => {
    const [previous, next] = controls(render({ disablePrevious: true }));

    expect(previous, 'previous stays rendered').toBeDefined();
    expect(next, 'next stays rendered').toBeDefined();
    expect(previous, 'previous is the disabled bound').toContain('disabled=""');
    expect(next, 'next is still active').not.toContain('disabled=""');
  });

  it('keeps both controls and disables the next one on the last step', () => {
    const [previous, next] = controls(render({ disableNext: true }));

    expect(previous, 'previous stays rendered').toBeDefined();
    expect(next, 'next stays rendered').toBeDefined();
    expect(next, 'next is the disabled bound').toContain('disabled=""');
    expect(previous, 'previous is still active').not.toContain('disabled=""');
  });

  it('swaps next for the submit label and disables it while the request runs', () => {
    const html = render({ submitLabel: 'Submit quiz', submitIcon: 'send', disabled: true });
    const [previous, submit] = controls(html);

    expect(controls(html), 'still one action on each side').toHaveLength(2);
    expect(html, 'the submit label replaces the pair copy').toContain('>Submit quiz<');
    expect(html).not.toContain('>Next<');
    expect(submit, 'the submit action is disabled while it runs').toContain('disabled=""');
    expect(previous, 'stepping back is not blocked by the submit').not.toContain('disabled=""');
  });
});
