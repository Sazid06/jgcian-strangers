-- JGCIAN Strangers — Supabase PostgreSQL Schema
-- Run this once in Supabase SQL Editor when enabling persistent storage.
-- Row Level Security (RLS) is enabled on every table with NO public anon policies.
-- The Node.js backend accesses these tables exclusively via SUPABASE_SERVICE_ROLE_KEY.

-- 1. Anonymous Campus Wall Confessions
CREATE TABLE IF NOT EXISTS public.confessions (
  id UUID PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('Confession', 'Funny', 'Study', 'Campus')),
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  author_client_id TEXT,
  reactions_count INTEGER NOT NULL DEFAULT 0 CHECK (reactions_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_confessions_created_at
  ON public.confessions (created_at DESC);

ALTER TABLE public.confessions ENABLE ROW LEVEL SECURITY;

-- 2. Per-clientId Confession Reactions (1 reaction per clientId per post)
CREATE TABLE IF NOT EXISTS public.confession_reactions (
  post_id UUID NOT NULL REFERENCES public.confessions (id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_confession_reactions_client
  ON public.confession_reactions (client_id);

ALTER TABLE public.confession_reactions ENABLE ROW LEVEL SECURITY;

-- 3. Moderation Reports (saved only when a user submits a report)
CREATE TABLE IF NOT EXISTS public.reports (
  id UUID PRIMARY KEY,
  reason TEXT NOT NULL,
  reported_client_id TEXT NOT NULL,
  reporter_client_id TEXT NOT NULL,
  messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reports_status_created_at
  ON public.reports (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reports_reported_created_at
  ON public.reports (reported_client_id, created_at DESC);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

-- 4. Active Mutes & Bans (nullable expires_at = permanent ban)
CREATE TABLE IF NOT EXISTS public.bans (
  client_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT 'Violated campus rules',
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bans_expires_at
  ON public.bans (expires_at);

ALTER TABLE public.bans ENABLE ROW LEVEL SECURITY;

-- 5. Real-Time Admin Notices / Global Broadcasts
CREATE TABLE IF NOT EXISTS public.notices (
  id UUID PRIMARY KEY,
  title TEXT CHECK (title IS NULL OR char_length(title) <= 60),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 280),
  type TEXT NOT NULL DEFAULT 'info' CHECK (type IN ('info', 'warning', 'urgent')),
  display_mode TEXT NOT NULL DEFAULT 'banner' CHECK (display_mode IN ('banner', 'popup')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notices_active_created_at
  ON public.notices (is_active, created_at DESC);

ALTER TABLE public.notices ENABLE ROW LEVEL SECURITY;

-- Refresh PostgREST schema cache immediately so the API sees new tables right away
NOTIFY pgrst, 'reload schema';

