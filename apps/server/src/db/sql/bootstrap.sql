-- Extensions and functions the schema depends on. Applied by the first
-- migration and by the integration test setup. Both extensions are "trusted",
-- so the database owner can create them without superuser rights.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;
--> statement-breakpoint
-- Folds text for search: lowercase, without accents, and with German umlaut
-- spellings (ae, oe, ue) folded too, so Müller, Mueller and Muller match.
CREATE OR REPLACE FUNCTION crm_fold(value text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT regexp_replace(lower(public.unaccent('public.unaccent'::regdictionary, value)), '([aou])e', '\1', 'g') $$;
