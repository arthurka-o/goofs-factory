"use client";

import { useEffect, useRef, useState } from "react";
import type { Scenario, ScenarioProblem, SubmittedScenario } from "@goofs/types";

/**
 * Sentences are read by default and edited on click; always-visible textboxes read as a form to fill in.
 * Editing one sentence leaves the other four in place.
 */

interface DraftRow extends Scenario {
  /** Stable across edits and additions, so a verdict cannot slide onto another sentence. */
  key: string;
  edited: boolean;
  problem?: ScenarioProblem;
}

/** What the caller hands over: the sentences as the run drafted them, no screen state. */
export type DraftRowInput = Scenario & { edited: boolean };

export interface ScenarioDraftProps {
  rows: DraftRowInput[];
  problems: ScenarioProblem[];
  onApprove?: (scenarios: SubmittedScenario[]) => void;
}

let nextKey = 0;

export function ScenarioDraft({ rows: incoming, problems, onApprove }: ScenarioDraftProps) {
  const [rows, setRows] = useState<DraftRow[]>(() =>
    incoming.map((row, index) => ({
      ...row,
      // The index, not the text: an edit changes the text, and the key is what keeps a parked
      // verdict on the sentence it was about while the streamer rewrites it.
      key: String(index),
      problem: problems.find((problem) => problem.index === index),
    }))
  );
  /** The row being edited, by key. One at a time: two open editors is a form again. */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // An effect rather than `autoFocus`, which fires before React has swapped the button out and
  // left the editor half-rendered.
  useEffect(() => {
    if (editing !== null) inputRef.current?.focus();
  }, [editing]);

  const commit = () => {
    if (editing === null) return;
    const key = editing;
    const text = draft.trim();
    setEditing(null);
    setRows((current) =>
      text.length === 0
        ? current.filter((row) => row.key !== key)
        : current.map((row) =>
            // `edited` scopes the second triage pass, so an untouched sentence must not go back
            // through the gate. A verdict goes with the words it was about: the server rechecks.
            row.key === key && row.text !== text
              ? { ...row, text, edited: true, problem: undefined }
              : row
          )
    );
  };

  /** A sentence the model left out. `outward: false`: "posts in chat as you" is the model's call. */
  const addRow = () => {
    const key = `added-${nextKey++}`;
    setRows((current) => [...current, { key, text: "", outward: false, edited: true }]);
    setEditing(key);
    setDraft("");
  };

  const approved = rows
    .filter((row) => row.text.trim().length > 0)
    .map(({ text, outward, edited }) => ({ text: text.trim(), outward, edited }));
  const parked = rows.filter((row) => row.problem !== undefined).length;

  return (
    <section className="gt-draft">
      <header className="gt-draft-head">
        <span className="gt-draft-glyph" aria-hidden>✎</span>
        <span className="gt-draft-label">What it would do</span>
        <span className="gt-draft-detail">
          — {rows.length} {rows.length === 1 ? "sentence" : "sentences"}
          {parked > 0 ? `, ${parked} needs a change` : ""}
        </span>
      </header>

      <ol className="gt-draft-list">
        {rows.map((row) => {
          const isEditing = editing === row.key;
          const className = `gt-draft-row${row.problem ? " is-parked" : ""}${row.edited ? " is-edited" : ""}${isEditing ? " is-editing" : ""}`;
          return (
            <li key={row.key} className={className}>
              <span className="gt-draft-index" aria-hidden>{row.problem ? "!" : row.edited ? "✎" : "·"}</span>

              {/* The cell holds the text and its verdict, so the row itself never wraps. */}
              <div className="gt-draft-cell">
                {isEditing ? (
                  <textarea
                    ref={inputRef}
                    className="gt-draft-input"
                    rows={2}
                    value={draft}
                    placeholder="What should this one do?"
                    aria-label="This sentence"
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commit}
                    onKeyDown={(event) => {
                      // Enter commits, because a streamer who pressed Enter meant "that one is
                      // right". Escape abandons it and must not bubble.
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        commit();
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        setEditing(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="gt-draft-text"
                    onClick={() => {
                      setEditing(row.key);
                      setDraft(row.text);
                    }}
                    title="Click to change this sentence"
                  >
                    {row.text}
                  </button>
                )}

                {row.problem ? (
                  <p className="gt-draft-problem">
                    {row.problem.reason}
                    {row.problem.missing ? ` — ${row.problem.missing}` : null}
                  </p>
                ) : null}
              </div>

              {/* The flag that burned spotlight: a goof that talks in the streamer's channel
                  looked identical to one that does not, until it was asked. */}
              {row.outward ? (
                <span className="gt-draft-tag gt-draft-tag-outward" title="This one posts in your chat, as you">
                  as you
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>

      {onApprove ? (
        <div className="gt-draft-actions">
          <button type="button" className="primary" disabled={approved.length === 0} onClick={() => onApprove(approved)}>
            {parked > 0 ? "Build it anyway" : "Build it"}
          </button>
          {/* Adding beats re-describing: the common miss is a sentence the model dropped. */}
          <button type="button" onClick={addRow}>Add a sentence</button>
          <span className="gt-draft-hint muted">
            {parked > 0
              ? "The flagged sentence is built as you wrote it, and we check it again."
              : "Click any sentence to change it."}
          </span>
        </div>
      ) : null}
    </section>
  );
}
