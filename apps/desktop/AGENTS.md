# Desktop app

- Keep the native window free of database, VM and blocking network work; run those on background tasks.
- Route every outward call through the capability gate; a grant is explicit per goof and digest.
- Spawn the sidecar per job with a stripped environment, a scratch directory and a process-tree kill.
- Keep durable state as host JSON; keep snapshots same-build and out of `.goof` packages.
- Trace startup from `src/main.rs`, wiring from `src/desktop.rs` and creation from `src/creation/service.rs`.

For these changes, start under `src/` and run `pnpm e2e <flow>` from the repository root.

| Task | Start with | Follow through | Flow |
| --- | --- | --- | --- |
| Twitch events | `impl TwitchEventKind` in `integrations/` | `instances.rs::deliver_twitch_event` | `live-integrations` |
| Runtime controls | `runner/psycho.rs::PsychoRunner` | `instances.rs::set_controls` | `panel-composition` |
| Studio progress | `creation/jobs.rs::JobStage` | `rune_ui/screens/customize.rs` | `creation-flow` |
| Scene commands | `runner/scene.rs::validate_scene_command` | `runner/bindings.rs` | `overlay-scene` |
