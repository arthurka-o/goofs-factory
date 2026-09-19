The logged-in home is a dashboard app shell (`apps/web/src/app/_home/DashboardShell.tsx` + siblings), built 2026-08-30/31. Top bar (goof-token pill + account menu), left nav rail, one section shown at a time (client-side switch, not routes yet).

**Real**: the goof-instance cards (working start/stop, live overlay thumbnail, copy-OBS-URL), per-streamer raw usage counts (`lib/usage.ts` `streamerUsage` over `goof_usage_events`), Twitch identity, the **Assets** section (real media library — `_home/AssetLibraryView.tsx`), and (since 2026-09-01) the **Library** section — `_home/LibraryView.tsx` reads `GET /api/library` (`visibility="library"` definitions, the 3 contract goofs today), "Add to my goofs" = `installFromLibrary`. The old `lib/library.ts` mock and `LibraryPreview.tsx` were deleted.

**Deliberately mocked — labelled in the UI, do not implement without Arthur asking:**
- **Goof-token balance** (`mockTokenBalance` in `lib/usage.ts`) — arbitrary formula, no billing period or rate exists (see [iteration-is-the-main-path](iteration-is-the-main-path.md) / Business Model open questions).
- **Settings panel** (`_home/SettingsView.tsx`) — all fields disabled; no per-streamer settings store beyond the Twitch row.

Full rationale + "still open" list in `docs/STATUS.md` ("Known incomplete, deliberately"). Related: [auth-is-real-twitch-oauth](auth-is-real-twitch-oauth.md).
