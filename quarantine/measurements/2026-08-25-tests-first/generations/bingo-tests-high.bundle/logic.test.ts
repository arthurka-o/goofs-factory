import type { GoofTestCase } from '@goofs/goof-sdk';
import type { State } from './state';

/**
 * Bingo board acceptance criteria, written from the outside.
 *
 * The streamer writes squares into a text control; the board is drawn from those squares.
 * Chat can shout a square when it happens, and the shout is shown without being marked —
 * marking is the streamers action and stays theirs.
 */
const tests: GoofTestCase<State>[] = [
  {
    name: 'the panel gives the streamer a place to write squares before any exist',
    async run(test) {
      const declared = test.controls();
      const writer = declared.find((c) => c.id === 'squares');

      test.assert(
        writer?.kind === 'text',
        'there must be a text control for the streamer to write squares into'
      );
    },
  },

  {
    name: 'writing squares publishes them to the board unmarked',
    async run(test) {
      const handled = await test.press('squares', 'Red card\\nGoal\\nPenalty');

      test.assert(handled, 'the squares text control must be wired to something');
      test.assertEqual(
        test.state().squares.map((square) => square.label),
        ['Red card', 'Goal', 'Penalty'],
        'the overlay should show exactly the squares the streamer wrote'
      );
      test.assert(
        test.state().squares.every((square) => !square.marked),
        'newly written squares start unmarked'
      );
    },
  },

  {
    name: 'marking a board cell marks only that square',
    async run(test) {
      await test.press('squares', 'Red card\\nGoal\\nPenalty');
      const handled = await test.press('board:1', '1');

      test.assert(handled, 'the board grid must be wired to mark squares');
      test.assertEqual(
        test.state().squares.map((square) => square.marked),
        [false, true, false],
        'only the square the streamer marked should be marked'
      );
    },
  },

  {
    name: 'a chat message matching a square is shown as the latest shout but does not mark it',
    async run(test) {
      await test.press('squares', 'Red card\\nGoal\\nPenalty');
      await test.say('Goal', 'pixel_pat');

      test.assertEqual(
        test.state().lastShout,
        { from: 'pixel_pat', text: 'Goal', squareIndex: 1 },
        'the overlay should show who shouted and which square they called'
      );
      test.assert(
        test.state().squares.every((square) => !square.marked),
        'chat shouting a square must not mark it; marking belongs to the streamer'
      );
    },
  },

  {
    name: 'a chat message that is not one of the squares does not become a shout',
    async run(test) {
      await test.press('squares', 'Red card\\nGoal\\nPenalty');
      await test.say('unrelated chatter', 'someone_else');

      test.assertEqual(
        test.state().lastShout,
        null,
        'only messages that name a square should be shown as shouts'
      );
    },
  },
];

export default tests;