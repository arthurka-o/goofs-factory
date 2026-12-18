import { Anchor, Badge, Card, Confetti, List, ProgressBar, Row, Stack, Stage, Stat, Text } from "@goofs/overlay-primitives";
import type { ViewProps } from "@goofs/goof-sdk";

import type { GoalEventKind, State } from "./state";

const KIND_LABEL: Record<GoalEventKind, string> = {
  subscription: "sub",
  resubscription: "resub",
  gift: "gift",
  cheer: "cheer",
  follow: "follow",
  raid: "raid",
};

export default function View({ state }: ViewProps<State>) {
  const items = state.events.slice(-6).reverse().map((event) => ({
    key: event.id,
    title: event.user.length > 0 ? event.user : "someone",
    subtitle: KIND_LABEL[event.kind] + (event.amount > 0 ? " " + event.amount : ""),
    trailing: "+" + event.points,
    tone: event.kind === "cheer" || event.kind === "gift" ? ("accent" as const) : ("neutral" as const),
  }));
  const done = state.milestones > 0;
  return (
    <Stage width={1920} height={1080}>
      {state.celebration > 0 ? <Confetti preset="confetti" count={240} seed={state.celebration} intensity={1} /> : null}
      <Anchor to="bottom-right">
        <Card padding="md" accentBar={done ? "ok" : "accent"}>
          <Stack direction="column" gap="sm">
            <Text size="sm" color="textMuted" uppercase>
              Sub goal
            </Text>
            <Row gap="md" align="end">
              <Stat label="Progress" value={state.progress} suffix={"/" + state.goal} size="xl" tone="accent" />
              <Stat label="Goals cleared" value={state.milestones} size="lg" tone={done ? "ok" : "neutral"} />
              <Stat label="Supporters" value={state.supporters.length} size="lg" />
            </Row>
            <ProgressBar value={state.percent} max={100} tone={done ? "ok" : "accent"} showValue />
            <Row gap="sm">
              <Badge tone="accent">Points {state.total}</Badge>
              <Badge tone="neutral">Last {state.last}</Badge>
            </Row>
            <List items={items} dense maxItems={6} empty="no events yet" />
          </Stack>
        </Card>
      </Anchor>
    </Stage>
  );
}
