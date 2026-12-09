-- Disposable PostgreSQL database only. The fixture supplies the Supabase auth
-- and Realtime SQL interface. The migration under test creates the policies.
CREATE SCHEMA auth;
CREATE SCHEMA realtime;
CREATE ROLE anon;
CREATE ROLE authenticated;

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT current_setting('request.realtime.topic', true);
$$;
GRANT USAGE ON SCHEMA auth, realtime TO anon, authenticated;

CREATE TABLE realtime.messages (
  topic text NOT NULL,
  event text NOT NULL,
  payload jsonb NOT NULL,
  private boolean NOT NULL,
  extension text NOT NULL DEFAULT 'broadcast'
);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON realtime.messages TO anon, authenticated;
CREATE POLICY existing_permissive_policy ON realtime.messages FOR SELECT TO PUBLIC USING (true);

CREATE FUNCTION realtime.send(body jsonb, event text, topic text, private boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('fixture.fail_broadcast', true) = 'yes' THEN
    RAISE EXCEPTION 'simulated broadcast failure';
  END IF;
  INSERT INTO realtime.messages (topic, event, payload, private) VALUES (topic, event, body, private);
END;
$$;
