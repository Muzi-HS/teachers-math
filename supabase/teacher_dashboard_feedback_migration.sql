BEGIN;
CREATE OR REPLACE FUNCTION public.teacher_dashboard(p_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  WITH mine AS (
    SELECT DISTINCT c.id,c.name,c.days,c.time,coalesce(c.active,true) AS active
    FROM public.teachers t JOIN public.class_staff_assignments a ON a.teacher_user_id=t.user_id
    JOIN public.classes c ON c.id=a.class_id
    WHERE t.user_id=auth.uid() AND t.approved AND t.role='teacher'
  ), today AS (
    SELECT * FROM mine WHERE active AND strpos(days,(ARRAY['일','월','화','수','목','금','토'])[extract(dow FROM p_day)::int+1])>0
      AND NOT EXISTS (SELECT 1 FROM public.class_cancellations x WHERE x.class_id=mine.id AND x.cancel_date=p_day)
  ), roll AS (
    SELECT c.id AS class_id,c.name AS class_name,s.id AS student_id,s.name,
      CASE WHEN l.status='pending' THEN n.type ELSE l.status END AS status
    FROM today c CROSS JOIN LATERAL public.lesson_roll(c.id,p_day) l
    JOIN public.students s ON s.id=l.student_id
    LEFT JOIN LATERAL (SELECT a.type FROM public.attendance_notices a
      WHERE a.student_id=s.id AND a.date=p_day AND a.type IN ('absence','late')
      ORDER BY a.id DESC LIMIT 1) n ON true
  ), feedback AS (
    SELECT r.id,r.date,r.parent_comment AS content,r.parent_comment_at,s.name,c.name AS class_name
    FROM public.staff_records r JOIN mine c ON c.id=r.class_id JOIN public.students s ON s.id=r.student_id
    WHERE NOT r.is_draft AND r.parent_comment IS NOT NULL AND (r.parent_comment_read_at IS NULL OR r.parent_comment_at>r.parent_comment_read_at)
  )
  SELECT jsonb_build_object(
    'classes',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY public.lesson_clock(split_part(c.time,'~',1)),c.name) FROM today c),'[]'),
    'attendance',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.class_name,r.name) FROM roll r WHERE status IN ('absence','late')),'[]'),
    'comments',coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.parent_comment_at DESC) FROM feedback f),'[]'))
$$;
REVOKE ALL ON FUNCTION public.teacher_dashboard(date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.teacher_dashboard(date) TO authenticated;

CREATE TABLE IF NOT EXISTS public.teacher_feedback_tokens (
  token text PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.teacher_feedback_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.teacher_feedback_tokens FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.register_staff_feedback_device(p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE staff_role text;
BEGIN
  SELECT role INTO staff_role FROM public.teachers WHERE user_id=auth.uid() AND approved;
  IF staff_role IS NULL OR staff_role NOT IN ('admin','teacher','assistant') OR nullif(trim(p_token),'') IS NULL THEN
    RAISE EXCEPTION '교직원 로그인이 필요합니다.' USING ERRCODE='42501';
  END IF;
  DELETE FROM public.admin_fcm_tokens WHERE token=p_token AND (user_id<>auth.uid() OR staff_role<>'admin');
  DELETE FROM public.teacher_feedback_tokens WHERE token=p_token;
  IF staff_role='teacher' THEN
    INSERT INTO public.teacher_feedback_tokens(token,user_id) VALUES(p_token,auth.uid())
      ON CONFLICT(token) DO UPDATE SET user_id=excluded.user_id;
  ELSIF staff_role='admin' THEN
    INSERT INTO public.admin_fcm_tokens(user_id,token) VALUES(auth.uid(),p_token)
      ON CONFLICT(user_id) DO UPDATE SET token=excluded.token;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.register_staff_feedback_device(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.register_staff_feedback_device(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.unregister_staff_feedback_device(p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM public.admin_fcm_tokens WHERE user_id=auth.uid() AND token=p_token;
  DELETE FROM public.teacher_feedback_tokens WHERE user_id=auth.uid() AND token=p_token;
END $$;
REVOKE ALL ON FUNCTION public.unregister_staff_feedback_device(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.unregister_staff_feedback_device(text) TO authenticated;

CREATE TABLE IF NOT EXISTS public.record_feedback_dispatch (
  comment_id bigint PRIMARY KEY REFERENCES public.record_comments(id) ON DELETE CASCADE
);
ALTER TABLE public.record_feedback_dispatch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.record_feedback_dispatch FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.feedback_push_targets(p_session uuid,p_comment bigint)
RETURNS TABLE(token text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE lesson record;
BEGIN
  SELECT r.class_id,r.student_id INTO lesson FROM public.record_comments c JOIN public.records r ON r.id=c.record_id
    WHERE c.id=p_comment AND c.sender_type='parent' AND c.created_at>now()-interval '10 minutes';
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.client_sessions s WHERE s.token=p_session AND s.subject_type='parent' AND s.expires_at>now())
    OR NOT coalesce(public.session_owns_student(p_session,lesson.student_id),false) THEN
    RAISE EXCEPTION '접근 권한이 없습니다.' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.record_feedback_dispatch(comment_id) VALUES(p_comment) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT d.token FROM public.admin_fcm_tokens d JOIN public.teachers t ON t.user_id=d.user_id
    WHERE t.approved AND t.role='admin'
    UNION SELECT d.token FROM public.teacher_feedback_tokens d JOIN public.teachers t ON t.user_id=d.user_id
    JOIN public.class_staff_assignments a ON a.teacher_user_id=t.user_id
    WHERE t.approved AND t.role='teacher' AND a.class_id=lesson.class_id;
END $$;
REVOKE ALL ON FUNCTION public.feedback_push_targets(uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.feedback_push_targets(uuid,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
