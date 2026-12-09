import { classifySetupError, normaliseInviteInput, validateCreateName } from '@/lib/setup-flow';
import { ApiError } from '@/lib/api';
import { describe, expect, it } from 'vitest';

const CODE = '0123456789abcdef0123456789abcdef';

describe('normaliseInviteInput — a pasted link becomes its code in place', () => {
  it('reads the token out of a link and changes the field', () => {
    expect(normaliseInviteInput(`https://app.example/join?token=${CODE}`)).toEqual({
      value: CODE,
      changed: true,
    });
  });

  it('keeps a bare code exactly as typed', () => {
    expect(normaliseInviteInput(CODE)).toEqual({ value: CODE, changed: false });
  });

  it('keeps a link without a token for the server to refuse', () => {
    const link = 'https://app.example/join';
    expect(normaliseInviteInput(link)).toEqual({ value: link, changed: false });
  });
});

describe('validateCreateName', () => {
  it('rejects an empty or whitespace-only name', () => {
    expect(validateCreateName('')).toBe('empty');
    expect(validateCreateName('   ')).toBe('empty');
  });

  it('accepts a name', () => {
    expect(validateCreateName('Matematyka 2B')).toBeNull();
  });
});

describe('classifySetupError — inline mapping, never a toast', () => {
  it('maps a refused invitation to the invalid-code field block', () => {
    expect(classifySetupError(new ApiError('GONE', 410))).toEqual({
      kind: 'invalid-code',
      code: 'GONE',
    });
    expect(classifySetupError(new ApiError('NOT_FOUND', 404))).toEqual({
      kind: 'invalid-code',
      code: 'NOT_FOUND',
    });
  });

  it('maps a full space to its own retry block', () => {
    expect(classifySetupError(new ApiError('USAGE_LIMIT_EXCEEDED', 429))).toEqual({
      kind: 'org-full',
      code: 'USAGE_LIMIT_EXCEEDED',
    });
  });

  it('maps every other failure to the server block', () => {
    expect(classifySetupError(new ApiError('INTERNAL_SERVER', 500))).toEqual({
      kind: 'server',
      code: 'INTERNAL_SERVER',
    });
    expect(classifySetupError(new Error('offline'))).toEqual({ kind: 'server', code: null });
  });
});
