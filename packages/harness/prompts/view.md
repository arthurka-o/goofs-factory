# View

Write `view.tsx`. It is a React component rendered in a sandboxed iframe with no network.

For automation, streamer controls or sound alone, leave every pixel transparent:

    export default function View() { return null; }

For requested graphics, render just the audience-facing content with room for the live
video around it. Keep the page transparent. Put the goof title, settings, arming state,
connection status and diagnostic counters in the streamer panel, not on the broadcast.

Import only `@goofs/overlay-primitives`, `@goofs/goof-sdk` types, `react` and files inside the
goof directory.
Visual vocabulary: `Stage`, `Layer`, `Anchor`, `Box`, `Stack`, `Row`, `Grid`, `Spacer`,
`Divider`, `Text`, `Icon`, `Card`, `Badge`, `Image`, `Avatar`, `Stat`, `ProgressBar`, `BarChart`,
`Sparkline`, `Timer`, `Scoreboard`, `KeyValue`, `ChatList`, `List`, `Table`, `SceneCanvas`,
`SpriteLayer`, `Confetti`, `AudioPlayer`, `WebcamFrame`, `Drawing`, `Shape`, `ArtText`, `Motion`,
`Particles`

Banned in views: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, dynamic `import()`,
`eval`, `new Function`, `document.cookie`, `localStorage`, `sessionStorage`, `window.open`,
`dangerouslySetInnerHTML`, timers, `Math.random`, and direct `document` or `window` access.
State arrives as props and host events arrive over the message port. Assets are local files under
`assets/`; there are no remote URLs.
