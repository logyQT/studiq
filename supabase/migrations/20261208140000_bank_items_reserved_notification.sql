-- A bank owner is told when an assessment of a colleague reserves their items (#1329).
ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (
  type IN (
    'assignment_published', 'assignment_graded', 'report_message', 'invitation_accepted',
    'bank_items_reserved'
  )
);
