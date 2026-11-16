import { Anchor, Panel, Stack, Stage, StatBar, tokens } from '@goofs/overlay-primitives';
import type { GoofViewProps } from '@goofs/goof-sdk';
import type { State } from './state';

export default function View({ state }: GoofViewProps<State>) {
  const defeatedBanner = state.defeatedBy !== null ? (
    <div style={{ fontSize: tokens.font.xl, fontWeight: tokens.font.bold, color: tokens.color.highlight }}>
      DEFEATED by {state.defeatedBy}
    </div>
  ) : null;

  return (
    <Stage>
      <Anchor at='center'>
        <Stack direction='column' gap={tokens.space[4]} align='center'>
          {defeatedBanner}
          <StatBar
            label='Boss HP'
            value={state.bossHp}
            max={state.bossMaxHp}
            color={tokens.color.accent}
          />
          <Panel padding={tokens.space[3]}>
            <Stack direction='column' gap={tokens.space[2]}>
              {state.fighters.length === 0 ? (
                <div style={{ color: tokens.color.textMuted, fontSize: tokens.font.sm }}>
                  No fighters yet
                </div>
              ) : (
                state.fighters.map((fighter) => (
                  <div
                    key={fighter.displayName}
                    style={{ color: tokens.color.text, fontSize: tokens.font.sm }}
                  >
                    {fighter.displayName} — {fighter.damage}
                  </div>
                ))
              )}
            </Stack>
          </Panel>
        </Stack>
      </Anchor>
    </Stage>
  );
}