import { normalizeOrgId, sameOrgId } from '@studiq/server/lib/org-id';
import { describe, expect, it } from 'vitest';

/**
 * #1759: the `active_org_id` cookie is stored verbatim, while PostgREST returns
 * uuids in lowercase. These two helpers are the whole comparison rule: fold hex
 * case, and never let a different uuid match.
 */
const ORG = '00000000-0000-4000-8000-00000000000e';
const ORG_UPPER = '00000000-0000-4000-8000-00000000000E';
const OTHER_ORG = '00000000-0000-4000-8000-00000000000a';
const OTHER_ORG_UPPER = '00000000-0000-4000-8000-00000000000A';

describe('normalizeOrgId', () => {
  it('folds the hex case of a uuid', () => {
    expect(normalizeOrgId(ORG_UPPER)).toBe(ORG);
  });

  it('leaves a canonical id unchanged', () => {
    expect(normalizeOrgId(ORG)).toBe(ORG);
  });

  it('does not validate: a non-uuid value is only lowercased', () => {
    expect(normalizeOrgId('NOT-A-UUID')).toBe('not-a-uuid');
  });
});

describe('sameOrgId', () => {
  it('matches the same organization in mixed case', () => {
    expect(sameOrgId(ORG_UPPER, ORG)).toBe(true);
    expect(sameOrgId(ORG, ORG_UPPER)).toBe(true);
    expect(sameOrgId(ORG_UPPER, ORG_UPPER)).toBe(true);
  });

  it('refuses a different uuid in either case', () => {
    expect(sameOrgId(OTHER_ORG, ORG)).toBe(false);
    expect(sameOrgId(OTHER_ORG_UPPER, ORG)).toBe(false);
    expect(sameOrgId(OTHER_ORG, ORG_UPPER)).toBe(false);
    expect(sameOrgId(ORG, OTHER_ORG_UPPER)).toBe(false);
  });

  it('refuses a missing side', () => {
    expect(sameOrgId(null, ORG)).toBe(false);
    expect(sameOrgId(ORG, null)).toBe(false);
    expect(sameOrgId(undefined, ORG)).toBe(false);
    expect(sameOrgId(ORG, undefined)).toBe(false);
    expect(sameOrgId(null, null)).toBe(false);
  });
});
