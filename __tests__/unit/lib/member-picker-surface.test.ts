import { describe, expect, it } from 'vitest';
import {
  MEMBER_PICKER_DESKTOP_MIN_WIDTH,
  resolveMemberPickerSurface,
} from '@/lib/member-picker-surface';

describe('resolveMemberPickerSurface', () => {
  it('drawers below lg and switches at lg itself', () => {
    expect(MEMBER_PICKER_DESKTOP_MIN_WIDTH).toBe(1024);
    expect(resolveMemberPickerSurface(390)).toBe('drawer');
    expect(resolveMemberPickerSurface(1023)).toBe('drawer');
    expect(resolveMemberPickerSurface(1024)).toBe('dialog');
    expect(resolveMemberPickerSurface(1440)).toBe('dialog');
  });

  it('drawers before the width is known', () => {
    expect(resolveMemberPickerSurface(null)).toBe('drawer');
  });
});
