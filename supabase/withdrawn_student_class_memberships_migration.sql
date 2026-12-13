-- student_enrollment_status_migration.sql 적용 후 실행.
BEGIN;

CREATE OR REPLACE FUNCTION public.remove_withdrawn_student_memberships()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.class_students WHERE student_id = NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.remove_withdrawn_student_memberships() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS remove_withdrawn_student_memberships ON public.students;
CREATE TRIGGER remove_withdrawn_student_memberships AFTER UPDATE ON public.students
FOR EACH ROW WHEN (NEW.enrollment_status = 'withdrawn' AND OLD.enrollment_status IS DISTINCT FROM NEW.enrollment_status)
EXECUTE FUNCTION public.remove_withdrawn_student_memberships();

CREATE OR REPLACE FUNCTION public.check_class_student_enrollment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  student_status text;
BEGIN
  -- 반 배정과 퇴원 처리가 동시에 실행되어도 같은 학생의 상태를 순서대로 확인합니다.
  SELECT enrollment_status INTO student_status FROM public.students WHERE id = NEW.student_id FOR SHARE;
  IF student_status = 'withdrawn' THEN
    RAISE EXCEPTION '퇴원생은 반에 배정할 수 없습니다.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.check_class_student_enrollment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS check_class_student_enrollment ON public.class_students;
CREATE TRIGGER check_class_student_enrollment BEFORE INSERT OR UPDATE OF student_id ON public.class_students
FOR EACH ROW EXECUTE FUNCTION public.check_class_student_enrollment();

DELETE FROM public.class_students cs USING public.students s
WHERE cs.student_id = s.id AND s.enrollment_status = 'withdrawn';

COMMIT;
