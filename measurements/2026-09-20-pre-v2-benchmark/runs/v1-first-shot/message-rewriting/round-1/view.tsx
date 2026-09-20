import { Stage, Anchor, Panel, Stack, SpeakingAvatar, Subtitle, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  if (state.entries.length === 0) return null;
  const latest = state.entries[state.entries.length - 1];
  const recent = state.entries.slice(-5);
  return (
    <Stage>
      <Anchor at="top-right">
        <Stack direction="column" gap={tokens.space[2]} align="center">
          <SpeakingAvatar speaker="pirate" name="Pirate" size={tokens.size.avatar} />
          <Subtitle text={latest.rewrite} />
        </Stack>
      </Anchor>
      <Anchor at="bottom-center">
        <Panel padding={tokens.space[3]}>
          <Stack direction="column" gap={tokens.space[3]}>
            {recent.map((entry, idx) => (
              <Stack key={idx} direction="row" gap={tokens.space[3]} align="baseline">
                <span style={{
                  color: tokens.color.textMuted,
                  fontSize: tokens.font.xs,
                  fontFamily: tokens.font.family,
                  minWidth: tokens.space[6],
                }}>{entry.displayName}</span>
                <span style={{
                  color: tokens.color.text,
                  fontSize: tokens.font.sm,
                  fontFamily: tokens.font.family,
                }}>{entry.original}</span>
                <span style={{
                  color: tokens.color.accent,
                  fontSize: tokens.font.xs,
                  fontFamily: tokens.font.family,
                }}>→</span>
                <span style={{
                  color: tokens.color.highlight,
                  fontSize: tokens.font.sm,
                  fontFamily: tokens.font.family,
                }}>{entry.rewrite}</span>
              </Stack>
            ))}
          </Stack>
        </Panel>
      </Anchor>
    </Stage>
  );
}