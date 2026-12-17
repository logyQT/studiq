-- Idempotency key of the batch save of flashcards (#1514). A client that lost the
-- answer sends the batch again with the same key, and the batch is written once.
-- A key belongs to one user and lasts 24 hours.
CREATE TABLE public.flashcard_batch_keys (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  key uuid NOT NULL,
  request_hash text NOT NULL,
  card_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, key)
);

ALTER TABLE public.flashcard_batch_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Own batch keys" ON public.flashcard_batch_keys
  FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.flashcard_batch_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.flashcard_batch_keys TO authenticated;
GRANT ALL ON TABLE public.flashcard_batch_keys TO service_role;

-- The key, the cards and the topic links are one transaction. A second call with
-- the same key waits for the first one on the primary key, then returns its cards.
-- `bulk_create_flashcards` keeps the permission checks.
-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.bulk_create_flashcards_once(
  p_idempotency_key uuid,
  p_cards jsonb,
  p_organization_id uuid DEFAULT NULL,
  p_visibility text DEFAULT 'personal',
  p_deck_ids uuid[] DEFAULT '{}',
  p_topic_ids uuid[] DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_hash text := pg_catalog.md5(
    pg_catalog.jsonb_build_array(p_organization_id, p_deck_ids, p_topic_ids, p_cards)::text
  );
  v_first_hash text;
  v_ids uuid[];
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'bulk_create_flashcards_once requires an authenticated user'
      USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.flashcard_batch_keys k
  WHERE k.user_id = v_user_id AND k.created_at < pg_catalog.now() - interval '24 hours';

  INSERT INTO public.flashcard_batch_keys (user_id, key, request_hash)
  VALUES (v_user_id, p_idempotency_key, v_hash)
  ON CONFLICT DO NOTHING;

  IF NOT FOUND THEN
    SELECT k.request_hash, k.card_ids INTO v_first_hash, v_ids
    FROM public.flashcard_batch_keys k
    WHERE k.user_id = v_user_id AND k.key = p_idempotency_key;

    IF v_first_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION 'idempotency key was used for another batch'
        USING ERRCODE = '23505';
    END IF;

  ELSE
    SELECT pg_catalog.array_agg(c.id) INTO v_ids
    FROM public.bulk_create_flashcards(
      p_cards, v_user_id, p_organization_id, p_visibility, p_deck_ids, p_topic_ids
    ) AS c;

    UPDATE public.flashcard_batch_keys k SET card_ids = v_ids
    WHERE k.user_id = v_user_id AND k.key = p_idempotency_key;
  END IF;

  RETURN (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.id), '[]'::jsonb)
    FROM public.flashcards f
    WHERE f.id = ANY(v_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_create_flashcards_once(uuid, jsonb, uuid, text, uuid[], uuid[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_create_flashcards_once(uuid, jsonb, uuid, text, uuid[], uuid[])
  TO authenticated, service_role;
