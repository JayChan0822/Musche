SET ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.musche_reset_workspace(0);
    RAISE EXCEPTION 'Anonymous role could reset a workspace';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', false);
SELECT set_config('request.realtime.topic', 'musche:user-data:00000000-0000-0000-0000-000000000001', false);
DO $$
DECLARE
  owner uuid := auth.uid();
  stale_revision integer := 1;
  stored_content jsonb;
BEGIN
  IF public.musche_workflow_schema_version() <> 11 THEN
    RAISE EXCEPTION 'Workflow guard does not advertise v11';
  END IF;
  INSERT INTO public.user_data VALUES (owner, '{"schemaVersion":11,"pool":[{"id":"OLD"}]}', stale_revision);
  IF public.musche_reset_workspace(stale_revision) <> 2 THEN
    RAISE EXCEPTION 'Reset did not advance the revision';
  END IF;
  SELECT content INTO STRICT stored_content FROM public.user_data WHERE user_id = owner;
  IF stored_content->'pool' IS DISTINCT FROM '[]'::jsonb OR stored_content->'tasks' IS DISTINCT FROM '[]'::jsonb
      OR stored_content#>>'{settings,workflow,version}' IS DISTINCT FROM '11' THEN
    RAISE EXCEPTION 'Reset did not store an empty v11 workspace';
  END IF;
  UPDATE public.user_data SET content = '{"schemaVersion":11,"pool":[{"id":"NEW"}]}', version = 3
  WHERE user_id = owner AND version = 2;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fresh write after reset failed'; END IF;

  UPDATE public.user_data SET content = '{"schemaVersion":11,"pool":[{"id":"STALE"}]}', version = 2
  WHERE user_id = owner AND version = stale_revision;
  IF FOUND THEN RAISE EXCEPTION 'A delayed write after reset changed the workspace'; END IF;

  BEGIN
    PERFORM public.musche_reset_workspace(stale_revision);
    RAISE EXCEPTION 'An old reset replaced current data';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
  BEGIN
    UPDATE public.user_data SET content = '{}', version = 4 WHERE user_id = owner;
    RAISE EXCEPTION 'Legacy write downgraded a v11 workspace';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM public.user_data WHERE user_id = owner;
    RAISE EXCEPTION 'Legacy delete removed the revision baseline';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF (SELECT array_agg((payload->>'version')::integer ORDER BY (payload->>'version')::integer)
      FROM realtime.messages WHERE topic = realtime.topic() AND private AND event = 'revision') IS DISTINCT FROM ARRAY[1,2,3] THEN
    RAISE EXCEPTION 'Owner did not receive exactly the committed revisions including reset';
  END IF;
  IF EXISTS (SELECT 1 FROM realtime.messages WHERE payload ? 'content' OR payload ? 'pool') THEN
    RAISE EXCEPTION 'Broadcast exposes workspace content';
  END IF;

  PERFORM set_config('fixture.fail_broadcast', 'yes', true);
  UPDATE public.user_data SET version = 4 WHERE user_id = owner AND version = 3;
  IF NOT FOUND THEN RAISE EXCEPTION 'Broadcast failure rolled back the revision'; END IF;
END;
$$;

SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', false);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_data) OR EXISTS (SELECT 1 FROM realtime.messages) THEN
    RAISE EXCEPTION 'Another signed-in account can read the workspace or revisions';
  END IF;
  IF public.musche_reset_workspace(0) <> 1 THEN
    RAISE EXCEPTION 'Reset on a new account did not initialize its own revision';
  END IF;
END;
$$;
RESET ROLE;
SET ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', false);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM realtime.messages) THEN
    RAISE EXCEPTION 'Anonymous role can read a private revision';
  END IF;
END;
$$;
RESET ROLE;
