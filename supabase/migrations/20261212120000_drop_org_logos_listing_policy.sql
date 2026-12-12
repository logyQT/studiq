-- ==========================================
-- Drop the org-logos listing policy
--
-- The Supabase advisor (rule 0025_public_bucket_allows_listing) reports
-- public_bucket_allows_listing on `org-logos`: a broad SELECT policy on
-- storage.objects for role `public` lets any client list every logo in the
-- bucket.
--
-- The policy was documentation, not a requirement. A public bucket serves an
-- object through its public URL (`getPublicUrl()`) without a SELECT policy, so
-- removing it keeps logo display working while closing the listing. Writes
-- still work because uploads go through the service role in
-- packages/server/src/services/storage.service.ts's uploadToBucket(), and the
-- service role bypasses RLS.
-- ==========================================

DROP POLICY IF EXISTS "org_logos_select_public" ON storage.objects;
