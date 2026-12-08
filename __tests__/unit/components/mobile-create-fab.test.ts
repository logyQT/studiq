/**
 * Guard for the phone create button (#1802 correction).
 *
 * A surface that already has an action menu keeps a floating create control: one
 * 56 px primary button in the bottom-right corner, below `sm` only, whose tap
 * runs the create action. The caller hides it while a selection is active.
 */

import { createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { findElementOfType } from '#test/helpers/react-tree';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { Button } from '@studiq/ui';

function render(label: string): string {
  return renderToStaticMarkup(createElement(MobileCreateFab, { label, onCreate: () => {} }));
}

describe('mobile create fab', () => {
  it('is one 56px primary button at the bottom-right corner, below sm', () => {
    const markup = render('New deck');
    const buttons = [...markup.matchAll(/<button\b[^>]*>/g)].map(([tag]) => tag);

    expect(buttons).toHaveLength(1);
    const classAttribute = /class="([^"]*)"/.exec(buttons[0] ?? '')?.[1] ?? '';
    const classes = classAttribute.split(/\s+/);
    for (const token of [
      'fixed',
      'bottom-6',
      'right-6',
      'z-50',
      'size-14',
      'rounded-full',
      'sm:hidden',
    ]) {
      expect(classes, `the button carries ${token}`).toContain(token);
    }
  });

  it('names the button with the action’s own label and hides the glyph', () => {
    const markup = render('New bank');

    expect(markup).toContain('aria-label="New bank"');
    expect(markup).toContain('aria-hidden="true"');
  });

  it('runs the create action on one tap', () => {
    const onCreate = vi.fn<() => void>();
    const button = findElementOfType(MobileCreateFab({ label: 'New topic', onCreate }), Button);
    if (!isValidElement<{ onClick: () => void }>(button)) {
      throw new Error('the fab renders no button');
    }

    button.props.onClick();

    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
