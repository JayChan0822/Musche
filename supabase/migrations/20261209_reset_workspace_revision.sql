BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- Keep the row and advance its revision when clearing a workspace. Legacy
-- clients must fail explicitly if they still try to delete the row directly.
REVOKE DELETE ON public.user_data FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.musche_reset_workspace(expected_version integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  account_id uuid := auth.uid();
  next_version integer;
  empty_workspace jsonb := '{
    "schemaVersion": 11,
    "pool": [],
    "tasks": [],
    "settings": {
      "workflow": {
        "version": 11,
        "baseTasks": [],
        "stageWorks": [],
        "workParts": [],
        "allocations": [],
        "workLogs": []
      }
    }
  }';
BEGIN
  IF account_id IS NULL THEN
    RAISE EXCEPTION 'An authenticated account is required.' USING ERRCODE = '42501';
  END IF;
  IF expected_version IS NULL OR expected_version < 0 THEN
    RAISE EXCEPTION 'A valid workspace revision is required.' USING ERRCODE = '22023';
  END IF;

  IF expected_version = 0 THEN
    INSERT INTO public.user_data(user_id, content, version)
    VALUES (account_id, empty_workspace, 1)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING version INTO next_version;
  ELSE
    UPDATE public.user_data
    SET content = empty_workspace, version = version + 1
    WHERE user_id = account_id AND version = expected_version
    RETURNING version INTO next_version;
  END IF;

  IF next_version IS NULL THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'Cloud revision changed. Reload cloud data before resetting.';
  END IF;
  RETURN next_version;
END;
$$;

REVOKE ALL ON FUNCTION public.musche_reset_workspace(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.musche_reset_workspace(integer) TO authenticated;
COMMIT;
