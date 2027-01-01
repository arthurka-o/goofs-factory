# Local overlay

Use the staged manifest with empty integrations and permissions. Read incoming `chat` events directly; use `message.authorId` when available for viewer identity and `message.author` for display. For an exact command compare the complete original message body, including case and spaces. Keep private details and controls in the panel. Match the panel and view to the same state.

Keep all timing in logic. Schedule one-shot wakeups with `ctx.clock.schedule(id, delayMs)` and handle `event.type === "timer"` by id. Store an absolute deadline and use `ctx.clock.now()` to refresh countdowns every second. Clear transient graphics when time is up. Keep audience text readable over live video and leave the rest transparent.
