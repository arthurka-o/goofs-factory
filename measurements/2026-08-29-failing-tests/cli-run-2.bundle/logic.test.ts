import type { GoofTestCase } from '@goofs/goof-sdk';
import type { State } from './state';

const tests: GoofTestCase<State>[] = [
  {
    name: 'starts with zero votes for both options',
    async run(test) {
      test.assertEqual(test.state().counts, { a: 0, b: 0 }, 'no votes have been cast yet');
    },
  },
  {
    name: 'typing !a or !b adds one vote to that option',
    async run(test) {
      await test.say('!a', 'viewer_one');
      test.assertEqual(test.state().counts.a, 1, '!a casts one vote for a');
      test.assertEqual(test.state().counts.b, 0, 'b stays at zero');

      await test.say('!b', 'viewer_two');
      test.assertEqual(test.state().counts.a, 1, 'a is unchanged by a b vote');
      test.assertEqual(test.state().counts.b, 1, '!b casts one vote for b');
    },
  },
  {
    name: 'a viewer switching from !a to !b moves their vote instead of adding a second',
    async run(test) {
      await test.say('!a', 'viewer_one');
      await test.say('!b', 'viewer_one');

      test.assertEqual(test.state().counts.a, 0, 'the old a vote is removed');
      test.assertEqual(test.state().counts.b, 1, 'the new b vote is counted');
    },
  },
  {
    name: 'a viewer voting for the same option twice does not add a second vote',
    async run(test) {
      await test.say('!a', 'viewer_one');
      await test.say('!a', 'viewer_one');

      test.assertEqual(test.state().counts.a, 1, 'duplicate !a from the same viewer is ignored');
      test.assertEqual(test.state().counts.b, 0, 'b stays at zero');
    },
  },
  {
    name: 'messages that are not !a or !b do not change the counts',
    async run(test) {
      await test.say('hello', 'viewer_one');
      test.assertEqual(test.state().counts, { a: 0, b: 0 }, 'non-vote chat is ignored');
    },
  },
  {
    name: 'when both options have the same number of votes, neither can be ahead',
    async run(test) {
      await test.say('!a', 'viewer_one');
      await test.say('!b', 'viewer_two');

      test.assertEqual(test.state().counts.a, test.state().counts.b, 'tied counts are equal');
    },
  },
  {
    name: 'the reset button returns both counts to zero',
    async run(test) {
      await test.say('!a', 'viewer_one');
      await test.say('!b', 'viewer_two');

      const handled = await test.press('reset');

      test.assert(handled, 'the reset button must be wired to something');
      test.assertEqual(test.state().counts, { a: 0, b: 0 }, 'both counts reset to zero');
    },
  },
];

export default tests;