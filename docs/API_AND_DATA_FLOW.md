# Watchmark API And Data Flow Reference

This document explains what Watchmark is, where its data comes from, what the
important payloads look like, how data is normalized, and where an agent should
make changes.

Examples are representative shapes based on the current code. External APIs
may include additional fields.

## Product Model

Watchmark is a Chrome extension that:

1. Reads a user's Crunchyroll Watchlist, Watch History, and active playback.
2. Converts Crunchyroll series/season/episode information into a stable local
   anime entry.
3. Matches that entry to AniList and/or MyAnimeList.
4. Tracks episode progress locally in `syncMemory`.
5. Pushes progress, status, and ratings to connected AniList/MAL accounts.
6. Enriches airing entries with AnimeSchedule dates, delays, raw/sub/dub
   times, and finale state.
7. Renders the resulting entries as popup pills and detail modals.
8. Optionally synchronizes local memory across devices through Supabase.

The extension is not a simple API viewer. Most bugs occur at boundaries:
identity matching, season numbering, episode offsets, stale schedule state, or
mixing timestamps from different sources.

## Source Of Truth By Concern

| Concern | Primary source | Fallback/support |
| --- | --- | --- |
| User's CR Watchlist | Crunchyroll Watchlist API | hydrated CMS object |
| User's CR History | Crunchyroll History API | hydrated CMS object |
| Latest CR release | CR newly-added browse | CR simulcast calendar, task/cache |
| Anime identity/match | stored CR identity, then AniList search | MAL/Jikan metadata |
| User account progress | local `syncMemory` during run | MAL/AniList account state |
| Japanese airing date | AnimeSchedule timetable raw row | release page, `/anime` |
| CR/sub airing date | AnimeSchedule timetable sub row | raw row, release page |
| Delay state | AnimeSchedule timetable + `/anime` metadata | stored state only while active |
| Finale today | timetable final episode + same-source time | release page if incomplete |
| Seasonal lineup | AniList seasonal GraphQL | AnimeSchedule enrichment |
| Cloud device state | local storage + Supabase Edge Functions | per-field merge metadata |

## Crunchyroll

### Authentication

The extension captures and caches a Crunchyroll bearer token as `cr_token`.
`getValidCrToken()` uses the cached token or opens/observes a Crunchyroll tab to
obtain a fresh token. A 401/403 clears the token and retries once.

Start at:

- `getValidCrToken`
- `fetchTokenFromActiveOrGhost`
- `getActiveCrunchyrollProfileId`

### Profile

```http
GET https://www.crunchyroll.com/accounts/v1/me/multiprofile
Authorization: Bearer <cr_token>
```

Used to obtain the active profile/account ID before Watchlist or History is
requested.

### Watchlist

```http
GET https://www.crunchyroll.com/content/v2/discover/{accountId}/watchlist
    ?order=desc
    &n=100
    &preferred_audio_language=en-US
    &locale=en-US
Authorization: Bearer <cr_token>
```

The code returns `response.data`.

Representative item:

```json
{
  "id": "episode-or-object-id",
  "title": "Episode title",
  "parent_id": "GW4HM7WK9",
  "last_public": "2026-06-24T14:30:00Z",
  "panel": {
    "title": "Episode title",
    "episode_metadata": {
      "series_id": "GW4HM7WK9",
      "season_id": "GS00375172JAJP",
      "series_title": "Wistoria: Wand and Sword",
      "season_title": "Wistoria: Wand and Sword Season 2",
      "season_number": 2,
      "season_sequence_number": 2,
      "sequence_number": 12,
      "episode_number": "12",
      "episode_air_date": "2026-06-28",
      "premium_available_date": "2026-06-28T08:30:00Z",
      "audio_locale": "ja-JP",
      "roles": ["main"]
    }
  }
}
```

Actual metadata may be on `item.panel.episode_metadata`,
`item.episode_metadata`, or related fields. Use `getCrunchyrollItemMeta()`
instead of reading one location directly.

### Watch History

