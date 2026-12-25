import {
  classifySetupError,
  clearsInviteHandoff,
  normaliseInviteInput,
  resolveCompletionFact,
  resolveInviteTokenState,
  setupFailureReason,
  validateCreateName,
  type SetupSubmitError,
} from '@/lib/setup-flow';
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
  it('maps an unknown code to the invalid-code field block', () => {
    expect(classifySetupError(new ApiError('NOT_FOUND', 404))).toEqual({
      kind: 'invalid-code',
      code: 'NOT_FOUND',
    });
  });

  it('maps a spent token to its own already-used block', () => {
    expect(classifySetupError(new ApiError('GONE', 410))).toEqual({
      kind: 'already-used',
      code: 'GONE',
    });
  });

  it('maps a full space to its own retry block', () => {
    expect(classifySetupError(new ApiError('USAGE_LIMIT_EXCEEDED', 429))).toEqual({
      kind: 'org-full',
      code: 'USAGE_LIMIT_EXCEEDED',
    });
  });

  it('maps the class-invitation refusal to its own instruction', () => {
    expect(classifySetupError(new ApiError('UNPROCESSABLE_ENTITY', 422))).toEqual({
      kind: 'class-invite',
      code: 'UNPROCESSABLE_ENTITY',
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

describe('setupFailureReason — every failure kind maps to one bounded reason', () => {
  it('maps each classified kind to its documented reason', () => {
    expect(setupFailureReason(classifySetupError(new ApiError('NOT_FOUND', 404)))).toBe(
      'invalid-code',
    );
    expect(setupFailureReason(classifySetupError(new ApiError('GONE', 410)))).toBe('expired-code');
    expect(setupFailureReason(classifySetupError(new ApiError('UNPROCESSABLE_ENTITY', 422)))).toBe(
      'class-invite',
    );
    expect(setupFailureReason(classifySetupError(new ApiError('USAGE_LIMIT_EXCEEDED', 429)))).toBe(
      'org-full',
    );
    expect(setupFailureReason(classifySetupError(new ApiError('INTERNAL_SERVER', 500)))).toBe(
      'server',
    );
  });

  it('maps a transport failure to the network reason', () => {
    expect(setupFailureReason(classifySetupError(new ApiError('NETWORK_ERROR', 0)))).toBe(
      'network',
    );
  });

  it('maps an unclassified server failure to server', () => {
    const error: SetupSubmitError = { kind: 'server', code: null };
    expect(setupFailureReason(error)).toBe('server');
  });
});

describe('clearsInviteHandoff — a spent handoff stops describing a pending join', () => {
  const TOKEN = '0123456789abcdef0123456789abcdef';

  it('clears the handoff of a finished join that arrived with a token', () => {
    expect(clearsInviteHandoff({ action: 'join', intent: 'join', token: TOKEN })).toBe(true);
  });

  it('keeps the handoff when nothing accepted an invitation', () => {
    expect(clearsInviteHandoff({ action: 'create', intent: 'join', token: TOKEN })).toBe(false);
    expect(clearsInviteHandoff({ action: 'skip', intent: 'join', token: TOKEN })).toBe(false);
    expect(clearsInviteHandoff({ action: 'join', intent: null, token: TOKEN })).toBe(false);
  });

  it('keeps a bare intent=join visit, whose form is the asked-for step', () => {
    expect(clearsInviteHandoff({ action: 'join', intent: 'join', token: null })).toBe(false);
    expect(clearsInviteHandoff({ action: 'join', intent: 'join', token: '' })).toBe(false);
  });

  it('treats the shortest non-empty code as a real handoff', () => {
    expect(clearsInviteHandoff({ action: 'join', intent: 'join', token: 'a' })).toBe(true);
  });
});

describe('resolveInviteTokenState — the handoff token decides, not the marker', () => {
  it('reads a successful preview as a usable invitation', () => {
    expect(resolveInviteTokenState({ isSuccess: true, error: null })).toBe('usable');
  });

  it('reads a spent token as spent', () => {
    expect(resolveInviteTokenState({ isSuccess: false, error: new ApiError('GONE', 410) })).toBe(
      'spent',
    );
  });

  it('reads a code no row carries as spent too: nothing can accept it', () => {
    expect(
      resolveInviteTokenState({ isSuccess: false, error: new ApiError('NOT_FOUND', 404) }),
    ).toBe('spent');
  });

  it('reads a failed preview as spent rather than reopening a step that cannot finish', () => {
    expect(
      resolveInviteTokenState({ isSuccess: false, error: new ApiError('INTERNAL_SERVER', 500) }),
    ).toBe('spent');
  });

  it('has no state until the preview answers', () => {
    expect(resolveInviteTokenState({ isSuccess: false, error: null })).toBeNull();
  });
});

describe('resolveCompletionFact — the profile marker outranks a local flag', () => {
  it('reads the server marker when the profile carries one', () => {
    expect(
      resolveCompletionFact({
        serverCompletedAt: '2026-12-10T11:00:00.000Z',
        localCompletedAt: '2026-12-10T11:00:05.000Z',
      }),
    ).toBe('2026-12-10T11:00:00.000Z');
  });

  it('keeps the local fact only until the read lands', () => {
    expect(
      resolveCompletionFact({
        serverCompletedAt: null,
        localCompletedAt: '2026-12-10T11:00:05.000Z',
      }),
    ).toBe('2026-12-10T11:00:05.000Z');
  });

  it('answers null when neither holds a completion', () => {
    expect(resolveCompletionFact({ serverCompletedAt: null, localCompletedAt: null })).toBeNull();
  });
});
