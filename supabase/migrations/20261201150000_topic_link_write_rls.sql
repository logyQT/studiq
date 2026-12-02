-- ==========================================================
-- #1541: guard writes of topic links, and replace them in one transaction.
--
-- The two link tables had one FOR ALL policy each. A flashcard link passed with
-- a visible card OR a visible topic, and a question link never examined the
-- topic. A direct request could link a card to a topic that the caller cannot
-- see, or remove a link of a card that the caller cannot see.
--
-- Now a new or changed link needs a visible item AND a visible topic, and a
-- removal needs a visible item. The reads do not change.
--
-- "Visible" is the RLS floor of the caller. It is wider than the permission
-- scopes of the application, which the services examine.
--
-- Deploy: this migration first, the app in the same release.
-- ==========================================================

DROP POLICY "Visible flashcard topic links" ON public.flashcard_topic_assignments;

-- A reader of a shared deck reads its topic names, and a reader of a topic
-- reads its links. Thus one visible end is sufficient for a read.
CREATE POLICY "Read flashcard topic links" ON public.flashcard_topic_assignments
  FOR SELECT TO authenticated
  USING (
    flashcard_id IN (SELECT f.id FROM public.flashcards f)
    OR topic_id IN (SELECT t.id FROM public.topics t)
  );

CREATE POLICY "Insert flashcard topic links" ON public.flashcard_topic_assignments
  FOR INSERT TO authenticated
  WITH CHECK (
    flashcard_id IN (SELECT f.id FROM public.flashcards f)
    AND topic_id IN (SELECT t.id FROM public.topics t)
  );

CREATE POLICY "Update flashcard topic links" ON public.flashcard_topic_assignments
  FOR UPDATE TO authenticated
  USING (
    flashcard_id IN (SELECT f.id FROM public.flashcards f)
  )
  WITH CHECK (
    flashcard_id IN (SELECT f.id FROM public.flashcards f)
    AND topic_id IN (SELECT t.id FROM public.topics t)
  );

CREATE POLICY "Delete flashcard topic links" ON public.flashcard_topic_assignments
  FOR DELETE TO authenticated
  USING (
    flashcard_id IN (SELECT f.id FROM public.flashcards f)
  );

DROP POLICY "Visible question topic links" ON public.question_topic_assignments;

-- "Answered question topic links" stays: it is a second SELECT policy.
CREATE POLICY "Read question topic links" ON public.question_topic_assignments
  FOR SELECT TO authenticated
  USING (
    question_id IN (SELECT q.id FROM public.questions q)
  );

CREATE POLICY "Insert question topic links" ON public.question_topic_assignments
  FOR INSERT TO authenticated
  WITH CHECK (
    question_id IN (SELECT q.id FROM public.questions q)
    AND topic_id IN (SELECT t.id FROM public.topics t)
  );

CREATE POLICY "Update question topic links" ON public.question_topic_assignments
  FOR UPDATE TO authenticated
  USING (
    question_id IN (SELECT q.id FROM public.questions q)
  )
  WITH CHECK (
    question_id IN (SELECT q.id FROM public.questions q)
    AND topic_id IN (SELECT t.id FROM public.topics t)
  );

CREATE POLICY "Delete question topic links" ON public.question_topic_assignments
  FOR DELETE TO authenticated
  USING (
    question_id IN (SELECT q.id FROM public.questions q)
  );

-- ==========================================================
-- Replacement of the topic links of one or more items.
--
-- The service sent an insert and then a delete. Two requests for one item could
-- each remove the topic that the other added, and the item had no topic.
--
-- SECURITY INVOKER: the RLS of the caller applies. The row locks make two calls
-- for one item run one after the other, and the last call wins. The fixed lock
-- order prevents a deadlock between two calls of one function.
--
-- The count of locked rows is explicit because RLS filters the delete of an
-- invisible item without an error.
--
-- The insert contains only the missing pairs. The policy examines each proposed
-- row, thus an editor keeps a topic that the editor cannot see.
-- ==========================================================

CREATE FUNCTION public.replace_flashcard_topics(p_flashcard_ids uuid[], p_topic_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_locked integer;
BEGIN
  IF p_flashcard_ids IS NULL OR p_topic_ids IS NULL THEN
    RAISE EXCEPTION 'the id arrays must not be null' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.flashcards f
  WHERE f.id = ANY (p_flashcard_ids)
  ORDER BY f.id
  FOR NO KEY UPDATE;
  GET DIAGNOSTICS v_locked = ROW_COUNT;

  IF v_locked <> (SELECT count(DISTINCT r.id) FROM unnest(p_flashcard_ids) AS r(id)) THEN
    RAISE EXCEPTION 'cannot replace the topics of these flashcards' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.flashcard_topic_assignments a
  WHERE a.flashcard_id = ANY (p_flashcard_ids)
    AND a.topic_id <> ALL (p_topic_ids);

  INSERT INTO public.flashcard_topic_assignments (flashcard_id, topic_id)
  SELECT DISTINCT i.id, t.id
  FROM unnest(p_flashcard_ids) AS i(id)
  CROSS JOIN unnest(p_topic_ids) AS t(id)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.flashcard_topic_assignments a
    WHERE a.flashcard_id = i.id AND a.topic_id = t.id
  )
  ON CONFLICT (flashcard_id, topic_id) DO NOTHING;
END;
$$;

CREATE FUNCTION public.replace_question_topics(p_question_ids uuid[], p_topic_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_locked integer;
BEGIN
  IF p_question_ids IS NULL OR p_topic_ids IS NULL THEN
    RAISE EXCEPTION 'the id arrays must not be null' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.questions q
  WHERE q.id = ANY (p_question_ids)
  ORDER BY q.id
  FOR NO KEY UPDATE;
  GET DIAGNOSTICS v_locked = ROW_COUNT;

  IF v_locked <> (SELECT count(DISTINCT r.id) FROM unnest(p_question_ids) AS r(id)) THEN
    RAISE EXCEPTION 'cannot replace the topics of these questions' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.question_topic_assignments a
  WHERE a.question_id = ANY (p_question_ids)
    AND a.topic_id <> ALL (p_topic_ids);

  INSERT INTO public.question_topic_assignments (question_id, topic_id)
  SELECT DISTINCT i.id, t.id
  FROM unnest(p_question_ids) AS i(id)
  CROSS JOIN unnest(p_topic_ids) AS t(id)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.question_topic_assignments a
    WHERE a.question_id = i.id AND a.topic_id = t.id
  )
  ON CONFLICT (question_id, topic_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_flashcard_topics(uuid[], uuid[])
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_flashcard_topics(uuid[], uuid[]) TO authenticated;

REVOKE ALL ON FUNCTION public.replace_question_topics(uuid[], uuid[])
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_question_topics(uuid[], uuid[]) TO authenticated;
