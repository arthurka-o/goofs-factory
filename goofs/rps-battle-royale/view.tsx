import {
  Anchor,
  Badge,
  Card,
  Row,
  SceneCanvas,
  Scoreboard,
  Stack,
  Stage,
  Stat,
  Text,
} from "@goofs/overlay-primitives";
import type { ViewProps } from "@goofs/goof-sdk";

import type { State, UnitKind } from "./state";

const TEAM_LABEL: Record<UnitKind, string> = {
  rock: "Rock",
  paper: "Paper",
  scissors: "Scissors",
};

const PHASE_LABEL: Record<State["phase"], string> = {
  idle: "waiting for joins",
  live: "battle live",
  "round-over": "round over",
  finished: "match finished",
};

export default function View({ state }: ViewProps<State>) {
  const winner = state.winner === "" ? "" : TEAM_LABEL[state.winner];
  const rows = (["rock", "paper", "scissors"] as const).map((kind) => ({
    key: kind,
    name: TEAM_LABEL[kind] + " · " + state.counts[kind] + " alive",
    score: state.score[kind],
  }));
  return (
    <Stage width={1920} height={1080}>
      <SceneCanvas sceneId="rps-battle-royale" fit="cover" z={0} />
      <Anchor to="top-left">
        <Card padding="md" accentBar="accent">
          <Stack direction="column" gap="sm">
            <Text size="sm" color="textMuted" uppercase>
              RPS Battle Royale
            </Text>
            <Row gap="lg">
              <Stat label="Round" value={state.round} size="lg" />
              <Stat label="Alive" value={state.alive} size="lg" tone="accent" />
              <Stat label="Eliminated" value={state.eliminations} size="lg" />
              <Stat label="Draws" value={state.draws} size="lg" />
            </Row>
            <Row gap="sm" align="center">
              <Badge tone={state.phase === "live" ? "ok" : state.phase === "finished" ? "warn" : "neutral"}>
                {PHASE_LABEL[state.phase]}
              </Badge>
              <Badge tone={state.paused ? "warn" : "neutral"}>{state.paused ? "paused" : "speed " + state.speed}</Badge>
              <Badge tone={state.joining ? "accent" : "neutral"}>
                {state.joining ? "joins open" : "joins closed"}
              </Badge>
            </Row>
            <Row gap="sm">
              <Badge tone="neutral">
                {TEAM_LABEL.rock} {state.counts.rock}
              </Badge>
              <Badge tone="warn">
                {TEAM_LABEL.paper} {state.counts.paper}
              </Badge>
              <Badge tone="accent">
                {TEAM_LABEL.scissors} {state.counts.scissors}
              </Badge>
            </Row>
          </Stack>
        </Card>
      </Anchor>
      <Anchor to="top-right">
        <Card padding="sm">
          <Scoreboard rows={rows} highlightFirst={false} />
        </Card>
      </Anchor>
      <Anchor to="bottom-left">
        <Card padding="sm">
          <Stack direction="column" gap="xxs">
            <Text size="xs" color="textFaint" uppercase>
              Score
            </Text>
            <Text size="sm" color="textMuted" tabular>
              {TEAM_LABEL.rock} {state.score.rock} · {TEAM_LABEL.paper} {state.score.paper} ·{" "}
              {TEAM_LABEL.scissors} {state.score.scissors}
            </Text>
          </Stack>
        </Card>
      </Anchor>
      {winner === "" ? null : (
        <Anchor to="center">
          <Card padding="lg" accentBar="warn">
            <Text size="xl" weight="bold" align="center">
              {winner} wins the match
            </Text>
          </Card>
        </Anchor>
      )}
    </Stage>
  );
}