```http
GET https://www.crunchyroll.com/content/v2/{accountId}/watch-history
    ?page_size=100
    &preferred_audio_language=en-US
    &locale=en-US
Authorization: Bearer <cr_token>
```

History may initially contain only an episode object ID. Missing metadata is
hydrated through:

```http
GET https://www.crunchyroll.com/content/v2/cms/objects/{episodeId}?locale=en-US
Authorization: Bearer <cr_token>
```

`prepareCrunchyrollSyncItems()` deduplicates by series plus season and keeps
the newest history item.

### Queue Task Normalization

`buildCrunchyrollQueueTask()` converts a CR item into the internal task shape:

```json
{
  "series_id": "GW4HM7WK9_S2",
  "rawSeriesId": "GW4HM7WK9",
  "seasonId": "GS00375172JAJP",
  "rawSeries": "Wistoria: Wand and Sword",
  "seasonTitle": "Wistoria: Wand and Sword Season 2",
  "seasonNum": 2,
  "episodeTitle": "Episode title",
  "searchQueries": ["generated title variants"],
  "year": 2026,
  "progress": {
    "watchedAbs": 12,
    "watchedRel": 11,
    "currentAbs": 12
  },
  "crLatestEpisode": 12,
  "crLatestPublicAt": "2026-06-28T08:30:00Z",
  "source": "Watchlist"
}
```

The exact progress object can contain more fields. Use
`extractWatchProgress()` and do not rebuild progress parsing elsewhere.

When a Watchlist item has `new: true` and `playhead: 0`, its displayed episode
is unwatched even if `fully_watched` is also true. Crunchyroll can retain that
flag from the previous episode while changing the panel to the newly released
episode. Normalize watched progress to `episode - 1`; otherwise a newly
released finale is incorrectly stored as already watched and loses `NEW EP`.

Some first-episode payloads contain `sequence_number: 0` and
`episode_number: 1`. A non-positive sequence number is not usable absolute
progress and must fall back to `episode_number`. For an airing title whose total
is still unknown, completing that episode produces `watching 1/?`; it is not
evidence that the series itself is completed. The Sync fast-cache path detects
forward relative progress without persisting it before the account push, so a
previously stored `completed 0/?` entry repairs itself on the next Sync.

Extracted Crunchyroll progress remains provisional until `pushSyncUpdate()`
succeeds. Do not eagerly copy it into `syncMemory`, because later cache checks
would then mistake an unpushed local value for remote account state. Successful
manual Sync saves the new local progress only after the account request
resolves. A forward Crunchyroll progress change bypasses both cache guards and
reaches `pushSyncUpdate()`; unchanged entries remain `Up To Date` and are not
mass-pushed during migration. In `both` mode, either service failing prevents
the new local progress from being saved.

On finale day, AniList or AnimeSchedule may report the title as finished before
the Crunchyroll release lookup runs. Crunchyroll-mode logic must still check a
candidate final episode when watched progress is exactly `total - 1`. If the
user is further behind, do not show the finale as a new-release alert.

When normalized progress reaches a trusted total (`12/12`, for example), local
status resolves to `completed`. This takes precedence over stale
watching/rewatching account state and over airing metadata. A manual Completed
lock also remains authoritative; rewatching only remains active while progress
is below the known total.

Do not calculate `NEW EP` for a finished title from the size of its unwatched
backlog. A non-airing entry keeps the badge only when its final episode was
released recently and watched progress was exactly `total - 1` before that
release. Older or multi-episode backlogs clear the release badge.

Live playback initially tracks completed progress before the current episode.
It also stores the currently playing local episode. Once playback crosses the
completion threshold, update progress to that current episode before pushing
MAL/AniList or building the pill. Treat `"?"` as an unknown total, never as
evidence that the current episode completed the series.

### Season Metadata

```http
GET https://www.crunchyroll.com/content/v2/cms/series/{seriesId}/seasons?locale=en-US
Authorization: Bearer <cr_token>
```

`fetchCRSeasonMeta()` uses this to find season episode totals and accumulated
offsets for combined/absolute numbering. It should be lazy: stored CR identity
matches are reused before calling this endpoint. A calculated offset is applied
only when Crunchyroll numbering is actually absolute or overflows the trusted
season total; season-local episode numbers are left unchanged.

