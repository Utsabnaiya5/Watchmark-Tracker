# Supabase cloud sync deployment

From this repository, with the Supabase CLI installed and linked to project
`yrmjmyvfxcecbnzmxhlo`:

```powershell
supabase link --project-ref yrmjmyvfxcecbnzmxhlo
supabase db push
supabase functions deploy cloud-auth --no-verify-jwt
supabase functions deploy cloud-sync --no-verify-jwt
supabase functions deploy anime-schedule --no-verify-jwt
```

The Edge Functions use the automatically provided `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` secrets. The extension publishable key is safe to
ship; the service-role key must never be placed in extension code.

The `anime-schedule` Edge Function also needs your private AnimeSchedule API
token as a secret:

```powershell
supabase secrets set ANIME_SCHEDULE_TOKEN="your-new-token"
```

Keep that token out of extension files. Regenerate it if it was pasted into a
chat, console recording, issue, or public repo.

Deploy the versions in this directory even if earlier drafts are already in
Supabase. This `cloud-sync` version includes device disconnect and paginated
pulls. Devices must choose the same MAL or AniList identity when connecting;
the current account model does not automatically merge identities from the two
providers.

Connected devices upload local changes automatically. They pull cloud changes
when the extension popup opens. The `Sync Now` button is an optional manual
refresh/retry control.

The second migration adds the batched conditional-upsert RPC used by
`cloud-sync`. Run `supabase db push` and redeploy `cloud-sync` after upgrading
from the earlier per-entry function; otherwise large first syncs can time out.

The field-level merge migration adds `sync_entries.field_meta`, which stores
per-field timestamps for anime memory entries. Deploy it together with the
updated `cloud-sync` function so devices can preserve independent edits such as
episode progress and rating changes made on different browsers.

Using the Supabase dashboard instead of the CLI:

1. Open **SQL Editor** and run
   `migrations/20260605000000_field_level_cloud_merge.sql`.
2. Open **SQL Editor** and run
   `migrations/20260604000001_batch_sync_entries.sql`.
3. Open **Edge Functions > cloud-sync**, replace its source with
   `functions/cloud-sync/index.ts`, and deploy it.
4. Open **Edge Functions > anime-schedule**, replace its source with
   `functions/anime-schedule/index.ts`, set the `ANIME_SCHEDULE_TOKEN` secret,
   and deploy it.
5. Reload the extension and click **Sync Now** once on the browser that timed
   out.
