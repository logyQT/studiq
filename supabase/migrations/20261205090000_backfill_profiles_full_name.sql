-- ==========================================
-- Backfill public.profiles.full_name from the sign-up name.
--
-- `profiles.full_name` is the account name every roster reads, but it was
-- written only once at sign-up by handle_new_user(). AuthService.updateProfile
-- now writes it on every rename (#1751); rows created before that write existed
-- still carry the sign-up name while auth.users.raw_user_meta_data->>'name' has
-- since changed. Copy the metadata name onto every row where the two differ.
--
-- Only a non-empty metadata name is copied: a row without one keeps whatever it
-- has, so this never erases a real name. The IS DISTINCT FROM guard makes a
-- second run a no-op. `profiles` has no `updated_at` column.
-- ==========================================

UPDATE public.profiles AS p
SET full_name = u.raw_user_meta_data ->> 'name'
FROM auth.users AS u
WHERE u.id = p.id
  AND nullif(btrim(u.raw_user_meta_data ->> 'name'), '') IS NOT NULL
  AND p.full_name IS DISTINCT FROM u.raw_user_meta_data ->> 'name';
