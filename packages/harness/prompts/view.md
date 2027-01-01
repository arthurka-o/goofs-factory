# View

Write `view.tsx`. It is a React component rendered in a sandboxed iframe with no network.

For automation, streamer controls or sound alone, leave every pixel transparent:

    export default function View() { return null; }

For requested graphics, render just the audience-facing content with room for the live
video around it. Keep the page transparent. Put the goof title, settings, arming state,
connection status and diagnostic counters in the streamer panel, not on the broadcast.

Show an effect through its shape, motion and timing. Give it a clear arrival, reaction and exit.
Use words for requested copy or information the audience needs. Leave out captions that
merely name the effect. Keep the action clear at stream size.

Use the same state and coordinate system for the visible play area, targets and collision checks.
Keep the full result legible inside the stage. Fit the largest approved list, not just its first row.

Import only `@goofs/overlay-primitives`, `@goofs/goof-sdk` types, `react` and files inside the
goof directory.
Visual vocabulary: `Stage`, `Layer`, `Anchor`, `Box`, `Stack`, `Row`, `Grid`, `Spacer`,
`Divider`, `Text`, `Icon`, `Card`, `Badge`, `Image`, `Avatar`, `Stat`, `InfoWidget`,
`ProgressBar`, `BarChart`, `Sparkline`, `Timer`, `Scoreboard`, `KeyValue`, `ChatList`, `List`,
`Table`, `SceneCanvas`, `SpriteLayer`, `Confetti`, `AudioPlayer`, `WebcamFrame`

Banned in views: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, dynamic `import()`,
`eval`, `new Function`, `document.cookie`, `localStorage`, `sessionStorage`, `window.open`,
`dangerouslySetInnerHTML`, timers, `Math.random`, and direct `document` or `window` access.
State arrives as props and host events arrive over the message port. Assets are local files under
`assets/`; there are no remote URLs.
