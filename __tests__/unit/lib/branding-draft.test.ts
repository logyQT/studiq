import {
  isBrandingDraftDirty,
  isSameBrandingFields,
  parseStoredBrandingDraft,
  type BrandingDraft,
  type BrandingFields,
} from '@/lib/branding-draft';
import type { BrandingSnapshot } from '@studiq/palette';
import { describe, expect, it } from 'vitest';

const fields: BrandingFields = {
  primary: '#6D28D9',
  background: '#F5F1FA',
  accent: '#F2A900',
  scheme: 'dark',
};
const draft: BrandingDraft = { orgId: 'org-1', ...fields };
const snapshot: BrandingSnapshot = {
  orgId: 'org-1',
  logoUrl: null,
  primaryColor: '#6d28d9',
  backgroundColor: '#f5f1fa',
  accentColor: '#f2a900',
  scheme: 'dark',
  palette: null,
};

describe('branding draft', () => {
  it('round-trips a valid stored draft and drops malformed storage', () => {
    expect(parseStoredBrandingDraft(JSON.stringify(draft))).toEqual(draft);
    expect(parseStoredBrandingDraft(null)).toBeNull();
    expect(parseStoredBrandingDraft('not json')).toBeNull();
    expect(parseStoredBrandingDraft(JSON.stringify({ ...draft, primary: 'purple' }))).toBeNull();
    expect(parseStoredBrandingDraft(JSON.stringify({ ...draft, scheme: 'auto' }))).toBeNull();
  });

  it('compares case-insensitively against the saved snapshot and organization fields', () => {
    expect(isBrandingDraftDirty(draft, snapshot)).toBe(false);
    expect(isSameBrandingFields(fields, { ...fields, primary: '#6d28d9' })).toBe(true);
  });

  it('flags fields that differ from the saved snapshot or another organization', () => {
    expect(isBrandingDraftDirty({ ...draft, scheme: 'light' }, snapshot)).toBe(true);
    expect(isBrandingDraftDirty({ ...draft, accent: null }, snapshot)).toBe(true);
    expect(isBrandingDraftDirty({ ...draft, orgId: 'org-2' }, snapshot)).toBe(false);
    expect(isBrandingDraftDirty(draft, null)).toBe(false);
    expect(isSameBrandingFields(fields, { ...fields, accent: null })).toBe(false);
  });
});
