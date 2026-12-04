/** Unit D. The unique-match edit engine behind `edit_file`. */
export type EditResult =
  | { ok: true; text: string; linesChanged: number }
  | { ok: false; reason: string };

/**
 * Replaces `oldText` with `newText` in `source`, and refuses rather than guessing when the
 * match is not unique. `reason` is read by the model, so it says what to do next.
 */
export function replaceUnique(_source: string, _oldText: string, _newText: string): EditResult {
  throw new Error("not implemented");
}
