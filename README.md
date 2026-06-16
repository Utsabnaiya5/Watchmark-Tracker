# Watchmark: Tracker

Watchmark: Tracker is a browser extension for tracking anime progress from Crunchyroll and syncing it with tracking services like MyAnimeList and AniList.

It is built for people who watch across seasons, specials, OVAs, movies, and messy Crunchyroll episode numbering, and want their tracking list to stay closer to what they actually watched.

## What It Does

- Auto-detects currently watched Crunchyroll episodes.
- Syncs watchlist and watch history progress to MyAnimeList and AniList.
- Supports manual matching when a title cannot be safely detected.
- Handles season offsets, combined Crunchyroll seasons, movies, OVAs, specials, and sequel hints.
- Shows anime metadata such as score, popularity, ranking context, format, studio, schedule, and description.
- Provides optional cloud device sync for local extension memory.
- Includes dark/light mode and visual themes.

## Current Version

`2.1.5`

## Manual Installation

This extension is not installed through the Chrome Web Store yet. You can load it manually:

1. Download the latest release ZIP from the GitHub releases page.
2. Extract the ZIP file.
3. Open Chrome or Edge.
4. Go to `chrome://extensions`.
5. Enable `Developer mode`.
6. Click `Load unpacked`.
7. Select the extracted extension folder.

After loading it, open Crunchyroll and use the extension popup to connect your tracking accounts.

## Permissions

Watchmark asks for browser permissions so it can detect Crunchyroll playback, read relevant Crunchyroll API responses, and sync progress with tracking services.

The main permissions are:

- `storage`: saves local extension memory, settings, cached matches, and account state.
- `webRequest`: observes Crunchyroll network responses needed for watchlist/history detection.
- `tabs` and `scripting`: helps the extension communicate with Crunchyroll pages.
- `identity`: supports login/auth flows for connected services.
- `alarms`: runs scheduled checks such as broadcast/new episode timing.
- `unlimitedStorage`: keeps larger local anime cache data without being cleared too aggressively.

Host permissions are limited to Crunchyroll, AniList, MyAnimeList/Jikan, and the configured Supabase backend used for optional cloud sync.

## Account Connections

Watchmark can connect to:

- MyAnimeList
- AniList

You can choose where progress updates are sent:

- MyAnimeList only
- AniList only
- Both services

## Cloud Device Sync

Cloud Device Sync is optional. It is meant to keep extension memory consistent across browsers/devices.

Local visual preferences such as theme selection are intentionally kept local, so each browser can have its own look.

## Manual Matching

Some anime entries are difficult to match automatically because streaming services and tracking databases may disagree on:

- season numbering
- episode offsets
- movie/special placement
- dub/sub season IDs
- combined seasons
- regional Crunchyroll catalog differences

When Watchmark is not confident, it asks for manual linking instead of updating the wrong title.

## Development Files

Main extension files:

- `manifest.json`
- `CR-Sync.html`
- `popup.js`
- `background.js`
- `content.js`
- `themes.css`
- `Fuse.js`
- `icons/`

Supabase cloud sync files live in:

- `supabase/`

## Creating A Release

To share a version with users:

1. Zip the extension files.
2. Do not include private files, exported personal cache files, tokens, or secrets.
3. Create a GitHub release.
4. Upload the ZIP to the release.
5. Tell users to download and load it using `Load unpacked`.

## Privacy Notes

Watchmark is designed to use only the data needed for tracking and syncing anime progress. Do not publish personal exported memory/cache JSON files, API tokens, or local test data in this repository.

If you fork or modify this project, review `manifest.json` and the Supabase configuration before publishing your own build.

## Disclaimer

Watchmark: Tracker is an independent project. It is not affiliated with Crunchyroll, MyAnimeList, AniList, or Jikan.

