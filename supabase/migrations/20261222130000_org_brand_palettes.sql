-- ==========================================
-- Organization brand palettes: two more seeds and an enforced scheme.
--
-- `brand_color` stays the primary seed. The generator in
-- `packages/palette` derives the full light and dark token maps; only the
-- seeds and the scheme are stored.
-- ==========================================

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS brand_background_color text,
  ADD COLUMN IF NOT EXISTS brand_accent_color text,
  ADD COLUMN IF NOT EXISTS brand_scheme text NOT NULL DEFAULT 'user';

ALTER TABLE public.organizations
  DROP CONSTRAINT IF EXISTS organizations_brand_scheme_check;

ALTER TABLE public.organizations
  ADD CONSTRAINT organizations_brand_scheme_check
  CHECK (brand_scheme IN ('user', 'system', 'light', 'dark'));
