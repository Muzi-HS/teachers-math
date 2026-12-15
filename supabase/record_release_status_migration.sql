-- Apply after dashboard_pending_reset_migration.sql and records_class_id_migration.sql.
BEGIN;

-- Keep the original class available for historical records and send receipts.
ALTER TABLE public.records DROP CONSTRAINT records_class_id_fkey,
  ADD CONSTRAINT records_class_id_fkey FOREIGN KEY (class_id)
  REFERENCES public.classes(id) ON DELETE RESTRICT;
ALTER TABLE public.class_bulk_sends DROP CONSTRAINT class_bulk_sends_class_id_fkey,
  ADD CONSTRAINT class_bulk_sends_class_id_fkey FOREIGN KEY (class_id)
  REFERENCES public.classes(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.release_pending_class_records(p_date date, p_class_id bigint)
RETURNS bigint[] LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  released_ids bigint[];
BEGIN
  IF NOT COALESCE(public.is_teacher_or_admin(), false) THEN
    RAISE EXCEPTION 'Only teachers and admins can release class records';
  END IF;
  WITH released AS (
    UPDATE public.records SET released_to_parent = true
    WHERE date = p_date AND class_id IS NOT DISTINCT FROM p_class_id
      AND is_draft = false AND released_to_parent = false
    RETURNING id
  )
  SELECT COALESCE(array_agg(id), '{}'::bigint[]) INTO released_ids FROM released;
  IF cardinality(released_ids) > 0 THEN
    INSERT INTO public.class_bulk_sends (date, class_id) VALUES (p_date, p_class_id)
    ON CONFLICT (date, class_key) DO NOTHING;
  END IF;
  RETURN released_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.release_pending_class_records(date, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_pending_class_records(date, bigint) TO authenticated;

-- Existing clients can continue calling the previous RPC during deployment.
CREATE OR REPLACE FUNCTION public.release_class_records(p_date date, p_class_id bigint)
RETURNS bigint[] LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
  SELECT public.release_pending_class_records(p_date, p_class_id);
$$;

CREATE OR REPLACE VIEW public.dashboard_pending_record_ids WITH (security_invoker = true) AS
SELECT r.id, r.date, r.class_id
FROM public.records r
LEFT JOIN public.classes c ON c.id = r.class_id
WHERE r.is_draft = false AND r.released_to_parent = false
  AND (r.class_id IS NULL OR (c.id IS NOT NULL AND c.active IS DISTINCT FROM false))
  AND NOT EXISTS (SELECT 1 FROM public.dashboard_pending_dismissals d WHERE d.record_id = r.id);
REVOKE ALL ON public.dashboard_pending_record_ids FROM PUBLIC, anon;
GRANT SELECT ON public.dashboard_pending_record_ids TO authenticated;

CREATE OR REPLACE VIEW public.dashboard_pending_class_sends WITH (security_invoker = true) AS
SELECT date, class_id, count(*) AS record_count, NULL::timestamptz AS clicked_at
FROM public.dashboard_pending_record_ids GROUP BY date, class_id;

CREATE OR REPLACE FUNCTION public.reset_dashboard_pending_sends()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF NOT COALESCE(public.is_teacher_or_admin(), false) THEN
    RAISE EXCEPTION 'Only teachers and admins can reset pending sends';
  END IF;
  INSERT INTO public.dashboard_pending_dismissals(record_id)
  SELECT id FROM public.dashboard_pending_record_ids ON CONFLICT DO NOTHING;
END;
$$;
COMMIT;
