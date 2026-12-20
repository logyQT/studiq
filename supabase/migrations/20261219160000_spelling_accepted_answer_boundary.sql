-- ==========================================================
-- The accepted spellings of a spelling item leave the client-readable surface (#1995).
--
-- A spelling item stores its accepted spellings as `question_options` rows. `content` is granted
-- to `authenticated`, so a student could select it through PostgREST for any visible unsealed
-- spelling item and bypass the reader redaction, the take-payload redaction and the immediate
-- feedback gate. A table-wide REVOKE cannot subtract from the table grant, so the answer moves to
-- a new column: `question_options` SELECT is column-scoped since 20261114120000, and the new
-- column is not granted to `authenticated`. The `content` of a spelling row stays empty so the
-- reader projection, the take payload and the frozen snapshot carry no key material.
--
-- Writes still go through the column grants (the table keeps INSERT/UPDATE/DELETE), and the
-- service-role key reader is the one path that reads `spelling_answer`. The option-replacing
-- functions write the new column from the `spelling_answer` field of their option objects.
--
-- Deploy: this migration first, the app in the same release.
-- ==========================================================

ALTER TABLE public.question_options
  ADD COLUMN IF NOT EXISTS spelling_answer text;

UPDATE public.question_options AS qo
SET spelling_answer = qo.content,
    content = ''
FROM public.questions AS q
WHERE qo.question_id = q.id
  AND q.type = 'spelling'
  AND qo.spelling_answer IS NULL;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.replace_question_options(p_question_id uuid, p_options jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_options IS NULL OR jsonb_typeof(p_options) <> 'array' THEN
    RAISE EXCEPTION 'p_options must be an array' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.questions q
  WHERE q.id = p_question_id
    AND q.created_by = auth.uid()
    AND q.status <> 'deleted'
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cannot replace the options of this question' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.question_options WHERE question_id = p_question_id;

  INSERT INTO public.question_options (question_id, content, is_correct, order_index, spelling_answer)
  SELECT p_question_id, o.content, o.is_correct, o.order_index, o.spelling_answer
  FROM jsonb_to_recordset(p_options)
    AS o(content text, is_correct boolean, order_index integer, spelling_answer text);
END;
$$;

REVOKE ALL ON FUNCTION public.replace_question_options(uuid, jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_question_options(uuid, jsonb) TO authenticated;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.create_question_with_options(
  p_question jsonb,
  p_options jsonb,
  p_topic_ids uuid[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_question IS NULL OR jsonb_typeof(p_question) <> 'object' THEN
    RAISE EXCEPTION 'p_question must be an object' USING ERRCODE = '22023';
  END IF;
  IF p_options IS NULL OR jsonb_typeof(p_options) <> 'array' THEN
    RAISE EXCEPTION 'p_options must be an array' USING ERRCODE = '22023';
  END IF;
  IF p_topic_ids IS NULL THEN
    RAISE EXCEPTION 'p_topic_ids must not be null' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.questions (
    type, content, explanation, model_answer,
    created_by, organization_id, visibility, bank_id
  )
  VALUES (
    (p_question->>'type')::public.question_type,
    p_question->>'content',
    p_question->>'explanation',
    p_question->>'model_answer',
    auth.uid(),
    (p_question->>'organization_id')::uuid,
    (p_question->>'visibility')::public.visibility_type,
    (p_question->>'bank_id')::uuid
  )
  RETURNING id INTO v_id;

  INSERT INTO public.question_options (
    question_id, content, is_correct, order_index, match_group, match_side, spelling_answer
  )
  SELECT v_id, o.content, o.is_correct, o.order_index, o.match_group, o.match_side, o.spelling_answer
  FROM jsonb_to_recordset(p_options)
    AS o(content text, is_correct boolean, order_index integer, match_group uuid, match_side text, spelling_answer text);

  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT v_id, t.topic_id
  FROM unnest(p_topic_ids) AS t(topic_id);

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_question_with_options(jsonb, jsonb, uuid[])
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_question_with_options(jsonb, jsonb, uuid[])
  TO authenticated;

-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.create_questions_with_options(p_items jsonb)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_position integer := 0;
  v_salt uuid;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be an array' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_position := v_position + 1;
    IF jsonb_typeof(v_item->'options') IS DISTINCT FROM 'array'
      OR jsonb_typeof(v_item->'topic_ids') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'item % needs an options array and a topic_ids array', v_position
        USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v_item->'question') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'item % needs a question object', v_position
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF jsonb_array_length(p_items) = 0 THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  v_salt := gen_random_uuid();

  INSERT INTO public.questions (
    id, type, content, explanation, model_answer,
    created_by, organization_id, visibility, bank_id
  )
  SELECT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    (t.item->'question'->>'type')::public.question_type,
    t.item->'question'->>'content',
    t.item->'question'->>'explanation',
    t.item->'question'->>'model_answer',
    auth.uid(),
    (t.item->'question'->>'organization_id')::uuid,
    (t.item->'question'->>'visibility')::public.visibility_type,
    (t.item->'question'->>'bank_id')::uuid
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord);

  INSERT INTO public.question_options (
    question_id, content, is_correct, order_index, match_group, match_side, spelling_answer
  )
  SELECT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    o.content, o.is_correct, o.order_index, o.match_group, o.match_side, o.spelling_answer
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  CROSS JOIN LATERAL jsonb_to_recordset(t.item->'options')
    AS o(content text, is_correct boolean, order_index integer, match_group uuid, match_side text, spelling_answer text);

  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT
    (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid,
    wanted.topic_id
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
  CROSS JOIN LATERAL (
    SELECT value::uuid AS topic_id
    FROM jsonb_array_elements_text(t.item->'topic_ids')
  ) wanted;

  RETURN ARRAY(
    SELECT (
    overlay(
      overlay(md5(v_salt::text || ':' || t.ord::text) placing '4' from 13 for 1)
      placing 'a' from 17 for 1
    )
  )::uuid
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, ord)
    ORDER BY t.ord
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_questions_with_options(jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_questions_with_options(jsonb) TO authenticated;

-- #1836 added the one-transaction bank import after the first spelling draft. Its options
-- insert must write an accepted spelling to `spelling_answer` and leave `content` empty, or a
-- spelling file would land its key in the granted column. Every other rule of the function is
-- unchanged from `20261219140000_import_bank_questions.sql`.
-- public-rpc: actor=auth.uid()
CREATE OR REPLACE FUNCTION public.import_bank_questions(p_bank_id uuid, p_questions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_creator uuid;
  v_visibility public.question_banks.visibility%TYPE;
  v_items jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'import_bank_questions requires an authenticated user' USING ERRCODE = '42501';
  END IF;

  SELECT b.organization_id, b.created_by, b.visibility INTO v_org, v_creator, v_visibility
  FROM public.question_banks b
  WHERE b.id = p_bank_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'question bank not found' USING ERRCODE = 'P0002';
  END IF;

  -- Mirror can()/check() for QUESTION_CREATE and QUESTION_BANK_UPDATE. A personal
  -- bank needs its owner; an org bank needs question.create plus own scope on a
  -- bank the caller created or organization scope on another bank of the org.
  IF v_org IS NULL THEN
    IF v_creator IS DISTINCT FROM v_user THEN
      RAISE EXCEPTION 'import_bank_questions cannot write into bank %', p_bank_id
        USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT public.rls_caller_covers_permission(v_org, 'question.create', 'own')
       OR NOT public.rls_caller_covers_permission(
         v_org,
         'question_bank.update',
         CASE WHEN v_creator = v_user THEN 'own' ELSE 'organization' END
       ) THEN
      RAISE EXCEPTION 'import_bank_questions cannot write into bank %', p_bank_id
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Each question gets its id once, so the three inserts name the same rows.
  SELECT coalesce(jsonb_agg(e.item || jsonb_build_object('id', gen_random_uuid()) ORDER BY e.n), '[]')
  INTO v_items
  FROM jsonb_array_elements(p_questions) WITH ORDINALITY AS e(item, n);

  -- Topics match by lower-cased name among those of the caller in the tenant of
  -- the bank. The first spelling in the file names a new one.
  INSERT INTO public.topics (name, created_by, organization_id, visibility)
  SELECT DISTINCT ON (lower(w.name)) w.name, v_user, v_org, 'personal'
  FROM jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, n)
  CROSS JOIN LATERAL jsonb_array_elements_text(i.item -> 'topics') WITH ORDINALITY AS w(name, m)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.topics t
    WHERE t.created_by = v_user
      AND t.organization_id IS NOT DISTINCT FROM v_org
      AND lower(t.name) = lower(w.name)
  )
  ORDER BY lower(w.name), i.n, w.m;

  INSERT INTO public.questions (
    id, type, content, explanation, model_answer, created_by, organization_id, visibility, bank_id
  )
  SELECT
    (i.item ->> 'id')::uuid,
    (i.item ->> 'type')::public.question_type,
    i.item ->> 'content',
    i.item ->> 'explanation',
    i.item ->> 'modelAnswer',
    v_user,
    v_org,
    v_visibility,
    p_bank_id
  FROM jsonb_array_elements(v_items) AS i(item);

  INSERT INTO public.question_options (
    question_id, content, is_correct, order_index, spelling_answer
  )
  SELECT
    (i.item ->> 'id')::uuid,
    CASE WHEN i.item ->> 'type' = 'spelling' THEN '' ELSE a.answer ->> 'content' END,
    CASE WHEN i.item ->> 'type' = 'spelling' THEN true
      ELSE (a.answer ->> 'isCorrect')::boolean END,
    (a.n - 1)::integer,
    CASE WHEN i.item ->> 'type' = 'spelling' THEN a.answer ->> 'content' ELSE NULL END
  FROM jsonb_array_elements(v_items) AS i(item)
  CROSS JOIN LATERAL jsonb_array_elements(i.item -> 'answers') WITH ORDINALITY AS a(answer, n);

  -- One topic per name, also where two older topics of the caller share it.
  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT ON (q.id, lower(w.name)) q.id, t.id
  FROM jsonb_array_elements(v_items) AS i(item)
  CROSS JOIN LATERAL (SELECT (i.item ->> 'id')::uuid AS id) AS q
  CROSS JOIN LATERAL jsonb_array_elements_text(i.item -> 'topics') AS w(name)
  JOIN public.topics t
    ON t.created_by = v_user
    AND t.organization_id IS NOT DISTINCT FROM v_org
    AND lower(t.name) = lower(w.name)
  ORDER BY q.id, lower(w.name), t.id;

  RETURN jsonb_build_object('imported', jsonb_array_length(v_items));
END;
$$;

REVOKE ALL ON FUNCTION public.import_bank_questions(uuid, jsonb)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.import_bank_questions(uuid, jsonb) TO authenticated;