### Latest Episode Sources

Newly added:

```http
GET https://www.crunchyroll.com/content/v2/discover/browse
    ?type=episode
    &sort_by=newly_added
    &n=100
    &preferred_audio_language=en-US
    &locale=en-US
Authorization: Bearer <cr_token>
```

Normalized index value:

```json
{
  "episodeNumber": 12,
  "lastPublic": "2026-06-24T14:30:00Z"
}
```

Simulcast calendar fallback:

```http
GET https://www.crunchyroll.com/simulcastcalendar?filter=premium
Cookie/session credentials included
```

The response is HTML. `fetchCrunchyrollSimulcastEpisodeIndex()` parses
`data-episode-num`, `data-group-id`, popover locale, release `<time>`, and
season title.

### Crunchyroll Identity Rules

These are separate:

```text
local key           GW4HM7WK9_S2
CR series ID        GW4HM7WK9
CR season ID        GS00375172JAJP
season sequence     2
```

Never compare a local key with a CR season ID. Never use `season_id` as if it
were the parent series ID.

## AniList

### Endpoint

```http
POST https://graphql.anilist.co
Content-Type: application/json
Authorization: Bearer <token>   # only for user-specific mutations/queries
```

`executeAniListQuery()` handles unauthenticated metadata queries and rate-limit
headers:

- `X-RateLimit-Remaining`
- `X-RateLimit-Reset`
- `Retry-After`

### Matching And Metadata

AniList supplies:

```json
{
  "id": 182300,
  "idMal": 59983,
  "title": {
    "english": "Wistoria: Wand and Sword Season 2",
    "romaji": "Tsue to Tsurugi no Wistoria 2nd Season"
  },
  "format": "TV",
  "status": "RELEASING",
  "episodes": 12,
  "startDate": {
    "year": 2026,
    "month": 4,
    "day": 5
  },
  "coverImage": {
    "large": "https://...",
    "extraLarge": "https://..."
  },
  "nextAiringEpisode": {
    "episode": 12,
    "airingAt": 1782635400
  }
}
```

`resolveAnimeMatch()`:

1. Reuses a trusted stored CR identity when possible.
2. Reuses offset-backed entries.
3. Calls CR season metadata only for new/ambiguous/overflow matching.
4. Generates title queries.
5. Fetches AniList candidates.
6. Sorts by title/year/season/format/episode evidence.
7. Checks ambiguity and episode overflow.
8. Uses CR season metadata for offset correction.
9. Splits combined seasons/OVA/specials when necessary.
10. Returns manual override when confidence is insufficient.

Do not replace this with a single title search.

### Account Update

Mutation:

```graphql
mutation (
  $mediaId: Int,
  $progress: Int,
  $status: MediaListStatus,
  $scoreRaw: Int
) {
  SaveMediaListEntry(
    mediaId: $mediaId,
    progress: $progress,
    status: $status,
    scoreRaw: $scoreRaw
  ) {
    id
  }
}
```

Local status mapping:

```text
watching       -> CURRENT
completed      -> COMPLETED
on_hold        -> PAUSED
dropped        -> DROPPED
plan_to_watch  -> PLANNING
rewatching     -> REPEATING
```

### Seasonal Lineup

`popup.js:fetchSeasonalLineup()` requests:

```graphql
Page(page: 1, perPage: 50) {
  media(
    type: ANIME,
    season: $season,
    seasonYear: $year,
    sort: POPULARITY_DESC
  ) {
    id
    idMal
    title { romaji english }
    description
    format
    status
    episodes
    genres
    popularity
    startDate { year month day }
    coverImage { large extraLarge color }
    bannerImage
    studios(isMain: true) { nodes { name } }
    nextAiringEpisode { episode airingAt }
    externalLinks { site url type }
    stats { statusDistribution { status amount } }
  }
}
```

Then it adds:

