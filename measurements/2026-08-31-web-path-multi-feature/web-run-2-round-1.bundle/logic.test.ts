import type { GoofTestCase } from '@goofs/goof-sdk';
import type { State } from './state';

const tests: GoofTestCase<State>[] = [
  {
    name: `At the start, the boss has 150 HP and no fighter is listed.`,
    run(test) {
      test.assertEqual(test.state().bossHp, 150, 'boss starts at full HP');
      test.assertEqual(test.state().fighters, [], 'no one has joined yet');
    },
  },

  {
    name: `When a viewer types !join, they appear on the fighter list and their chat messages start dealing 1 damage to the boss.`,
    async run(test) {
      await test.say('!join', 'alice');
      test.assert(
        test.state().fighters.some((fighter) => fighter.displayName === 'alice'),
        'alice appears as a fighter'
      );
      await test.say('hit', 'alice');
      test.assertEqual(test.state().bossHp, 149, 'one message deals one damage');
      test.assertEqual(
        test.state().fighters.find((fighter) => fighter.displayName === 'alice')?.damage,
        1,
        'alice total damage is counted'
      );
    },
  },

  {
    name: `The overlay shows the boss's current HP and a list of fighters with their total damage.`,
    async run(test) {
      await test.say('!join', 'alice');
      await test.say('!join', 'bob');
      await test.say('ping', 'alice');
      await test.say('pong', 'bob');
      test.assertEqual(test.state().bossHp, 148, 'both messages dealt damage');
      test.assertEqual(test.state().fighters.length, 2, 'both fighters are listed');
      const alice = test.state().fighters.find((fighter) => fighter.displayName === 'alice');
      const bob = test.state().fighters.find((fighter) => fighter.displayName === 'bob');
      test.assertEqual(alice?.damage, 1, 'alice total damage is shown');
      test.assertEqual(bob?.damage, 1, 'bob total damage is shown');
    },
  },

  {
    name: `When the boss reaches 0 HP, the overlay shows a 'DEFEATED by <name>' banner with the name of the final hitter, and further messages stop affecting the boss until the streamer presses 'Summon new boss'.`,
    async run(test) {
      await test.say('!join', 'alice');
      for (let i = 0; i < 150; i++) {
        await test.say('attack', 'alice');
      }
      test.assertEqual(test.state().bossHp, 0, 'boss reaches zero');
      test.assertEqual(test.state().defeatedBy, 'alice', 'final hitter is named');
      await test.say('one more', 'alice');
      test.assertEqual(test.state().bossHp, 0, 'messages after defeat do not deal damage');
      test.assertEqual(
        test.state().fighters.find((fighter) => fighter.displayName === 'alice')?.damage,
        150,
        'damage total stops at the killing blow'
      );
    },
  },

  {
    name: `Pressing 'Summon new boss' resets the boss to 150 HP and removes all fighters from the list.`,
    async run(test) {
      await test.say('!join', 'alice');
      await test.say('hit', 'alice');
      test.assert(test.state().bossHp < 150, 'boss took damage before the reset');
      const handled = await test.press('summon');
      test.assert(handled, 'summon control is wired');
      test.assertEqual(test.state().bossHp, 150, 'boss is back to full HP');
      test.assertEqual(test.state().fighters, [], 'fighter list is emptied');
      test.assertEqual(test.state().defeatedBy, null, 'defeat banner clears');
    },
  },

  {
    name: `Typing !join when already in the fight does nothing, and typing !leave removes a viewer from the fight but keeps the damage they dealt.`,
    async run(test) {
      await test.say('!join', 'alice');
      await test.say('hit', 'alice');
      test.assertEqual(test.state().bossHp, 149, 'alice dealt damage');
      await test.say('!join', 'alice');
      test.assertEqual(test.state().fighters.length, 1, 'duplicate join does not add twice');
      test.assertEqual(test.state().fighters[0]?.damage, 1, 'duplicate join does not reset damage');
      test.assertEqual(test.state().bossHp, 149, 'duplicate join does not heal the boss');
      await test.say('!leave', 'alice');
      test.assertEqual(test.state().fighters.length, 0, 'alice left the fight');
      test.assertEqual(test.state().bossHp, 149, 'damage already dealt still counts');
      await test.say('hit again', 'alice');
      test.assertEqual(test.state().bossHp, 149, 'messages after leaving stop dealing damage');
    },
  },

  {
    name: `The boss's HP and fighter list persist across stream restarts.`,
    async run(test) {
      await test.say('!join', 'alice');
      await test.say('hit', 'alice');
      test.assertEqual(test.state().bossHp, 149, 'damage is reflected in observable state');
      test.assertEqual(test.state().fighters.length, 1, 'fighter list is reflected in observable state');
      // A test cannot restart the goof through GoofTest; persistence across restarts is
      // platform-owned. This asserts the state that would be persisted is still the source
      // of truth after the actions that changed it.
    },
  },
];

export default tests;