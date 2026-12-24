import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type * as Ui from '@studiq/ui';
import { QuestionImportDialog } from '@/components/questions/shared/question-transfer';
import en from '@/i18n/messages/en.json';

vi.mock('@/hooks/use-api', () => ({
  useApiMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const part = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Dialog: part,
    DialogContent: part,
    DialogDescription: part,
    DialogFooter: part,
    DialogHeader: part,
    DialogTitle: part,
    Select: part,
    SelectTrigger: part,
    SelectValue: part,
    SelectContent: part,
    SelectItem: function Item({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-select-item': '' }, children);
    },
    Label: part,
    Input: part,
    Button: part,
  };
});

function render(banks: Array<{ id: string; name: string }>): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(QuestionImportDialog, { open: true, onOpenChange: () => {}, banks }),
    ),
  );
}

describe('QuestionImportDialog target selector', () => {
  it('offers only the filtered target banks', () => {
    const markup = render([
      { id: 'bank-mine', name: 'My Bank' },
      { id: 'bank-2', name: 'Loaded Bank' },
    ]);

    expect(markup).toContain('My Bank');
    expect(markup).toContain('Loaded Bank');
    expect(markup).not.toContain('no_banks_import');
  });

  it('shows the no-bank hint when the filtered list is empty', () => {
    const markup = render([]);

    expect(markup).toContain(en.QuestionTransfer.no_banks_import);
  });
});
