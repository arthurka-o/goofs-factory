import { ui } from "@goofs/goof-sdk";

function BingoCell({ id, label, bind, action }: { id: string; label: string; bind: string; action: string }) {
  return <ui.toggle id={id} label={label} bind={bind} action={action} />;
}

function SoundboardButton({ id, label, action, image }: { id: string; label: string; action: string; image: string }) {
  return <ui.button id={id} label={label} action={action} tone="accent" variant="tile" image={image} />;
}

function PlayerRow({ action }: { action: string }) {
  return (
    <ui.row>
      <ui.button label={{ $bind: "item.name" }} action={action} value={{ $bind: "item.id" }}
        disabled={{ $bind: "item.locked" }} />
      <ui.stat label="Score" bind="item.score" />
    </ui.row>
  );
}

function SpotlightPanel({ action }: { action: string }) {
  return (
    <ui.card title="Spotlight">
      <ui.list repeat="state.players" maxItems={3}>
        <PlayerRow action={action} />
      </ui.list>
      <ui.row>
        <ui.button label="Reverse" action="action.reverse" />
        <ui.button label="Clear" action="action.clear" visible={{ $bind: "state.picked" }} tone="danger" />
        <ui.text bind="state.winner" />
      </ui.row>
    </ui.card>
  );
}

export default function Panel() {
  return (
    <ui.screen title="Panel Composition">
      <ui.column gap="sm">
        <ui.text value="Bingo" />
        <ui.row gap="sm">
          <BingoCell id="bingo-cell-a" label="Free space" bind="state.bingo_free" action="action.mark_a" />
          <BingoCell id="bingo-cell-b" label="Chat pick" bind="state.bingo_chat" action="action.mark_b" />
        </ui.row>
        <ui.text value="Soundboard" />
        <ui.row gap="sm">
          <SoundboardButton id="soundboard-pad-1" label="Pad 1" action="action.pad_1" image="sun" />
          <SoundboardButton id="soundboard-pad-2" label="Pad 2" action="action.pad_2" image="moon" />
        </ui.row>
        <ui.text bind="state.clip" />
        <SpotlightPanel action="action.pick" />
        <ui.input label="Player ID" action="action.pick" />
      </ui.column>
    </ui.screen>
  );
}
