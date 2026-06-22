create extension if not exists pgcrypto;

create table if not exists public.cloud_accounts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

create table if not exists public.cloud_identities (
  provider text not null check (provider in ('mal', 'anilist')),
  provider_user_id text not null,
  provider_username text,
  account_id uuid not null references public.cloud_accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (provider, provider_user_id)
);

create table if not exists public.cloud_devices (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.cloud_accounts(id) on delete cascade,
  token_hash text not null unique,
  device_name text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.sync_entries (
  account_id uuid not null references public.cloud_accounts(id) on delete cascade,
  entry_key text not null,
  data jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_meta jsonb not null default '{}'::jsonb,
  device_id uuid references public.cloud_devices(id) on delete set null,
  primary key (account_id, entry_key)
);

create index if not exists sync_entries_updated_at_idx
on public.sync_entries(account_id, updated_at);

alter table public.cloud_accounts enable row level security;
alter table public.cloud_identities enable row level security;
alter table public.cloud_devices enable row level security;
alter table public.sync_entries enable row level security;

revoke all on public.cloud_accounts from anon, authenticated;
revoke all on public.cloud_identities from anon, authenticated;
revoke all on public.cloud_devices from anon, authenticated;
revoke all on public.sync_entries from anon, authenticated;
