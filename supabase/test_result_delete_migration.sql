-- auto_grading_migration.sql 적용 후 실행.
BEGIN;
CREATE OR REPLACE FUNCTION public.delete_test_result(p_test_id bigint, p_student_id bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_exam_staff() THEN
    RAISE EXCEPTION '시험 관리 권한이 없습니다.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.tests WHERE id = p_test_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '시험을 찾을 수 없습니다.'; END IF;
  PERFORM id FROM public.test_attempts
    WHERE test_id = p_test_id AND student_id = p_student_id FOR UPDATE;
  DELETE FROM public.test_attempts WHERE test_id = p_test_id AND student_id = p_student_id;
  DELETE FROM public.test_scores WHERE test_id = p_test_id AND student_id = p_student_id;
  DELETE FROM public.record_test_items i USING public.records r
    WHERE i.record_id = r.id AND r.student_id = p_student_id AND i.test_id = p_test_id;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_test_result(bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_test_result(bigint,bigint) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
