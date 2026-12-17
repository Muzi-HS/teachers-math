BEGIN;

-- 기존 교직원 조회·답글 작성 정책과 함께 적용한다.
DROP POLICY IF EXISTS record_comments_admin_update ON public.record_comments;
CREATE POLICY record_comments_admin_update ON public.record_comments AS RESTRICTIVE
  FOR UPDATE TO PUBLIC USING (public.get_my_role() = 'admin')
  WITH CHECK (public.get_my_role() = 'admin');
DROP POLICY IF EXISTS record_comments_admin_delete ON public.record_comments;
CREATE POLICY record_comments_admin_delete ON public.record_comments AS RESTRICTIVE
  FOR DELETE TO PUBLIC USING (public.get_my_role() = 'admin');

CREATE OR REPLACE FUNCTION public.sync_record_comment_mirror()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target_id bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.sender_type <> 'parent' THEN RETURN NULL; END IF;
    target_id := OLD.record_id;
  ELSE
    IF NEW.sender_type <> 'parent' THEN RETURN NULL; END IF;
    target_id := NEW.record_id;
  END IF;

  -- 같은 기록의 동시 변경을 직렬화한 뒤 최신 학부모 의견으로 요약을 맞춘다.
  PERFORM 1 FROM public.records WHERE id = target_id FOR NO KEY UPDATE;
  UPDATE public.records SET (parent_comment, parent_comment_at) = (
    SELECT content, created_at FROM public.record_comments
    WHERE record_id = target_id AND sender_type = 'parent'
    ORDER BY created_at DESC NULLS LAST, id DESC LIMIT 1
  ) WHERE id = target_id;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_sync_record_comment_mirror ON public.record_comments;
CREATE TRIGGER trg_sync_record_comment_mirror
  AFTER INSERT OR UPDATE OF content OR DELETE ON public.record_comments
  FOR EACH ROW EXECUTE FUNCTION public.sync_record_comment_mirror();
COMMIT;