```json
{
  "startTimestamp": 1782864000,
  "planningCount": 8452,
  "streamingPlatforms": [
    {
      "key": "crunchyroll",
      "name": "Crunchyroll",
      "icon": "icons/Crunchyroll-Logo.wine.svg",
      "url": "https://..."
    }
  ]
}
```

Only `TV`, `TV_SHORT`, and `ONA` entries are rendered. Cards are sorted by
start timestamp, then popularity.

## MyAnimeList

### User Identity

```http
GET https://api.myanimelist.net/v2/users/@me
Authorization: Bearer <mal_access_token>
```

### Read Existing List State

```http
GET https://api.myanimelist.net/v2/anime/{malId}?fields=my_list_status
Authorization: Bearer <mal_access_token>
```

### Update List State

```http
PUT https://api.myanimelist.net/v2/anime/{malId}/my_list_status
Authorization: Bearer <mal_access_token>
Content-Type: application/x-www-form-urlencoded
```

The request can include episode progress, status, and score. Start at
`updateMALList()` for exact form construction.

### Delete

```http
DELETE https://api.myanimelist.net/v2/anime/{malId}/my_list_status
Authorization: Bearer <mal_access_token>
```

## Jikan

```http
GET https://api.jikan.moe/v4/anime/{malId}
```

Jikan is unauthenticated fallback metadata, not account state. It supplies
fields such as:

```json
{
  "mal_id": 59983,
  "title": "Title",
  "episodes": 12,
  "status": "Currently Airing",
  "type": "TV",
  "season": "spring",
  "year": 2026,
  "score": 8.1,
  "popularity": 700,
  "rank": 120,
  "members": 150000,
  "synopsis": "...",
  "studios": [{ "name": "Studio" }],
  "broadcast": { "string": "Sundays at 23:30 (JST)" }
}
```

Use Jikan for missing totals, format, studio, synopsis, and statistics. Do not
use it as the authoritative live delay/finale source.

## AnimeSchedule

### Why Supabase Is Used

The timetable API requires a private AnimeSchedule token. The extension calls:

```text
https://yrmjmyvfxcecbnzmxhlo.supabase.co/functions/v1/anime-schedule
```

with the public Supabase publishable key. The Edge Function adds the private
AnimeSchedule token server-side. Users can see the function request in Network,
but not the private token used for the server-to-server request.

### `/api/v3/anime`

Direct browser request:

```http
GET https://animeschedule.net/api/v3/anime?anilist-ids={anilistId}
```

or:

```http
GET https://animeschedule.net/api/v3/anime?mal-ids={malId}
```

Representative normalized metadata:

```json
{
  "title": "Tsue to Tsurugi no Wistoria 2nd Season",
  "english": "Wistoria: Wand and Sword 2nd Season",
  "route": "tsue-to-tsurugi-no-wistoria-2nd-season",
  "status": "Ongoing",
  "episodes": 12,
  "premier": "2026-04-05T00:00:00Z",
  "jpnTime": "2026-04-05T23:30:00+09:00",
  "subTime": "2026-04-06T01:00:00Z",
  "dubTime": "2026-04-20T01:00:00Z",
  "delayedTimetable": null,
  "delayedDesc": null,
  "delayedFrom": "0001-01-01T00:00:00Z",
  "delayedUntil": "0001-01-01T00:00:00Z",
  "episodeOverride": {
    "overrideDate": null,
    "overrideEpisode": null,
    "episodesAired": null
  }
}
```

The actual API may wrap results as an array or inside `anime`/`data`.
`normalizeAnimeSchedulePayload()` handles the variants.

Primary use:

- Resolve AniList/MAL ID to exact AnimeSchedule `route`
- Read status and total
- Read delay metadata or episode override
- Enrich seasonal details

Do not use `/anime` alone to decide `FINALE TODAY`; it does not provide the
authoritative weekly final episode row.

### Timetable Edge Function Request

Extension request:

```json
{
  "action": "timetable",
  "year": 2026,
  "week": 26,
  "airType": "all",
  "tz": "Asia/Kolkata"
}
```

Edge Function upstream request:

