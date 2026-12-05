import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SidebarInset } from '@studiq/ui';

function className(html: string): string {
  const match = /class="([^"]*)"/.exec(html);
  return match?.[1] ?? '';
}

describe('SidebarInset', () => {
  it('shrinks below its content so a wide child scrolls inside the page, not the page', () => {
    // This box is a flex item in the shell's row. Without `min-w-0` its
    // automatic minimum size is the widest descendant (a table with a floor),
    // so the whole page grows and the toolbar's create action leaves the
    // viewport. The token is load-bearing: the mid-width overflow returns
    // without it.
    const html = renderToStaticMarkup(createElement(SidebarInset));
    expect(html).toContain('data-slot="sidebar-inset"');
    expect(className(html).split(/\s+/)).toContain('min-w-0');
  });
});
