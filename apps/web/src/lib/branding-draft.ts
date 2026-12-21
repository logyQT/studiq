import { isRecord } from '@/lib/unknown-value';
import {
  BRAND_HEX_PATTERN,
  buildBrandingSnapshot,
  isBrandScheme,
  type BrandScheme,
  type BrandingSnapshot,
} from '@studiq/palette';

/** Client-only branding settings fields shared by the form and the draft. */
export interface BrandingFields {
  primary: string | null;
  background: string | null;
  accent: string | null;
  scheme: BrandScheme;
}

/** Client-only draft of the active org's branding settings. Never sent until Save. */
export interface BrandingDraft extends BrandingFields {
  orgId: string;
}

export const BRANDING_DRAFT_STORAGE_KEY = 'studiq-brand-draft';

function isColorOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && BRAND_HEX_PATTERN.test(value));
}

function isBrandingDraft(value: unknown): value is BrandingDraft {
  if (!isRecord(value)) return false;
  const record = value;
  return (
    typeof record.orgId === 'string' &&
    isColorOrNull(record.primary) &&
    isColorOrNull(record.background) &&
    isColorOrNull(record.accent) &&
    isBrandScheme(record.scheme)
  );
}

/** Parse a draft from sessionStorage; invalid or absent values are ignored. */
export function parseStoredBrandingDraft(raw: string | null): BrandingDraft | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isBrandingDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sameColor(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
}

/** True when the draft differs from the saved branding snapshot it previews. */
export function isBrandingDraftDirty(
  draft: BrandingDraft | null,
  snapshot: BrandingSnapshot | null,
): boolean {
  if (!draft || draft.orgId !== snapshot?.orgId) return false;
  return (
    !sameColor(draft.primary, snapshot.primaryColor) ||
    !sameColor(draft.background, snapshot.backgroundColor) ||
    !sameColor(draft.accent, snapshot.accentColor) ||
    draft.scheme !== snapshot.scheme
  );
}

/** True when the form fields equal the saved row, so preview mode can end. */
export function isSameBrandingFields(a: BrandingFields, b: BrandingFields): boolean {
  return (
    sameColor(a.primary, b.primary) &&
    sameColor(a.background, b.background) &&
    sameColor(a.accent, b.accent) &&
    a.scheme === b.scheme
  );
}

/**
 * Apply an unsaved draft over the saved snapshot. An invalid seed set keeps
 * the saved palette and previews only the chosen scheme; a draft from another
 * organization never applies.
 */
export function applyBrandingDraft(
  base: BrandingSnapshot | null,
  draft: BrandingDraft | null,
): BrandingSnapshot | null {
  if (!base || draft?.orgId !== base.orgId) return base;
  const result = buildBrandingSnapshot({
    orgId: base.orgId,
    logoUrl: base.logoUrl,
    seeds: { primary: draft.primary, background: draft.background, accent: draft.accent },
    scheme: draft.scheme,
  });
  return result.ok ? result.snapshot : { ...base, scheme: draft.scheme };
}

/**
 * A draft belongs only to its own active organization. `undefined` means the
 * active scope is not resolved yet; `null` means the personal workspace or no
 * organization, which has no branding and discards the draft.
 */
export function shouldDiscardBrandingDraft(
  draft: BrandingDraft | null,
  activeOrgId: string | null | undefined,
): boolean {
  if (!draft || activeOrgId === undefined) return false;
  return activeOrgId === null || draft.orgId !== activeOrgId;
}
