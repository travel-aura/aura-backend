-- 2026-12-14: prepare to move PostGIS out of the public schema.
--
-- Why: Supabase Security Advisor flags public.spatial_ref_sys (rls_disabled_in_public).
-- That table belongs to PostGIS and is owned by supabase_admin, so we can't enable RLS
-- on it ("must be owner of table spatial_ref_sys") or revoke anon's grants.
-- Supabase's fix is to have Support move PostGIS to the `extensions` schema:
-- https://supabase.com/kb/troubleshooting/security-advisor-flags-spatial_ref_sys-and-other-postgis-objects-in-the-public-schema
--
-- Step 1 (this file, already applied on 2026-12-14): add `extensions` to the search_path
-- of every function that uses PostGIS, so they keep working after the move.
-- No behaviour change while PostGIS is still in public. Safe to re-run.
-- Login roles already include extensions (postgres, authenticated); the Data API adds it too.

DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
      AND p.prosrc ~* '(st_[a-z]|geography|geometry)'
      AND NOT ('search_path=public, extensions, pg_temp' = ANY (COALESCE(p.proconfig, '{}')))
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', f.sig);
  END LOOP;
END $$;

-- Step 2: ask Supabase Support (dashboard > Support) to move PostGIS to the extensions schema.
-- Step 3, after the move: restart the backend (redeploy) so pooled connections reconnect,
-- then re-run the Security Advisor. Check:
--   SELECT extnamespace::regnamespace FROM pg_extension WHERE extname = 'postgis';  -- extensions
