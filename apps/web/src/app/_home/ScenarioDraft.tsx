"use client";

import { useState } from "react";
import type { Scenario, ScenarioProblem, SubmittedScenario } from "@goofs/types";

/**
 * The review step: the sentences the model drafted, for the streamer to read and change.
 *
 * **Why this step exists at all** — it is the one screen a person reads instead of a machine,
 * and the failure it catches is the only one nothing downstream can. A model that misread the
 * description writes tests encoding the misreading, code that passes them, and reports
 * success: a green suite and the wrong goof, with every check in the pipeline agreeing. Five
 * sentences catch it in seconds — and catch it while the misreading is still one paragraph
 * rather than five files.
 *
 * It renders inside the timeline's body rather than replacing it, because it is the *next
 * thing in the same process*, not a different screen. The timeline already says "Checked we
 * can build it" and "Worked out what it would do"; the sentences are what came out of that,
 * and a streamer deciding whether to approve should not have to cross a page boundary to
 * see how far the run got.
 *
 * **Read by default, edited on click.** This is the OpenCode / Claude Code move and it is
 * mostly about honesty: five textboxes read as a form to be filled in, and the common case
 * is a streamer reading five sentences and pressing one button. A row is text until you
 * click it. Nothing is lost by that — the click is on the row, not behind a pencil icon.
 *
 * **Approving is one click.** A creation flow that cannot be rushed gets abandoned mid-stream,
 * which is exactly when someone wants a new goof. The sentences are editable because that is
 * what makes approving them mean something; nothing here forces an edit.
 *
 * **A parked sentence keeps its place.** Triage can refuse one sentence out of five, and
 * the other four still build. Parking it in place, rather than moving it out or blocking the
 * whole set, is what lets a streamer fix one clause and keep the goof.
 */

/** A drafted sentence plus what this screen knows about it. */
interface DraftRow extends Scenario {
  /** Stable across edits, so a verdict cannot slide onto a different sentence. */
  key: string;
  edited: boolean;
  problem?: ScenarioProblem;
}

/** What the caller hands over: the sentences as the run drafted them, no screen state. */
export type DraftRowInput = Scenario & { edited: boolean };

export interface ScenarioDraftProps {
  rows: DraftRowInput[];
  problems: ScenarioProblem[];
  /** History renders these as plain text — there is nobody left to approve them. */
  readOnly?: boolean;
  onApprove?: (scenarios: SubmittedScenario[]) => void;
  onEditDescription?: () => void;
}

export function ScenarioDraft({
  rows: incoming,
  problems,
  readOnly = false,
  onApprove,
  onEditDescription,
}: ScenarioDraftProps) {
  const [rows, setRows] = useState<DraftRow[]>(() =>
    incoming.map((row, index) => ({
      ...row,
      // The index, not the text: an edit changes the text, and the key is what keeps a parked
      // verdict attached to the sentence it was about while the streamer rewrites it.
      key: String(index),
      problem: problems.find((problem) => problem.index === index),
    }))
  );
  /** The row being edited, by key. One at a time: two open editors is a form again. */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const startEdit = (row: DraftRow) => {
    setEditing(row.key);
    setDraft(row.text);
  };

  const commit = () => {
    if (editing === null) return;
    setRows((current) =>
      current.map((row) =>
        row.key === editing ? { ...row, text: draft, edited: true } : row
      )
    );
    setEditing(null);
  };

  const approved = rows
    .filter((row) => row.text.trim().length > 0)
    .map(({ text, outward, edited }) => ({ text: text.trim(), outward, edited }));

  const parked = rows.filter((row) => row.problem !== undefined).length;

  return (
    <section className="gt-draft">
      <header className="gt-draft-head">
        <span className="gt-draft-glyph" aria-hidden>
          ✎
        </span>
        <span className="gt-draft-label">What it would do</span>
        <span className="gt-draft-detail">
          — {rows.length} {rows.length === 1 ? "sentence" : "sentences"}
          {parked > 0 ? `, ${parked} needs a change` : ""}
        </span>
      </header>

      <ol className="gt-draft-list">
        {rows.map((row) => {
          const isEditing = !readOnly && editing === row.key;
          return (
            <li
              key={row.key}
              className={[
                "gt-draft-row",
                row.problem ? "is-parked" : "",
                row.edited ? "is-edited" : "",
                isEditing ? "is-editing" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span className="gt-draft-index" aria-hidden>
                {row.edited ? "✎" : row.problem ? "!" : "·"}
              </span>

              {isEditing ? (
                <textarea
                  className="gt-draft-input"
                  autoFocus
                  rows={2}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={commit}
                  onKeyDown={(event) => {
                    // Enter commits, because a streamer who pressed Enter meant "that one is
                    // right". Escape abandons it, and must not bubble to anything above.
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
                  disabled={readOnly}
                  onClick={() => startEdit(row)}
                  title={readOnly ? undefined : "Click to change this sentence"}
                >
                  {row.text}
                </button>
              )}

              {/*
                The `outward` flag is invisible in the data the streamer never sees, and it is
                the one that burned spotlight: a goof that talks in the streamer's channel
                looked identical to one that does not, and nobody noticed until it was asked.
                A sentence that means "as you" says so here, before anything is built.
              */}
              {row.outward ? (
                <span className="gt-draft-tag gt-draft-tag-outward" title="This one posts in your chat, as you">
                  as you
                </span>
              ) : null}

              {row.problem ? (
                <p className="gt-draft-problem">
                  {row.problem.reason}
                  {row.problem.missing ? ` — ${row.problem.missing}` : null}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>

      {!readOnly && onApprove ? (
        <div className="gt-draft-actions">
          <button
            type="button"
            className="primary"
            disabled={approved.length === 0}
            onClick={() => onApprove(approved)}
          >
            Build it
          </button>
          {onEditDescription ? (
            <button type="button" className="btn-quiet" onClick={onEditDescription}>
              Change description
            </button>
          ) : null}
          <span className="gt-draft-hint muted">
            {parked > 0
              ? "Fix or delete the flagged sentence to build the rest."
              : "Click any sentence to change it."}
          </span>
        </div>
      ) : null}
    </section>
  );
}
