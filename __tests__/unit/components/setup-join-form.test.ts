import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { SetupJoinForm } from '@/components/setup/setup-join-form';
import type { SetupSubmitError } from '@/lib/setup-flow';
import pl from '@/i18n/messages/pl.json';

/**
 * The join step's two field-level refusals (#1877, ADR-0016 §4.8). Both are a
 * statement about the code the caller pasted, never a toast: the class refusal
 * must read as a rule, not as a transient fault, and a spent code must stop
 * asking the server on a second press.
 */

const TOKEN = '0123456789abcdef0123456789abcdef';

function accept(): Promise<unknown> {
  return Promise.resolve(undefined);
}

function render(error: SetupSubmitError | null, onBack?: () => void) {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'pl', messages: pl, timeZone: 'UTC' },
      createElement(SetupJoinForm, {
        initialToken: TOKEN,
        isSubmitting: false,
        error,
        onSubmit: accept,
        onBack,
        onClearError: () => undefined,
      }),
    ),
  );
}

describe('SetupJoinForm', () => {
  it('states the class-invitation refusal on the field and keeps the code', () => {
    const markup = render({ kind: 'class-invite', code: 'UNPROCESSABLE_ENTITY' });

    expect(markup).toContain(pl.Setup.join.class_invite);
    expect(markup).toContain(`value="${TOKEN}"`);
    // The refusal belongs to the field, so a reader who returns to it hears why.
    expect(markup).toContain('aria-describedby="setup-invite-error"');
    expect(markup).toContain('id="setup-invite-error"');
  });

  it('leaves a spent code’s primary visible, disabled, and explains why', () => {
    const markup = render({ kind: 'already-used', code: 'GONE' });

    // Focusable and announced as unavailable, rather than removed: pressing it
    // can never succeed, and the reason says what to ask for instead.
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain(pl.Setup.join.already_used);
    expect(markup).not.toContain('<button type="submit" disabled');
  });

  it('offers no Back control on the only step an untyped invitee sees', () => {
    const markup = render(null);

    expect(markup).not.toContain(pl.Setup.action.back);
  });
});
