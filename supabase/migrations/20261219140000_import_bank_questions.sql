-- ==========================================================
-- #1836: import a file of questions into a bank in one transaction.
--
-- The service wrote the questions, then their options and topic links, in
-- separate requests, and deleted the questions again when a later write failed.
-- That delete could fail, and the topics that the import created stayed.
--
-- SECURITY INVOKER: the RLS of the caller applies. The service checks
-- question.create, question_bank.update and the plan limit before the call.
-- The function repeats the permission checks, like `import_flashcards`, so a
-- direct RPC caller cannot skip the application layer (ADR-0021 decision 2).
--
-- The bank gives the organisation and the visibility, and the actor is
-- auth.uid(). The ids are chosen here. The payload is the validated file:
-- [{ type, content, explanation?, modelAnswer?, topics: [name], answers:
--    [{ content, isCorrect }] }].
--
-- Deploy: this migration first, the app in the same release.
-- ==========================================================

-- public-rpc: actor=auth.uid()
CREATE FUNCTION public.import_bank_questions(p_bank_id uuid, p_questions jsonb)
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

  INSERT INTO public.question_options (question_id, content, is_correct, order_index)
  SELECT
    (i.item ->> 'id')::uuid,
    a.answer ->> 'content',
    (a.answer ->> 'isCorrect')::boolean,
    (a.n - 1)::integer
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

REVOKE ALL ON FUNCTION public.import_bank_questions(uuid, jsonb) FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.import_bank_questions(uuid, jsonb) TO authenticated;
