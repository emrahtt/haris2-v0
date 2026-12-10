-- DRAFT: apply only after all schema migrations in a single transaction.
-- This file addresses identified access-control issues; it is not a complete audit.

-- RLS restricts rows, not columns. Keep admin and plan fields server-managed.
REVOKE INSERT, UPDATE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, full_name, firm_name, baro_sicil)
  ON public.profiles TO authenticated;
GRANT UPDATE (full_name, firm_name, baro_sicil)
  ON public.profiles TO authenticated;

-- Account deletion and quota counters are privileged server operations.
REVOKE ALL ON FUNCTION public.execute_account_deletion(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_account_deletion(uuid, text)
  TO service_role;
-- Keep the existing manual admin flow callable with its authenticated session.
-- The wrapper preserves auth.uid() for the underlying audit trail.
ALTER FUNCTION public.execute_account_deletion(uuid, text)
  RENAME TO execute_account_deletion_internal;
CREATE FUNCTION public.execute_account_deletion(
  p_request_id uuid, p_triggered_by text DEFAULT 'cron'
)
RETURNS TABLE (cases_deleted int, documents_deleted int, petitions_deleted int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_triggered_by = 'admin_manual' AND public.is_admin(auth.uid()) THEN
    NULL;
  ELSIF p_triggered_by = 'cron' AND auth.role() = 'service_role' THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'Account deletion is not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT * FROM public.execute_account_deletion_internal(p_request_id, p_triggered_by);
END;
$$;
REVOKE ALL ON FUNCTION public.execute_account_deletion_internal(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.execute_account_deletion(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.execute_account_deletion(uuid, text)
  TO authenticated, service_role;
-- Requests must go through the functions that record the audit trail and enforce scheduling.
REVOKE INSERT, UPDATE ON public.account_deletion_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_usage(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_usage(uuid, text, integer)
  TO service_role;

-- Anonymous KVKK submissions must not be readable by arbitrary visitors.
-- The validated server endpoint inserts requests and returns only a receipt.
REVOKE INSERT ON public.kvkk_requests FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS kvkk_req_insert_any ON public.kvkk_requests;
DROP POLICY IF EXISTS kvkk_req_select_own ON public.kvkk_requests;
CREATE POLICY kvkk_req_select_own ON public.kvkk_requests
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS kvkk_req_admin_select_all ON public.kvkk_requests;
CREATE POLICY kvkk_req_admin_select_all ON public.kvkk_requests
  FOR SELECT TO authenticated USING (public.is_admin((SELECT auth.uid())));
