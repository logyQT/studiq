import { AccountType } from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import { classifyPersonaChangeError, resolveAccountPersona } from '@/lib/account-persona';
import { ApiError } from '@/lib/api';

describe('resolveAccountPersona', () => {
  it('prefers a verified claim over the metadata copy', () => {
    expect(resolveAccountPersona(AccountType.EDUCATOR, AccountType.STUDENT)).toBe(
      AccountType.EDUCATOR,
    );
  });

  it('falls back to valid metadata when the claim is absent or invalid', () => {
    expect(resolveAccountPersona(null, AccountType.MANAGER)).toBe(AccountType.MANAGER);
    expect(resolveAccountPersona('typo', AccountType.STUDENT)).toBe(AccountType.STUDENT);
  });

  it('answers null when neither value is a valid persona', () => {
    expect(resolveAccountPersona(null, null)).toBeNull();
    expect(resolveAccountPersona('typo', 42)).toBeNull();
  });
});

describe('classifyPersonaChangeError', () => {
  it('maps a 409 status to conflict even when the code differs', () => {
    expect(classifyPersonaChangeError(new ApiError('BAD_REQUEST', 409))).toBe('conflict');
  });

  it('maps a CONFLICT code to conflict even when the status differs', () => {
    expect(classifyPersonaChangeError(new ApiError('CONFLICT', 500))).toBe('conflict');
  });

  it('maps a 503 status to refresh even when the code differs', () => {
    expect(classifyPersonaChangeError(new ApiError('INTERNAL_SERVER', 503))).toBe('refresh');
  });

  it('maps a SERVICE_UNAVAILABLE code to refresh even when the status differs', () => {
    expect(classifyPersonaChangeError(new ApiError('SERVICE_UNAVAILABLE', 500))).toBe('refresh');
  });

  it('maps every other API or unknown failure to generic', () => {
    expect(classifyPersonaChangeError(new ApiError('BAD_REQUEST', 400))).toBe('generic');
    expect(classifyPersonaChangeError(new Error('offline'))).toBe('generic');
    expect(classifyPersonaChangeError(null)).toBe('generic');
  });
});
