alter table public.sync_entries
add column if not exists field_meta jsonb not null default '{}'::jsonb;

