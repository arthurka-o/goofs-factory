import { Anchor, Badge, Card, ChatList, ProgressBar, Row, Sparkline, Stack, Stage, Stat, Text } from "@goofs/overlay-primitives";
import type { ViewProps } from "@goofs/goof-sdk";

import type { State } from "./state";

export default function View({ state }: ViewProps<State>) {
  const hot = state.meter >= state.threshold;
  const messages = state.history.slice(-6).map((entry) => ({
    id: entry.id,
    author: entry.author,
    body: entry.body,
    tone: entry.highlight ? ("accent" as const) : ("neutral" as const),
    at: entry.atMs,
  }));
  return (
    <Stage width={1920} height={1080}>
      <Anchor to="top-right">
        <Card padding="md" accentBar={hot ? "danger" : "accent"}>
          <Stack direction="column" gap="sm">
            <Text size="sm" color="textMuted" uppercase>
              Chat chaos
            </Text>
            <Row gap="md" align="end">
              <Stat label="Chaos" value={Math.round(state.meter)} suffix="%" size="xl" tone={hot ? "danger" : "accent"} />
              <Stat label="Peak" value={Math.round(state.peak)} suffix="%" size="lg" />
              <Stat label="Alerts" value={state.alerts} size="lg" tone={state.alerts > 0 ? "warn" : "neutral"} />
            </Row>
            <ProgressBar value={state.meter} max={100} tone={hot ? "danger" : "accent"} animated />
            <Sparkline values={state.trend} width={260} height={40} stroke={hot ? "danger" : "accent"} fill />
            <Row gap="sm">
              <Badge tone="neutral">Threshold {state.threshold}</Badge>
              <Badge tone="accent">Commands {state.commands}</Badge>
              <Badge tone="warn">Points {state.total}</Badge>
            </Row>
          </Stack>
        </Card>
      </Anchor>
      <Anchor to="bottom-left">
        <Card padding="sm">
          <ChatList messages={messages} max={6} dense empty="the room is calm" />
        </Card>
      </Anchor>
    </Stage>
  );
}
