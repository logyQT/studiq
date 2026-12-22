'use client';

import type { BrandScheme, PaletteTokens } from '@studiq/palette';
import { createContext, useContext } from 'react';

export interface Branding {
  /** Org logo URL, or null when branding is off / unset. */
  logoUrl: string | null;
  /** Primary seed (`#rrggbb`), or null when unset. */
  primaryColor: string | null;
  /** Background seed (`#rrggbb`), or null for the default surface tint. */
  backgroundColor: string | null;
  /** Accent seed (`#rrggbb`), or null when derived from primary. */
  accentColor: string | null;
  /** Scheme enforced by the active org, or `user` when the member chooses. */
  scheme: BrandScheme;
  /** Generated token maps, or null when the org has no seeds. */
  palette: PaletteTokens | null;
  /** True when the active org is entitled to branding. */
  isEnabled: boolean;
  /** The org the snapshot belongs to, or null. */
  orgId: string | null;
}

const DEFAULT_BRANDING: Branding = {
  logoUrl: null,
  primaryColor: null,
  backgroundColor: null,
  accentColor: null,
  scheme: 'user',
  palette: null,
  isEnabled: false,
  orgId: null,
};

export const BrandingContext = createContext<Branding | null>(null);

/** Reads the server snapshot or the live client update from `BrandingProvider`. */
export function useBranding(): Branding {
  return useContext(BrandingContext) ?? DEFAULT_BRANDING;
}
