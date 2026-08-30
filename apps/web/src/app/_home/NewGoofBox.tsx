"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * The primary action, on the page a streamer lands on. It does not generate anything itself —
 * it carries the sentence to `/create`, which owns the whole triage → scenarios → rounds flow
 * and the "this costs money" confirmation. The point is only that the idea a streamer had on
 * the way in does not have to be retyped.
 */
export function NewGoofBox({ placeholder }: { placeholder: string }) {
  const router = useRouter();
  const [text, setText] = useState("");

  const go = () => {
    const trimmed = text.trim();
    router.push(trimmed ? `/create?describe=${encodeURIComponent(trimmed)}` : "/create");
  };

  return (
    <section className="newgoof">
      <div className="newgoof-head">
        <h2>Make a goof</h2>
        <span className="muted">Describe the bit you want, in a sentence or two.</span>
      </div>
      <textarea
        className="newgoof-field"
        rows={3}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") go();
        }}
      />
      <div className="row">
        <button type="button" className="primary" onClick={go}>
          {text.trim() ? "Start building" : "Open the builder"}
        </button>
        <span className="muted">You'll confirm the cost before anything is generated.</span>
      </div>
    </section>
  );
}
