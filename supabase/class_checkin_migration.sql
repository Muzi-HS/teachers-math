BEGIN;

-- Keep the original lesson key even if deleting a class later clears its FK.
ALTER TABLE public.student_checkins ADD COLUMN IF NOT EXISTS lesson_key bigint;
UPDATE public.student_checkins SET lesson_key = coalesce(class_id, 0) WHERE lesson_key IS NULL;
ALTER TABLE public.student_checkins ALTER COLUMN lesson_key SET NOT NULL;
ALTER TABLE public.student_checkins DROP CONSTRAINT IF EXISTS student_checkins_student_date_key;
CREATE UNIQUE INDEX IF NOT EXISTS student_checkins_lesson_once
  ON public.student_checkins(student_id, date, lesson_key);

ALTER TABLE public.records DROP CONSTRAINT IF EXISTS records_attendance_status_check;
ALTER TABLE public.records ADD CONSTRAINT records_attendance_status_check
  CHECK (attendance_status IN ('pending','on_time','late','absence','early_leave'));

-- Accept both picker times and the Korean 12-hour format used by direct input.
CREATE OR REPLACE FUNCTION public.lesson_clock(value text) RETURNS time
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN m[1] IS NULL AND m[2]::int < 24 THEN make_time(m[2]::int,m[3]::int,0)
    WHEN m[1] IS NOT NULL AND m[2]::int BETWEEN 1 AND 12 THEN
      make_time(m[2]::int % 12 + CASE WHEN m[1]='오후' THEN 12 ELSE 0 END,m[3]::int,0) END
  FROM regexp_match(trim(value),'^(오전|오후)?[[:space:]]*([0-9]{1,2}):([0-5][0-9])$') m
$$;

CREATE OR REPLACE FUNCTION public.lesson_schedule(p_day date)
RETURNS TABLE(class_id bigint, starts time, ends time)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT c.id::bigint, t.starts, t.ends FROM public.classes c
  CROSS JOIN LATERAL (SELECT trim(split_part(c.time,'~',1)) AS first_part,
    trim(split_part(c.time,'~',2)) AS last_part) parts
  CROSS JOIN LATERAL (SELECT public.lesson_clock(first_part) AS starts,
    public.lesson_clock(CASE WHEN first_part ~ '^오후' AND last_part ~ '^(0?[1-9]|1[0-2]):'
      THEN '오후 ' || last_part ELSE last_part END) AS ends) t
  WHERE coalesce(c.active,true) AND strpos(c.days, (ARRAY['일','월','화','수','목','금','토'])[extract(dow FROM p_day)::int+1]) > 0
    AND t.ends > t.starts
$$;

CREATE OR REPLACE FUNCTION public.register_lesson_checkin(p_student bigint,p_requested bigint DEFAULT NULL)
RETURNS TABLE(already boolean, late boolean, lesson_name text, next_id bigint, next_name text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  moment timestamp := date_trunc('minute',now() AT TIME ZONE 'Asia/Seoul');
  lesson record;
  upcoming record;
  saved_id bigint;
  was_late boolean;
BEGIN
  SELECT s.* INTO lesson FROM public.lesson_schedule(moment::date) s
    JOIN public.class_students cs ON cs.class_id=s.class_id AND cs.student_id=p_student
    WHERE s.ends >= moment::time
    ORDER BY (s.starts <= moment::time) DESC,
      CASE WHEN s.starts <= moment::time THEN s.starts END DESC, s.starts, s.class_id LIMIT 1;
  -- During the earlier lesson a repeat tap remains a duplicate. Offer the
  -- following lesson only after an explicit confirmation on that second tap.
  SELECT s.*,c.name INTO upcoming FROM public.lesson_schedule(moment::date) s
    JOIN public.class_students cs ON cs.class_id=s.class_id AND cs.student_id=p_student
    JOIN public.classes c ON c.id=s.class_id
    WHERE lesson.starts <= moment::time AND s.starts > moment::time
      AND EXISTS (SELECT 1 FROM public.student_checkins prev WHERE prev.student_id=p_student
        AND prev.date=moment::date AND prev.class_id=lesson.class_id)
    ORDER BY s.starts,s.class_id LIMIT 1;
  IF p_requested IS NOT NULL AND p_requested IS DISTINCT FROM lesson.class_id THEN
    IF p_requested IS DISTINCT FROM upcoming.class_id THEN RAISE EXCEPTION '수업 시간을 다시 확인해 주세요.'; END IF;
    lesson := upcoming;
  END IF;
  INSERT INTO public.student_checkins(student_id,date,class_id,lesson_key,late)
    VALUES(p_student,moment::date,lesson.class_id,coalesce(lesson.class_id,0),coalesce(moment::time > lesson.starts,false))
    ON CONFLICT(student_id,date,lesson_key) DO NOTHING RETURNING id INTO saved_id;
  SELECT c.late INTO STRICT was_late FROM public.student_checkins c
    WHERE c.student_id=p_student AND c.date=moment::date AND c.lesson_key=coalesce(lesson.class_id,0);
  IF upcoming.class_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.student_checkins c WHERE c.student_id=p_student AND c.date=moment::date AND c.class_id=upcoming.class_id
  ) THEN upcoming.class_id := NULL; upcoming.name := NULL; END IF;
  RETURN QUERY SELECT saved_id IS NULL, was_late,(SELECT c.name::text FROM public.classes c WHERE c.id=lesson.class_id),
    CASE WHEN saved_id IS NULL AND p_requested IS NULL THEN upcoming.class_id END,
    CASE WHEN saved_id IS NULL AND p_requested IS NULL THEN upcoming.name::text END;
