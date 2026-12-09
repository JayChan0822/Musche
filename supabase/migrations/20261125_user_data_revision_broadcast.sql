-- Broadcast account revisions after a successful write. Clients read the actual data through user_data RLS.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DROP POLICY IF EXISTS musche_receive_user_data_revisions ON realtime.messages;
CREATE POLICY musche_receive_user_data_revisions ON realtime.messages
FOR SELECT TO authenticated
USING (
  extension = 'broadcast'
  AND (SELECT realtime.topic()) = 'musche:user-data:' || (SELECT auth.uid())::text
);

-- Keep this topic namespace owner-only even if the project has other permissive broadcast policies.
DROP POLICY IF EXISTS musche_scope_user_data_revisions ON realtime.messages;
CREATE POLICY musche_scope_user_data_revisions ON realtime.messages
AS RESTRICTIVE FOR SELECT TO PUBLIC
USING (
  coalesce((SELECT realtime.topic()), '') NOT LIKE 'musche:user-data:%'
  OR (SELECT realtime.topic()) = 'musche:user-data:' || (SELECT auth.uid())::text
);

CREATE OR REPLACE FUNCTION public.musche_broadcast_user_data_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.version IS NOT DISTINCT FROM OLD.version THEN
    RETURN NULL;
  END IF;

  PERFORM realtime.send(jsonb_build_object('version', NEW.version), 'revision',
    'musche:user-data:' || NEW.user_id::text, true);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Realtime delivery is optional. A broadcast failure must not roll back the saved schedule.
  RAISE WARNING 'Musche revision broadcast failed (SQLSTATE %)', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.musche_broadcast_user_data_revision() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS musche_user_data_revision_broadcast ON public.user_data;
CREATE TRIGGER musche_user_data_revision_broadcast
AFTER INSERT OR UPDATE OF version ON public.user_data
FOR EACH ROW EXECUTE FUNCTION public.musche_broadcast_user_data_revision();
COMMIT;
