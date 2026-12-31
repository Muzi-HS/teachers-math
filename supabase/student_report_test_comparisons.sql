-- Return only the aggregate results for tests on the selected student's report.
CREATE OR REPLACE FUNCTION public.student_report_test_comparisons(
  p_student bigint, p_from date DEFAULT NULL, p_to date DEFAULT NULL
) RETURNS TABLE(test_id bigint, average_score numeric, highest_score numeric, student_rank bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.teachers t WHERE t.user_id=auth.uid() AND t.approved
    AND (t.role='admin' OR (t.role='teacher' AND EXISTS (
      SELECT 1 FROM public.class_staff_assignments a
      JOIN public.class_students cs ON cs.class_id=a.class_id
      WHERE a.teacher_user_id=t.user_id AND cs.student_id=p_student)))
  ) THEN RAISE EXCEPTION '조회 권한이 없습니다.' USING ERRCODE='42501'; END IF;

  RETURN QUERY
  WITH relevant AS (
    SELECT DISTINCT i.test_id FROM public.records r JOIN public.record_test_items i ON i.record_id=r.id
    WHERE r.student_id=p_student AND NOT r.is_draft AND r.has_test
      AND (p_from IS NULL OR r.date>=p_from) AND (p_to IS NULL OR r.date<=p_to)
  ), recorded AS (
    SELECT s.test_id,s.student_id,max(s.score)::numeric AS score
    FROM relevant x JOIN public.test_scores s ON s.test_id=x.test_id
    WHERE s.score IS NOT NULL GROUP BY s.test_id,s.student_id
  ), participants AS (
    SELECT * FROM recorded
    UNION ALL
    SELECT i.test_id,r.student_id,max(coalesce(i.t_score,round(100.0*i.t_cor/nullif(i.t_total,0))))::numeric
    FROM relevant x JOIN public.record_test_items i ON i.test_id=x.test_id
    JOIN public.records r ON r.id=i.record_id AND NOT r.is_draft AND r.has_test
    WHERE NOT EXISTS (SELECT 1 FROM recorded s WHERE s.test_id=x.test_id)
    GROUP BY i.test_id,r.student_id
  ), ranked AS (
    SELECT p.*,rank() OVER (PARTITION BY p.test_id ORDER BY p.score DESC) AS place
    FROM participants p WHERE p.score IS NOT NULL
  )
  SELECT r.test_id::bigint,round(avg(r.score)),max(r.score),max(r.place) FILTER (WHERE r.student_id=p_student)
  FROM ranked r GROUP BY r.test_id;
END $$;
REVOKE ALL ON FUNCTION public.student_report_test_comparisons(bigint,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.student_report_test_comparisons(bigint,date,date) TO authenticated;
NOTIFY pgrst,'reload schema';
