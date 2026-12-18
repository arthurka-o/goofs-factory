# Goof manifest

Write `goof.json` for a Goofs Factory goof.

    {
      "id": "chat-chaos-meter",
      "name": "Chat Chaos Meter",
      "description": "One sentence the streamer reads in the library.",
      "version": "0.1.0",
      "author": "Goofs Factory",
      "license": "MIT",
      "entry": "logic.ts",
      "state": "state.ts",
      "controls": "controls.ts",
      "view": "view.tsx",
      "panel": "panel.tsx",
      "permissions": [{ "action": "twitch.chat.read", "resource": "twitch/chat", "effect": "allow" }],
      "integrations": ["twitch"],
      "scenarios": ["logic.test.ts"]
    }

Rules:

- `name` is the streamer-facing title: 2 to 5 words in Title Case, at most 40 characters. Keep
  the starter `goof.json` name; it is the title the streamer saw when the goof was created.
- `id` matches `^[a-z0-9][a-z0-9-]{0,63}$`; the id is the workspace directory name.
- `version` is semver. There is no compatibility range and no SDK version field.
- Every path is relative to the goof directory. No absolute paths, no `..`.
- `permissions` list the host capabilities the goof needs. `action` is one of the host binding
  ids and `resource` must be that binding's resource: `twitch/chat`, `twitch/stream`,
  `twitch/events`, `twitch/poll`, `twitch/prediction`, `twitch/points`, `tts`, `llm`,
  `obs`, `obs/scene`, `obs/input`, `obs/filter`, `chat`, `audio/<cue>`, or
  `scene/<sceneId>`. `effect` is `allow`, `ask` or `deny`.
- `integrations` is a subset of `twitch`, `tts`, `llm`, `obs`, `host`, `audio`, `scene`,
  `workspace`.
- Ask for nothing the goof does not use. The desktop asks the streamer to consent per permission.
