import {
  applyBrandingDraft,
  isBrandingDraftDirty,
  isSameBrandingFields,
  parseStoredBrandingDraft,
  shouldDiscardBrandingDraft,
  type BrandingDraft,
  type BrandingFields,
} from '@/lib/branding-draft';
import { buildBrandingSnapshot, type BrandingSnapshot } from '@studiq/palette';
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

  it('discards a draft only once the active organization is known to differ', () => {
    expect(shouldDiscardBrandingDraft(draft, undefined)).toBe(false);
    expect(shouldDiscardBrandingDraft(null, 'org-2')).toBe(false);
    expect(shouldDiscardBrandingDraft(draft, 'org-1')).toBe(false);
    expect(shouldDiscardBrandingDraft(draft, 'org-2')).toBe(true);
    expect(shouldDiscardBrandingDraft(draft, null)).toBe(true);
  });

  it('applies a draft to its own org and keeps the saved palette when the draft seeds are invalid', () => {
    const saved = buildBrandingSnapshot({
      orgId: 'org-1',
      logoUrl: null,
      seeds: { primary: '#6d28d9', background: '#f5f1fa', accent: '#f2a900' },
      scheme: 'dark',
    });
    if (!saved.ok) throw new Error('fixture palette failed');
    const base = saved.snapshot;

    const applied = applyBrandingDraft(base, { ...draft, scheme: 'light' });
    expect(applied?.scheme).toBe('light');
    expect(applied?.palette).not.toBe(base.palette);

    // Accent equal to primary violates the separation rule: the saved palette stays, only the scheme previews.
    const invalid = applyBrandingDraft(base, {
      ...draft,
      primary: '#123456',
      background: '#FDF2F8',
      accent: '#123456',
      scheme: 'dark',
    });
    expect(invalid?.palette).toBe(base.palette);
    expect(invalid?.primaryColor).toBe(base.primaryColor);
    expect(invalid?.scheme).toBe('dark');

    expect(applyBrandingDraft(base, { ...draft, orgId: 'org-2' })).toBe(base);
    expect(applyBrandingDraft(null, draft)).toBeNull();
  });
});
