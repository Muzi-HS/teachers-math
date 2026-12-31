BEGIN;
-- Store the one-time cutover separately from individual coupon claim dates.
CREATE TABLE IF NOT EXISTS public.streak_program_reset (
  version integer PRIMARY KEY, cutoff date NOT NULL
);
ALTER TABLE public.streak_program_reset ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.streak_program_reset FROM PUBLIC,anon,authenticated;
DO $$
BEGIN
  INSERT INTO public.streak_program_reset VALUES(1,(now() AT TIME ZONE 'Asia/Seoul')::date)
    ON CONFLICT DO NOTHING;
  IF FOUND THEN
    LOCK TABLE public.student_streak_state,public.student_coupons IN ACCESS EXCLUSIVE MODE;
    DELETE FROM public.student_coupons;
    DELETE FROM public.student_streak_state;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public._compute_current_streak(p_student_id bigint,p_since date) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH days AS (
    SELECT r.date,bool_and(r.hw_rate=100) AS complete FROM public.records r
    WHERE r.student_id=p_student_id AND NOT r.is_draft AND r.released_to_parent AND r.hw_rate<>-1
      AND r.date>greatest(p_since,(SELECT cutoff FROM public.streak_program_reset WHERE version=1))
    GROUP BY r.date
  )
  SELECT least(20,count(*)::int) FROM days WHERE complete AND date>coalesce((SELECT max(date) FROM days WHERE NOT complete),'-infinity'::date)
$$;
CREATE OR REPLACE FUNCTION public.client_streak_status(p_token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_type text; v_student_id int;
  v_last_claimed date; v_last_seen int; v_last_prompted int;
  v_current int; v_target int; v_next int;
  v_milestones int[] := ARRAY[5,10,15,20];
  m int;
BEGIN
  SELECT subject_type, subject_id INTO v_type, v_student_id
    FROM public.client_sessions WHERE token = p_token AND expires_at > now();
  IF v_type IS DISTINCT FROM 'student' THEN RETURN NULL; END IF;

  SELECT last_claimed_date, last_seen_streak, last_prompted_milestone
    INTO v_last_claimed, v_last_seen, v_last_prompted
    FROM public.student_streak_state WHERE student_id = v_student_id;
  v_last_seen := COALESCE(v_last_seen, 0);
  v_last_prompted := COALESCE(v_last_prompted, 0);

  v_current := public._compute_current_streak(v_student_id, v_last_claimed);
  IF v_current = 0 THEN RETURN NULL; END IF;
  IF v_current < v_last_seen THEN v_last_prompted := 0; END IF;

  v_target := NULL;
  FOREACH m IN ARRAY v_milestones LOOP
    IF v_current >= m AND m > v_last_prompted THEN v_target := m; END IF;
  END LOOP;

  INSERT INTO public.student_streak_state(student_id, last_seen_streak, last_prompted_milestone, last_claimed_date, updated_at)
    VALUES (v_student_id, v_current, v_last_prompted, v_last_claimed, now())
    ON CONFLICT (student_id) DO UPDATE SET
      last_seen_streak = EXCLUDED.last_seen_streak,
      last_prompted_milestone = EXCLUDED.last_prompted_milestone,
      updated_at = now();

  IF v_target IS NULL THEN RETURN NULL; END IF;
  SELECT MIN(x) INTO v_next FROM unnest(v_milestones) x WHERE x > v_target;
  RETURN jsonb_build_object('milestone', v_target, 'nextMilestone', v_next, 'streakValue', v_current);
END;
$$;
CREATE OR REPLACE FUNCTION public.client_claim_streak_coupon(p_token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_type text; v_student_id int;
  v_last_claimed date; v_last_prompted int;
  v_current int; v_target int;
  v_code text; v_alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_milestones int[] := ARRAY[5,10,15,20];
  m int; i int; attempt int; v_inserted boolean := false;
BEGIN
  SELECT subject_type, subject_id INTO v_type, v_student_id
    FROM public.client_sessions WHERE token = p_token AND expires_at > now();
  IF v_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION '로그인이 필요합니다.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.student_streak_state(student_id) VALUES (v_student_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.student_streak_state WHERE student_id = v_student_id FOR UPDATE;

  SELECT last_claimed_date, last_prompted_milestone INTO v_last_claimed, v_last_prompted
    FROM public.student_streak_state WHERE student_id = v_student_id;
  v_last_prompted := COALESCE(v_last_prompted, 0);

  v_current := public._compute_current_streak(v_student_id, v_last_claimed);
  v_target := NULL;
  FOREACH m IN ARRAY v_milestones LOOP
    IF v_current >= m AND m > v_last_prompted THEN v_target := m; END IF;
  END LOOP;
  IF v_target IS NULL THEN
    RAISE EXCEPTION '아직 받을 수 있는 쿠폰이 없습니다.';
  END IF;

  FOR attempt IN 1..5 LOOP
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    END LOOP;
    v_code := substr(v_code,1,3) || '-' || substr(v_code,4,3);
    BEGIN
      INSERT INTO public.student_coupons(student_id, milestone, streak_value, code)
        VALUES (v_student_id, v_target, v_current, v_code);
      v_inserted := true;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      CONTINUE;
    END;
  END LOOP;
  IF NOT v_inserted THEN
    RAISE EXCEPTION '쿠폰 코드 생성에 실패했습니다. 다시 시도해주세요.';
  END IF;

  UPDATE public.student_streak_state
    SET last_prompted_milestone = 0, last_seen_streak = 0,
      last_claimed_date = (now() AT TIME ZONE 'Asia/Seoul')::date, updated_at = now()
    WHERE student_id = v_student_id;

  RETURN jsonb_build_object('code', v_code, 'milestone', v_target);
END;
$$;
CREATE OR REPLACE FUNCTION public.client_decline_streak_milestone(p_token uuid, p_milestone int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_type text; v_student_id int;
BEGIN
  SELECT subject_type, subject_id INTO v_type, v_student_id
    FROM public.client_sessions WHERE token = p_token AND expires_at > now();
  IF v_type IS DISTINCT FROM 'student' OR p_milestone NOT IN (5,10,15) THEN RETURN; END IF;
  UPDATE public.student_streak_state
    SET last_prompted_milestone = GREATEST(last_prompted_milestone, p_milestone), updated_at = now()
    WHERE student_id = v_student_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.client_streak_progress(p_token uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('current',public._compute_current_streak(s.subject_id,st.last_claimed_date),
    'lastClaimedDate',greatest(st.last_claimed_date,z.cutoff),'resetDate',z.cutoff)
    FROM public.client_sessions s CROSS JOIN public.streak_program_reset z
    LEFT JOIN public.student_streak_state st ON st.student_id=s.subject_id
    WHERE z.version=1 AND s.token=p_token AND s.subject_type='student' AND s.expires_at>now()
$$;
NOTIFY pgrst,'reload schema';
COMMIT;
