import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type * as Ui from '@studiq/ui';
import { ContentFormDialogShell } from '@/components/shared/content-form-dialog-shell';
import { useMediaQuery } from '@/hooks/use-media-query';

vi.mock('@/hooks/use-media-query', () => ({ useMediaQuery: vi.fn() }));

// Dialog and drawer portals do not render in a static server markup, so each surface becomes a
// marker element around its children.
vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const wrapper = (surface: string) =>
    function Surface({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-surface': surface }, children);
    };
  const part = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Dialog: wrapper('dialog'),
    DialogContent: part,
    DialogDescription: part,
    DialogHeader: part,
    DialogTitle: part,
    Drawer: wrapper('drawer'),
    DrawerContent: part,
    DrawerDescription: part,
    DrawerHeader: part,
    DrawerTitle: part,
  };
});

const mockedUseMediaQuery = vi.mocked(useMediaQuery);

function render(desktop: boolean | null): string {
  mockedUseMediaQuery.mockReturnValue(desktop);
  return renderToStaticMarkup(
    createElement(
      ContentFormDialogShell,
      {
        open: true,
        onOpenChange: () => {},
        title: 'Form title',
        description: 'Form description',
      },
      createElement('input', { name: 'field' }),
    ),
  );
}

describe('ContentFormDialogShell surface', () => {
  it('uses the dialog at desktop width', () => {
    expect(render(true)).toContain('data-surface="dialog"');
  });

  it.each([false, null])(
    'uses the drawer for a mobile width or the server render (%s)',
    (desktop) => {
      const markup = render(desktop);
      expect(markup).toContain('data-surface="drawer"');
      expect(markup).toContain('Form title');
      expect(markup).toContain('Form description');
      expect(markup).toContain('name="field"');
    },
  );
});
