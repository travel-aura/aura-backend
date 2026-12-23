-- 2026-12-23: report, block and moderation.
-- Run once in the Supabase SQL editor BEFORE deploying the backend that uses it.
-- Safe with the current live app: it only adds columns and tables.

-- 1. Posts can be hidden by moderation (by you, or automatically after 3 reports)
ALTER TABLE auras ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
ALTER TABLE auras ADD COLUMN IF NOT EXISTS hidden_reason text;
CREATE INDEX IF NOT EXISTS idx_auras_hidden ON auras (hidden_at) WHERE hidden_at IS NOT NULL;

-- 2. Reports: one per person per post, or per person per user
CREATE TABLE IF NOT EXISTS reports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  aura_id          uuid REFERENCES auras(id) ON DELETE CASCADE,
  reported_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  reason           text NOT NULL CHECK (reason IN ('spam','nudity','harassment','violence','privacy','copyright','other')),
  details          text CHECK (details IS NULL OR char_length(details) <= 500),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','actioned')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  CHECK (aura_id IS NOT NULL OR reported_user_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS reports_one_per_post ON reports (reporter_id, aura_id) WHERE aura_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS reports_one_per_user ON reports (reporter_id, reported_user_id) WHERE aura_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_aura ON reports (aura_id);

-- 3. Blocks (each block hides both people from each other)
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks (blocked_id);

-- 4. Who can open the moderation page
CREATE TABLE IF NOT EXISTS app_admins (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_admins (user_id)
SELECT id FROM auth.users WHERE email = 'jasminegau112233@gmail.com'
ON CONFLICT DO NOTHING;

-- 5. Only the backend (service role) can touch these, like every other table
ALTER TABLE reports    ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks     ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON reports, blocks, app_admins FROM anon, authenticated;
GRANT ALL ON reports, blocks, app_admins TO service_role;

-- 6. A spot's cover is its oldest post that isn't hidden
CREATE OR REPLACE FUNCTION refresh_place_cover(p_place_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  UPDATE places SET cover_post_id = (
    SELECT id FROM auras
    WHERE place_id = p_place_id AND hidden_at IS NULL
    ORDER BY created_at ASC
    LIMIT 1
  )
  WHERE id = p_place_id;
$$;
REVOKE EXECUTE ON FUNCTION refresh_place_cover(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refresh_place_cover(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

-- Check: should return admins = 1 (you), and three new tables
SELECT (SELECT count(*) FROM app_admins) AS admins,
       (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('reports','blocks','app_admins')) AS new_tables;
