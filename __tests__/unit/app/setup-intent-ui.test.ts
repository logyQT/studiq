import { AccountType } from '@studiq/authz';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { SetupDone } from '@/components/setup/setup-done';
import { SetupTypeStep } from '@/components/setup/setup-type-step';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const messages = { pl, en } as const;

function render(locale: 'pl' | 'en', child: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      child,
    ),
  );
}

describe('SetupTypeStep institution mark (#1192)', () => {
  const props = { onSelectPersona: vi.fn(), onSelectInstitution: vi.fn() };

  it('leaves the plain type step unchanged without the mark', () => {
    const html = render('pl', createElement(SetupTypeStep, props));

    expect(html).toContain(pl.Setup.type.institution);
    expect(html).not.toContain(pl.Setup.type.institution_mark);
    expect(html).not.toContain('border-primary bg-accent');
    expect(html).toContain(pl.Setup.type.student_title);
    expect(html).toContain(pl.Setup.type.educator_title);
  });

  it('marks the institution link in its active state with the label in both locales', () => {
    for (const locale of ['pl', 'en'] as const) {
      const html = render(
        locale,
        createElement(SetupTypeStep, { ...props, institutionMarked: true }),
      );

      expect(html).toContain(messages[locale].Setup.type.institution);
      expect(html).toContain(messages[locale].Setup.type.institution_mark);
      expect(html).toContain('border-primary bg-accent');
      // Both cards stay present and clickable; no card is preselected.
      expect(html).toContain(messages[locale].Setup.type.student_title);
      expect(html).toContain(messages[locale].Setup.type.educator_title);
      expect(html.match(/type="button"/g)).toHaveLength(3);
      expect(html).not.toContain('aria-pressed');
      expect(html).not.toContain(pl.Setup.action.selected);
      expect(html).not.toContain(en.Setup.action.selected);
    }
  });
});

describe('SetupDone plan action label (#1192 addendum)', () => {
  it('uses the plan action on a purchase-upgrade target in both locales', () => {
    for (const locale of ['pl', 'en'] as const) {
      for (const [persona, destination] of [
        [AccountType.STUDENT, '/app/upgrade'],
        [AccountType.EDUCATOR, '/edu/upgrade'],
        [AccountType.MANAGER, '/manage/upgrade'],
      ] as const) {
        const html = render(
          locale,
          createElement(SetupDone, { persona, destination, onGo: vi.fn() }),
        );
        expect(html, `${locale} ${destination}`).toContain(messages[locale].Setup.done.plan_button);
      }
    }
  });

  it('keeps the persona label on home and start-quiz targets', () => {
    const quiz = render(
      'pl',
      createElement(SetupDone, {
        persona: AccountType.STUDENT,
        destination: '/app/study/quiz',
        onGo: vi.fn(),
      }),
    );
    expect(quiz).toContain(pl.Setup.done.student_button);
    expect(quiz).not.toContain(pl.Setup.done.plan_button);

    const home = render(
      'en',
      createElement(SetupDone, {
        persona: AccountType.MANAGER,
        destination: '/manage',
        onGo: vi.fn(),
      }),
    );
    expect(home).toContain(en.Setup.done.manager_button);
    expect(home).not.toContain(en.Setup.done.plan_button);
  });
});
