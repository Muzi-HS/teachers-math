BEGIN;

-- 두 대화 모두 교직원이 보낸 메시지의 sender_type은 'admin'이다.
DROP POLICY IF EXISTS record_comments_admin_update ON public.record_comments;
CREATE POLICY record_comments_admin_update ON public.record_comments AS RESTRICTIVE
  FOR UPDATE USING (public.get_my_role() = 'admin' AND sender_type = 'admin')
  WITH CHECK (public.get_my_role() = 'admin' AND sender_type = 'admin');
DROP POLICY IF EXISTS record_comments_admin_delete ON public.record_comments;
CREATE POLICY record_comments_admin_delete ON public.record_comments AS RESTRICTIVE
  FOR DELETE USING (public.get_my_role() = 'admin' AND sender_type = 'admin');

DROP POLICY IF EXISTS inquiry_messages_admin_update ON public.inquiry_messages;
CREATE POLICY inquiry_messages_admin_update ON public.inquiry_messages AS RESTRICTIVE
  FOR UPDATE USING (public.get_my_role() = 'admin' AND sender_type = 'admin')
  WITH CHECK (public.get_my_role() = 'admin' AND sender_type = 'admin');
DROP POLICY IF EXISTS inquiry_messages_admin_delete ON public.inquiry_messages;
CREATE POLICY inquiry_messages_admin_delete ON public.inquiry_messages AS RESTRICTIVE
  FOR DELETE USING (public.get_my_role() = 'admin' AND sender_type = 'admin');

COMMIT;
