create or replace function public.upsert_sync_entries(
  p_account_id uuid,
  p_device_id uuid,
  p_entries jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.sync_entries (
    account_id,
    entry_key,
    data,
    updated_at,
    deleted_at,
    field_meta,
    device_id
  )
  select
    p_account_id,
    incoming.entry_key,
    case when incoming.deleted_at is null then incoming.data else null end,
    coalesce(incoming.updated_at, now()),
    incoming.deleted_at,
    coalesce(incoming.field_meta, '{}'::jsonb),
    p_device_id
  from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb)) as incoming(
    entry_key text,
    data jsonb,
    updated_at timestamptz,
    deleted_at timestamptz,
    field_meta jsonb
  )
  where incoming.entry_key is not null
  on conflict (account_id, entry_key) do update
  set
    data = excluded.data,
    updated_at = excluded.updated_at,
    deleted_at = excluded.deleted_at,
    field_meta = excluded.field_meta,
    device_id = excluded.device_id
  where public.sync_entries.updated_at <= excluded.updated_at;
$$;

revoke all on function public.upsert_sync_entries(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.upsert_sync_entries(uuid, uuid, jsonb) to service_role;
