import type { ModelMessage } from "ai";

/**
 * The data model.
 *
 * Everything the harness keeps, in one place: the design document, the behaviour list,
 * the tests, the bundle, the conversation, and where a goof is in its life.
 */

/**
 * A section of the design document.
 *
 * The list of sections is data, not a schema. A section can be added or removed and the
 * document still means something — the model writes them, the streamer reads them.
 */
export interface Section {
  title: string;
  body: string;
}

/**
 * One test, in the words a streamer reads.
 *
 *   When a viewer says "hello" in chat
 *   Then the goof greets them with "Hello!"
 *
 * The sentence is a first-class part of the test, not a rendering produced afterwards.
 * The list the streamer approves is these sentences collected; a proposed change is a
 * diff of sentences; a failure is readable because the sentence sits next to the
 * assertion.
 */
export interface Behaviour {
  /** The id the test case carries too, so a failure can find its sentence. */
  id: string;
  when: string;
  then: string;
}

/** One file of the generated bundle. */
export interface BundleFile {
  path: string;
  content: string;
}

/**
 * A failing test, in the minimum a model needs: what failed and why.
 *
 * Not the log. A tool result sits in the context and is re-sent on every later step, so
 * this has to stay small.
 */
export interface TestFailure {
  /** The behaviour whose sentence belongs beside this failure, when there is one. */
  behaviourId?: string;
  name: string;
  message: string;
}

/**
 * A version of a goof.
 *
 * The streamer approves one — the preview and the behaviour list together. A running
 * instance stays pinned to the version it started on, so a revision does not change a
 * goof that is already on air.
 */
export interface GoofVersion {
  id: string;
  number: number;
  /** The detailed document — what the next model reads. */
  design: Section[];
  /** The short document — what the streamer reads. */
  preview: Section[];
  /** The human-readable tests. */
  behaviour: Behaviour[];
  /** The test file. Fixed before any code exists. */
  tests?: string;
  /** The generated bundle. */
  bundle: BundleFile[];
}

/**
 * Where a goof is in its life.
 *
 * The states are the gates. Only "awaiting-approval" needs the streamer; everything
 * else is the harness working, and the streamer can leave and come back.
 */
export type GoofState =
  /** Talking. The document is being written. */
  | { kind: "brainstorming" }
  /** The tests are written. The streamer is reading the preview and the behaviour list. */
  | { kind: "awaiting-approval"; versionId: string }
  /** The bundle is being written. */
  | { kind: "building"; versionId: string }
  /** The tests failed. The analysis agent is working out why. */
  | { kind: "analysing"; versionId: string }
  /** The tests passed. */
  | { kind: "ready"; versionId: string }
  /** The streamer asked for a change. */
  | { kind: "revising"; versionId: string };

/** A goof: every version of it, and where it is. */
export interface Goof {
  id: string;
  versions: GoofVersion[];
  state: GoofState;
  /** The open conversation, if there is one. */
  sessionId?: string;
}

/**
 * The conversation.
 *
 * Hot while the prefix cache is warm: the revision continues it as-is. Cold after the
 * vendor clears the cache: the revision starts fresh with the artifacts instead,
 * because a cold continuation re-sends the whole conversation at full price, and the
 * artifacts are the compaction.
 */
export interface Session {
  id: string;
  goofId: string;
  messages: ModelMessage[];
  /** When it was last used. Decides hot or cold. */
  lastUsedAt: number;
}
