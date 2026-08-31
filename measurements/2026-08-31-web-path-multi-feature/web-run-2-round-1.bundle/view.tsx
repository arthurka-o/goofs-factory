import {
  Anchor,
  Stack,
  Stage,
  Panel,
  StatBar,
  tokens,
} from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  const { bossHp, fighters, defeatedBy } = state;
  return (
    <Stage>
      <Anchor at="top-center">
        <Stack gap={tokens.space[3]}>
          <Panel padding={tokens.space[3]}>
            <Stack gap={tokens.space[2]}>
              <StatBar
                label="Boss HP"
                value={bossHp}
                max={150}
                color={tokens.color.danger}
              />
              {defeatedBy && (
                <div style={{ color: tokens.color.accent, fontSize: tokens.font.xl, fontWeight: tokens.font.bold }}>
                  DEFEATED by {defeatedBy}
                </div>
              )}
            </Stack>
          </Panel>
          {fighters.length > 0 && (
            <Panel padding={tokens.space[3]}>
              <Stack gap={tokens.space[1]}>
                {fighters.map((fighter) => (
                  <div key={fighter.userId} style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>{fighter.displayName}</span>
                    <span>{fighter.damage} dmg</span>
                  </div>
                ))}
              </Stack>
            </Panel>
          )}
        </Stack>
      </Anchor>
    </Stage>
  );
}