```http
GET https://animeschedule.net/api/v3/timetables/all
    ?year=2026
    &week=26
    &tz=Asia%2FKolkata
Authorization: Bearer <private token>
```

Edge Function response:

```json
{
  "success": true,
  "year": 2026,
  "week": 26,
  "airType": "all",
  "tz": "Asia/Kolkata",
  "rows": []
}
```

Representative timetable rows for one anime:

```json
[
  {
    "title": "Tsue to Tsurugi no Wistoria 2nd Season",
    "english": "Wistoria: Wand and Sword 2nd Season",
    "romaji": "Tsue to Tsurugi no Wistoria 2nd Season",
    "native": "Japanese title",
    "route": "tsue-to-tsurugi-no-wistoria-2nd-season",
    "airType": "raw",
    "episodeNumber": 12,
    "episodes": 12,
    "episodeDate": "2026-06-28T13:00:00+05:30",
    "airingStatus": "unaired",
    "status": "Ongoing",
    "delayedFrom": "0001-01-01T00:00:00Z",
    "delayedUntil": "0001-01-01T00:00:00Z",
    "delayedTimetable": null,
    "delayedDesc": null,
    "streams": [
      {
        "platform": "crunchyroll",
        "name": "Crunchyroll",
        "url": "www.crunchyroll.com/series/GW4HM7WK9/wistoria-wand-and-sword"
      }
    ]
  },
  {
    "route": "tsue-to-tsurugi-no-wistoria-2nd-season",
    "airType": "sub",
    "episodeNumber": 12,
    "episodes": 12,
    "episodeDate": "2026-06-28T14:00:00+05:30",
    "status": "Ongoing"
  },
  {
    "route": "tsue-to-tsurugi-no-wistoria-2nd-season",
    "airType": "dub",
    "episodeNumber": 10,
    "episodes": 12,
    "episodeDate": "2026-06-28T14:00:00+05:30",
    "status": "Ongoing"
  }
]
```

Important: timetable rows often do not contain AniList or MAL IDs. Identity
must be established using exact CR series URL and canonical AnimeSchedule
route before title fallback.

### Air Type Selection

`pickAnimeScheduleTimetableRows()`:

- Crunchyroll alert mode: use only `sub`
- Japanese alert mode: use only `raw`

Do not substitute `raw` timing into Crunchyroll mode or `sub` timing into
Japanese mode. If the required row is absent, retain existing schedule data
rather than displaying the wrong broadcast time. Dub rows do not decide either
mode's normal schedule or finale.

In Crunchyroll alert mode, timetable state enriches the Crunchyroll result but
must not reduce confirmed Crunchyroll availability. When both sources provide
an available episode count, use the greater local episode count after applying
the stored offset. AnimeSchedule remains authoritative for its own delay and
finale evidence. It must not create or clear `NEW EP` in Crunchyroll mode:
`raw` rows drive Japanese-mode availability, `sub` rows drive Crunchyroll-mode
schedule display, and Crunchyroll release APIs alone own the Crunchyroll-mode
new-episode badge. In Crunchyroll mode, do not mark the release finished merely
because the Japanese/raw source is finished; wait until Crunchyroll confirms
the local final episode.

### Delay Interpretation

Active delay requires future evidence:

```text
delayedUntil > now
and delayedFrom is relevant
or explicit delayed/break/hiatus/postponed status is active
```

When the delayed local date arrives, normal schedule handling takes over. The
UI should not continue displaying a generic `Delayed` label from stale
`/anime` metadata.

Stored fields:

```json
{
  "is_delayed": true,
  "anime_schedule_status": "Delayed",
  "anime_schedule_delayed_until": 1782311400,
  "anime_schedule_delay_text": "Episode delayed due to...",
  "anime_schedule_delay_kind": "Delayed",
  "broadcast": "Delayed to Wed 8:00 PM",
  "broadcast_source": "anime_schedule"
}
```

### Finale Interpretation

A final episode candidate is valid when:

```text
row.episodeNumber === trustedTotal
row.episodeDate is today in local timezone
row is not actively delayed/postponed
row identity matches this exact anime
```

Stored same-source pair:

