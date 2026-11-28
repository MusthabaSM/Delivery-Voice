-- 001_extensions.sql
-- Neon-compatible extension initialization (no superuser-only statements)
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
