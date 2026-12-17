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

Import only `@goofs/overlay-primitives`, `@goofs/goof-sdk` types, `react` and files inside the
goof directory. The primitives catalog is the only visual vocabulary: `Text`, `Box`, `Stack`,
`Row`, `Card`, `Badge`, `ProgressBar`, `BarChart`, `Stat`, `Timer`, `Avatar`, `Image`,
`ChatList`, `Sparkline`, `Divider`, `Spacer`, `SceneCanvas`, `Confetti`, `AudioPlayer`.

Banned in views: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, dynamic `import()`,
`eval`, `new Function`, `document.cookie`, `localStorage`, `sessionStorage`, `window.open`,
`dangerouslySetInnerHTML`, timers, `Math.random`, and direct `document` or `window` access.
State arrives as props and host events arrive over the message port. Assets are local files under
`assets/`; there are no remote URLs.