```json
{
  "anime_schedule_next_episode": 12,
  "anime_schedule_next_at": 1782317700
}
```

The popup must evaluate those fields together. Never pair
`anime_schedule_next_episode` with AniList `next_airing_time` or a CR expected
timestamp.

### Release Page Fallback

Extension request:

```json
{
  "action": "release_time",
  "route": "tsue-to-tsurugi-no-wistoria-2nd-season",
  "tz": "Asia/Kolkata"
}
```

The Edge Function fetches:

```text
https://animeschedule.net/anime/{route}
```

and parses the raw/sub/dub blocks.

Response:

```json
{
  "success": true,
  "route": "tsue-to-tsurugi-no-wistoria-2nd-season",
  "releaseTimes": [
    {
      "airType": "raw",
      "episodeNumber": 12,
      "episodeDate": "2026-06-28T13:00:00+05:30",
      "label": "Sunday 28 Jun, 08:30 AM"
    },
    {
      "airType": "sub",
      "episodeNumber": 12,
      "episodeDate": "2026-06-28T14:00:00+05:30",
      "label": "Sunday 28 Jun, 09:30 AM"
    }
  ]
}
```

Use only when timetable identity is known but episode/date/total data is
incomplete.

## Supabase Cloud Functions

All calls use:

```http
POST https://yrmjmyvfxcecbnzmxhlo.supabase.co/functions/v1/{functionName}
Content-Type: application/json
apikey: <public publishable key>
Authorization: Bearer <device token>   # cloud functions when required
```

### `anime-schedule`

Server-side AnimeSchedule token proxy described above.

### `cloud-auth`

Verifies the selected MAL or AniList account and returns/claims a cloud device
identity.

### `cloud-sync`

Uploads and pulls settings plus `syncMemory` fields. Uses field-level timestamp
metadata to avoid one device overwriting unrelated edits from another.

Read `supabase/README.md`, function source, and migrations together before
changing this contract.

## Local Normalized Entry

A representative `syncMemory[seriesId]`:

```json
{
  "title": "Wistoria: Wand and Sword Season 2",
  "mal_id": 59983,
  "anilist_id": 182300,
  "cr_series_id": "GW4HM7WK9",
  "cr_season_id": "GS00375172JAJP",
  "cr_season_sequence": 2,
  "anime_schedule_route": "tsue-to-tsurugi-no-wistoria-2nd-season",
  "eps": 11,
  "cr_eps": 12,
  "offset": 1,
  "total_eps": 12,
  "available_eps": 11,
  "status": "watching",
  "airing": true,
  "has_new_ep": false,
  "new_ep_count": 0,
  "cr_latest_episode": 12,
  "cr_next_expected_at": 1782635400,
  "next_airing_time": 1782635400,
  "anime_schedule_next_episode": 12,
  "anime_schedule_next_at": 1782635400,
  "is_delayed": false,
  "recently_finished_airing": false,
  "broadcast": "Sun 2:00 PM",
  "broadcast_source": "anime_schedule",
  "cover": "https://..."
}
```

The local key may be `GW4HM7WK9_S2`; it is not stored inside every object, so
message/pill builders add `series_id`.

## Background-To-Popup Messages

Representative contracts:

```json
{
  "action": "SYNC_PHASE",
  "payload": { "text": "Checking airing delays and finales..." }
}
```

```json
{
  "action": "PILL_UPDATE",
  "payload": {
    "stats": { "total": 8, "updated": 2, "failed": 0 },
    "pill": {
      "series_id": "GW4HM7WK9_S2",
      "title": "Wistoria: Wand and Sword Season 2",
      "eps": 11,
      "total_eps": 12,
      "has_new_ep": false,
      "is_delayed": false
    }
  }
}
```

```json
{
  "action": "MAL_DETAILS_FETCHED",
  "payload": {
    "mal_id": 59983,
    "anilist_id": 182300,
    "request_id": 4,
    "details": {
      "score": 81,
      "studio": "Studio",
      "format": "TV",
      "broadcast": "Sun 2:00 PM",
      "broadcast_source": "anime_schedule",
      "delay_text": null,
      "description": "..."
    }
  }
}
```

