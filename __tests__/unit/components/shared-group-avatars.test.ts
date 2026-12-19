import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { SharedGroupAvatars } from '@/components/sharing/share-card-controls';
import en from '@/i18n/messages/en.json';

const groups = Array.from({ length: 6 }, (_, index) => ({
  id: `group-${index + 1}`,
  name: `Group ${index + 1}`,
}));

function render(
  groupsToShow = groups,
  props: {
    onUnshare?: (groupId: string) => void;
    unshareableGroupIds?: string[];
  } = { onUnshare: () => {} },
): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(SharedGroupAvatars, {
        targetName: 'Cell Biology',
        groups: groupsToShow,
        ...props,
      }),
    ),
  );
}

describe('SharedGroupAvatars', () => {
  it('shows at most five shared groups in a fixed expanded-width stack', () => {
    const markup = render();

    expect(markup.match(/data-slot="shared-group-stack"/g) ?? []).toHaveLength(1);
    expect(markup.match(/type="button"/g) ?? []).toHaveLength(5);
    expect(markup).toContain('style="width:136px"');
    expect(markup).toContain('Unshare Cell Biology from Group 1');
    expect(markup).toContain('Unshare Cell Biology from Group 5');
    expect(markup).not.toContain('Group 6');
  });

  it('uses opaque per-group colors and unshare dialog triggers', () => {
    const markup = render();

    expect(
      markup.match(/style="background-color:#[0-9a-fA-F]{6};color:#[0-9a-fA-F]{6}"/g) ?? [],
    ).toHaveLength(5);
    expect(markup.match(/aria-haspopup="dialog"/g) ?? []).toHaveLength(5);
  });

  it('overlaps the resting avatars and spreads them on card hover and focus', () => {
    const markup = render();

    expect(markup.match(/-ml-2\b/g) ?? []).toHaveLength(4);
    expect(markup.match(/group-hover:ml-1/g) ?? []).toHaveLength(4);
    expect(markup.match(/group-focus-within:ml-1/g) ?? []).toHaveLength(4);
  });

  it('renders non-interactive labelled avatars when the viewer cannot unshare', () => {
    const markup = render(groups.slice(0, 2), {});

    expect(markup).not.toContain('type="button"');
    expect(markup).not.toContain('aria-haspopup="dialog"');
    expect(markup).not.toContain('cursor-pointer');
    expect(markup.match(/role="img"/g) ?? []).toHaveLength(2);
    expect(markup).toContain('aria-label="Shared with Group 1"');
    expect(markup).toContain('aria-label="Shared with Group 2"');
  });

  it('keeps unshare triggers for taught groups and static avatars for the others', () => {
    const markup = render(groups.slice(0, 2), {
      onUnshare: () => {},
      unshareableGroupIds: ['group-2'],
    });

    expect(markup.match(/type="button"/g) ?? []).toHaveLength(1);
    expect(markup).toContain('Unshare Cell Biology from Group 1');
    expect(markup).not.toContain('Unshare Cell Biology from Group 2');
    expect(markup).toContain('aria-label="Shared with Group 2"');
  });
});
