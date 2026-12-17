import { describe, expect, it } from 'vitest';
import { hasControlCharacter } from '@/lib/control-characters';

describe('hasControlCharacter', () => {
  it('accepts a plain printable key', () => {
    expect(hasControlCharacter('sk-live-abc_123.DEF')).toBe(false);
  });

  it('rejects NUL and DEL', () => {
    expect(hasControlCharacter('\u0000')).toBe(true);
    expect(hasControlCharacter('abc\u007f')).toBe(true);
  });

  it('keeps the printable boundary: space and 0x7e are accepted, 0x1f and 0x7f rejected', () => {
    expect(hasControlCharacter(' ')).toBe(false);
    expect(hasControlCharacter('~')).toBe(false);
    expect(hasControlCharacter('\u001f')).toBe(true);
    expect(hasControlCharacter('\u007f')).toBe(true);
  });

  it('handles a multi-byte character without reading the wrong code unit', () => {
    expect(hasControlCharacter('klucz-é-✓')).toBe(false);
    expect(hasControlCharacter('🔑')).toBe(false);
  });
});