END $$;
REVOKE ALL ON FUNCTION public.register_lesson_checkin(bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_lesson_checkin(bigint,bigint) TO service_role;

-- A roll call can be saved before a lesson report exists. Keep it separate
-- so it never contributes fictitious homework, attitude or test scores.
CREATE TABLE IF NOT EXISTS public.lesson_attendance (
  student_id bigint NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  class_id bigint NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  date date NOT NULL,
  status text NOT NULL CHECK (status IN ('on_time','late','absence','early_leave')),
  PRIMARY KEY (student_id,class_id,date)
);
ALTER TABLE public.lesson_attendance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lesson_attendance FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.lesson_attendance TO authenticated;
DROP POLICY IF EXISTS lesson_attendance_staff ON public.lesson_attendance;
CREATE POLICY lesson_attendance_staff ON public.lesson_attendance FOR ALL TO authenticated
  USING (public.staff_can_access_record(class_id,student_id))
  WITH CHECK (public.staff_can_create_record(class_id,student_id));
CREATE OR REPLACE FUNCTION public.lesson_roll(p_class bigint,p_day date)
RETURNS TABLE(student_id bigint,status text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT cs.student_id::bigint, coalesce(nullif(r.attendance_status,'pending'), a.status, CASE WHEN c.id IS NOT NULL THEN CASE WHEN c.late THEN 'late' ELSE 'on_time' END
    WHEN p_day + s.ends < date_trunc('minute',now() AT TIME ZONE 'Asia/Seoul') THEN 'absence'
    ELSE 'pending' END)
  FROM public.class_students cs LEFT JOIN public.lesson_schedule(p_day) s ON s.class_id=cs.class_id
  LEFT JOIN LATERAL (
    SELECT rec.attendance_status FROM public.records rec WHERE rec.student_id=cs.student_id
      AND rec.class_id=cs.class_id AND rec.date=p_day AND NOT rec.is_draft ORDER BY rec.id LIMIT 1
  ) r ON true
  LEFT JOIN public.lesson_attendance a ON a.student_id=cs.student_id AND a.class_id=cs.class_id AND a.date=p_day
  LEFT JOIN public.student_checkins c ON c.student_id=cs.student_id AND c.date=p_day AND c.class_id=cs.class_id
  WHERE cs.class_id=p_class
$$;
REVOKE ALL ON FUNCTION public.lesson_roll(bigint,date), public.lesson_schedule(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lesson_roll(bigint,date), public.lesson_schedule(date) TO authenticated,service_role;
-- Batch in one transaction. An automatic suggestion must never replace a saved correction.
CREATE OR REPLACE FUNCTION public.save_lesson_attendance(p_class bigint,p_day date,p_entries jsonb)
RETURNS TABLE(student_id bigint,record_id bigint,status text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE entry record; rec_id bigint; saved_status text;
BEGIN
  FOR entry IN SELECT * FROM jsonb_to_recordset(p_entries)
    AS e(student_id bigint,status text,manual boolean) ORDER BY e.student_id
  LOOP
    IF entry.status IS NULL OR entry.status NOT IN ('on_time','late','absence','early_leave') THEN
      RAISE EXCEPTION '출결을 선택해 주세요.';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('/',entry.student_id,p_class,p_day),0));
    SELECT r.id,r.attendance_status INTO rec_id,saved_status FROM public.records r
      WHERE r.student_id=entry.student_id AND r.date=p_day AND r.class_id IS NOT DISTINCT FROM p_class
        AND NOT r.is_draft ORDER BY r.id LIMIT 1 FOR UPDATE;
    IF rec_id IS NULL OR saved_status='pending' OR entry.manual THEN
      saved_status := entry.status;
      IF NOT entry.manual THEN
        SELECT l.status INTO saved_status FROM public.lesson_roll(p_class,p_day) l WHERE l.student_id=entry.student_id;
        IF saved_status IS NULL OR saved_status='pending' THEN CONTINUE; END IF;
      END IF;
      IF rec_id IS NULL THEN
        INSERT INTO public.lesson_attendance AS a(student_id,class_id,date,status)
          VALUES(entry.student_id,p_class,p_day,saved_status)
          ON CONFLICT ON CONSTRAINT lesson_attendance_pkey DO UPDATE SET status=EXCLUDED.status
          RETURNING a.status INTO saved_status;
      ELSE
        UPDATE public.records r SET attendance_status=saved_status,late=(saved_status='late'),
          edited_at=CASE WHEN r.released_to_parent AND r.attendance_status IS DISTINCT FROM saved_status THEN now() ELSE r.edited_at END
          WHERE r.id=rec_id RETURNING r.id INTO STRICT rec_id;
      END IF;
    END IF;
    RETURN QUERY SELECT entry.student_id,rec_id,saved_status;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.save_lesson_attendance(bigint,date,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_lesson_attendance(bigint,date,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
