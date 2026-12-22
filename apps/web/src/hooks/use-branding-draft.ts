'use client';

import { createContext, useContext } from 'react';
import type { BrandingDraft } from '@/lib/branding-draft';

export interface BrandingDraftState {
  draft: BrandingDraft | null;
  dirty: boolean;
  setDraft: (draft: BrandingDraft) => void;
  clearDraft: () => void;
}

const NOOP_DRAFT: BrandingDraftState = {
  draft: null,
  dirty: false,
  setDraft: () => {},
  clearDraft: () => {},
};

export const BrandingDraftContext = createContext<BrandingDraftState>(NOOP_DRAFT);

export function useBrandingDraft(): BrandingDraftState {
  return useContext(BrandingDraftContext);
}
