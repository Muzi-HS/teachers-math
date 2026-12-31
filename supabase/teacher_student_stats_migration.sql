BEGIN;

CREATE OR REPLACE FUNCTION public.teacher_student_stats(p_student_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.teachers t
    JOIN public.class_staff_assignments a ON a.teacher_user_id = t.user_id
    JOIN public.class_students cs ON cs.class_id = a.class_id
    WHERE t.user_id = auth.uid() AND t.approved AND t.role = 'teacher'
      AND cs.student_id = p_student_id
  ) THEN
    RAISE EXCEPTION '담당 학생의 통계만 조회할 수 있습니다.' USING ERRCODE = '42501';
  END IF;

  RETURN (SELECT coalesce(jsonb_agg(history ORDER BY history.date, history.id), '[]'::jsonb)
    FROM (
      SELECT r.id, r.student_id, r.date, r.content, r.homework, r.hw_rate, r.hw_cor,
        r.attitude, r.attendance_status, r.late, r.has_test, r.feedback,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('test_id', i.test_id,
          't_total', i.t_total, 't_cor', i.t_cor, 't_score', i.t_score,
          'tests', jsonb_build_object('name', t.name)) ORDER BY i.id), '[]'::jsonb)
         FROM public.record_test_items i LEFT JOIN public.tests t ON t.id = i.test_id
         WHERE i.record_id = r.id) AS record_test_items
      FROM public.records r WHERE r.student_id = p_student_id AND r.is_draft = false
    ) history);
END $$;

REVOKE ALL ON FUNCTION public.teacher_student_stats(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teacher_student_stats(bigint) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