Keep message names and payload fields synchronized between `background.js` and
`popup.js`.

## End-To-End Examples

### Example: User clicks Sync Watchlist

1. `popup.js:executeSync("Watchlist")`
2. Sends `start_sync`.
3. Background validates connected MAL/AniList accounts.
4. Resolves CR profile ID.
5. Fetches CR Watchlist.
6. Hydrates incomplete items.
7. Creates local keys like `GW4HM7WK9_S2`.
8. Reuses stored identity or calls `resolveAnimeMatch()`.
9. Applies offset: CR episode 12 minus offset 1 = local episode 11.
10. Fetches current and next-week AnimeSchedule timetable.
11. Resolves exact AnimeSchedule route.
12. Checks delay and finale.
13. Pushes progress to selected accounts if needed.
14. Stores normalized entry in `syncMemory`.
15. Sends `PILL_UPDATE`.
16. Popup calls `appendPill()`.

### Example: Add a new pill badge

If the badge depends on API/business state:

1. Compute/store the field in `background.js`.
2. Include it in the pill object/message.
3. Render it in `popup.js:appendPill()`.
4. Style it in `CR-Sync.html`.

Do not derive important state only from displayed text.

### Example: Add a new schedule provider

1. Add host permission in `manifest.json` if browser fetch is needed.
2. Keep secrets server-side in a Supabase function.
3. Normalize provider data into the existing schedule state shape:

```json
{
  "status": "Ongoing",
  "airing": true,
  "isDelayed": false,
  "total": 12,
  "available": 11,
  "nextAt": 1782635400,
  "nextEpisode": 12,
  "latestAiredEpisode": 11,
  "latestAiredAt": 1782030600,
  "label": "Sun 2:00 PM",
  "delayText": null,
  "delayKind": null,
  "delayedUntil": null,
  "modeSource": "provider-name"
}
```

4. Apply through `applyAnimeScheduleState()` or extract a provider-neutral
   helper rather than adding provider-specific UI branches everywhere.
5. Document precedence and fallback order.

### Example: Wrong anime title matched

Inspect in this order:

1. Local key
2. `cr_series_id`
3. `cr_season_id`
4. AniList/MAL IDs
5. AnimeSchedule canonical route
6. Matched timetable routes
7. Only then title-normalization fallback

If multiple unrelated timetable routes are present, identity filtering is
wrong; the finale/delay code is downstream and should not be patched first.

### Example: Delay tag remains after delay day

Inspect:

1. live timetable `delayedUntil`, `status`, `delayedTimetable`
2. `/anime` delay metadata
3. stored `anime_schedule_delayed_until`
4. `getAnimeScheduleAiringState()`
5. `clearAnimeScheduleDelayState()`
6. `shouldShowDelayState()`
7. modal `fetch_mal_details`

Clear stale state at the background source. Do not merely hide the red strip.

### Example: Finale Today is wrong

Inspect:

1. exact matched timetable rows
2. selected air type
3. trusted total
4. episode offset
5. `anime_schedule_next_episode`
6. `anime_schedule_next_at`
7. `evaluateFinaleRibbon()`

The final decision must come from one anime and one schedule source.

## Where To Implement New Features

| Requested feature | First file/function |
| --- | --- |
| Move/style popup control | existing markup/CSS in `CR-Sync.html` |
| New popup interaction | `popup.js`, existing element ID |
| New pill state | compute in `background.js`, render in `appendPill()` |
| New sync source | `start_sync` and queue task preparation |
| Matching improvement | `resolveAnimeMatch()` and identity helpers |
| New CR metadata | CR fetcher/hydrator, then queue task |
| New airing rule | schedule normalization/precheck, then popup decision |
| New modal metadata | `fetch_mal_details`, then `MAL_DETAILS_FETCHED` |
| New seasonal card field | AniList query, normalization, card/focus renderer |
| New cloud field | synced key list, metadata merge, Edge Function/migration |
| Live playback change | `content.js`, then live handlers in `background.js` |
