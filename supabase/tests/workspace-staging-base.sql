-- Initialize user_data only on an empty disposable Supabase project or SQL fixture.
BEGIN;
CREATE TABLE public.user_data (
  user_id uuid PRIMARY KEY,
  content jsonb NOT NULL,
  version integer NOT NULL
);
ALTER TABLE public.user_data ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_data TO authenticated;
CREATE POLICY owner_only ON public.user_data FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
COMMIT;
