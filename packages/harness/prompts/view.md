# View

Write `view.tsx`. It is a React component rendered in a sandboxed iframe with no network.

    import { Stat, Text } from "@goofs/overlay-primitives";

    import type { State } from "./state";

    export default function View({ state }: { state: State }) {
      return (
        <Text>
          <Stat label="Score" value={state.score} />
        </Text>
    );

Use the goof name in the view. Show what the streamer asked to see on stream with plain-language
labels. Show state fields that serve the approved contract; leave internal test bookkeeping in
`state.ts`.

Import only `@goofs/overlay-primitives`, `@goofs/goof-sdk` types, `react` and files inside the
goof directory.
Visual vocabulary: `Stage`, `Layer`, `Anchor`, `Box`, `Stack`, `Row`, `Grid`, `Spacer`,
`Divider`, `Text`, `Icon`, `Card`, `Badge`, `Image`, `Avatar`, `Stat`, `ProgressBar`, `BarChart`,
`Sparkline`, `Timer`, `Scoreboard`, `KeyValue`, `ChatList`, `List`, `Table`, `SceneCanvas`,
`SpriteLayer`, `Confetti`, `AudioPlayer`, `WebcamFrame`

Banned in views: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, dynamic `import()`,
`eval`, `new Function`, `document.cookie`, `localStorage`, `sessionStorage`, `window.open`,
`dangerouslySetInnerHTML`, timers, `Math.random`, and direct `document` or `window` access.
State arrives as props and host events arrive over the message port. Assets are local files under
`assets/`; there are no remote URLs.
