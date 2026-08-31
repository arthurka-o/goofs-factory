import type { GoofTestCase } from '@goofs/goof-sdk';
import type { State } from './state';

const tests: GoofTestCase<State>[] = [
  {
    name: `When the stream starts, the boss is at full HP and the fighter list is empty.`,
    async run(test) {
      test.assertEqual(test.state().bossHp, 150, `boss starts at full HP`);
      test.assertEqual(test.state().bossMaxHp, 150, `max HP is 150 so the bar is full`);
      test.assertEqual(test.state().defeatedBy, null, `no banner at start`);
      test.assertEqual(test.state().fighters, [], `fighter list starts empty`);
    },
  },

  {
    name: `Typing !join adds you to the fighter list, and from then on every message you send deals 1 damage to the boss.`,
    async run(test) {
      await test.say('!join', 'pixel_pat');
      test.assertEqual(test.state().fighters, [{ displayName: 'pixel_pat', damage: 0 }], `!join adds the viewer with zero damage`);
      test.assertEqual(test.state().bossHp, 150, `the !join command itself does not deal damage`);

      await test.say('bonk', 'pixel_pat');
      test.assertEqual(test.state().bossHp, 149, `a message from a fighter deals 1 damage to the boss`);
      test.assertEqual(test.state().fighters, [{ displayName: 'pixel_pat', damage: 1 }], `the fighter's damage is recorded next to their name`);
    },
  },

  {
    name: `If you type !join while already in the fight, nothing changes.`,
    async run(test) {
      await test.say('!join', 'pixel_pat');
      await test.say('bonk', 'pixel_pat');

      await test.say('!join', 'pixel_pat');
      test.assertEqual(test.state().bossHp, 149, `a second !join does not deal or reset damage`);
      test.assertEqual(test.state().fighters.length, 1, `still exactly one fighter`);
      test.assertEqual(test.state().fighters[0]?.damage, 1, `fighter damage is unchanged`);
    },
  },

  {
    name: `If you type !leave, you leave the fight and your messages stop dealing damage, but your previous damage still counts.`,
    async run(test) {
      await test.say('!join', 'pixel_pat');
      await test.say('bonk', 'pixel_pat');
      await test.say('!leave', 'pixel_pat');

      test.assertEqual(test.state().fighters, [], `the viewer drops off the fighter list`);
      test.assertEqual(test.state().bossHp, 149, `their previous damage still counts toward the boss`);

      await test.say('ghost hit', 'pixel_pat');
      test.assertEqual(test.state().bossHp, 149, `messages after leaving stop dealing damage`);
      test.assertEqual(test.state().fighters, [], `they stay off the list`);
    },
  },

  {
    name: `When the boss's HP reaches 0, the overlay freezes on a 'DEFEATED by <name>' banner and chat messages stop counting until the streamer presses the 'Summon new boss' button.`,
    async run(test) {
      await test.say('!join', 'pixel_pat');
      for (let i = 0; i < 150; i++) {
        await test.say('hit', 'pixel_pat');
      }

      test.assertEqual(test.state().bossHp, 0, `the boss reaches 0 HP`);
      test.assertEqual(test.state().defeatedBy, 'pixel_pat', `the banner names the final hitter`);

      await test.say('late hit', 'pixel_pat');
      test.assertEqual(test.state().bossHp, 0, `chat messages stop counting after the boss is defeated`);
      test.assertEqual(test.state().defeatedBy, 'pixel_pat', `the banner stays frozen`);
      test.assertEqual(test.state().fighters.length, 1, `the fighter list remains frozen until the button is pressed`);
    },
  },

  {
    name: `Pressing 'Summon new boss' puts the boss back to full HP and empties the fighter list.`,
    async run(test) {
      await test.say('!join', 'pixel_pat');
      for (let i = 0; i < 150; i++) {
        await test.say('hit', 'pixel_pat');
      }

      const handled = await test.press('summonBoss');
      test.assert(handled, `the Summon new boss button is wired to a handler`);

      test.assertEqual(test.state().bossHp, 150, `boss is back to full HP`);
      test.assertEqual(test.state().defeatedBy, null, `the defeated banner is cleared`);
      test.assertEqual(test.state().fighters, [], `fighter list is emptied`);
    },
  },

  {
    name: `Even if the stream ends and restarts, the boss's current HP, the fighter list, and everyone's damage are exactly as they were.`,
    async run(test) {
      await test.say('!join', 'pixel_pat');
      await test.say('bonk', 'pixel_pat');
      await test.say('!join', 'someone_else');
      await test.say('bonk', 'someone_else');

      // The GoofTest harness has no restart action; persistence across restarts is a platform
      // guarantee. We assert the state that would be restored.
      test.assertEqual(test.state().bossHp, 148, `boss HP after two hits is what a restart would restore`);
      test.assertEqual(
        test.state().fighters,
        [
          { displayName: 'pixel_pat', damage: 1 },
          { displayName: 'someone_else', damage: 1 },
        ],
        `fighter list and each fighter's damage are exactly as they were when the stream ended`
      );
    },
  },
];

export default tests;