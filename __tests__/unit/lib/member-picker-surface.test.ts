import { describe, expect, it } from 'vitest';
import {
  MEMBER_PICKER_DESKTOP_QUERY,
  resolveMemberPickerSurface,
} from '@/lib/member-picker-surface';

describe('MEMBER_PICKER_DESKTOP_QUERY', () => {
  it('is the lg media query the CSS table switches at', () => {
    expect(MEMBER_PICKER_DESKTOP_QUERY).toBe('(min-width: 1024px)');
  });
});

describe('resolveMemberPickerSurface', () => {
  it('drawers below lg and dialogs from lg', () => {
    expect(resolveMemberPickerSurface(false)).toBe('drawer');
    expect(resolveMemberPickerSurface(true)).toBe('dialog');
  });

  it('drawers before the query has an answer', () => {
    expect(resolveMemberPickerSurface(null)).toBe('drawer');
  });
});
