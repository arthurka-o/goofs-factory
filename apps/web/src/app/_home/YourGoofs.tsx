"use client";

import { useState } from "react";
import { GoofCard } from "./GoofCard";

export interface GoofRow {
  id: string;
  name: string;
  description: string;
  running: boolean;
  version: number;
  overlayToken: string;
}

/**
 * The "Your goofs" section. One "Customize" button in the header puts the whole grid into a
 * customize state — today that just surfaces a delete control on each card, but it is the home
 * for anything else that manages an installed goof rather than operating it (reorder, rename,
 * duplicate, …). Out of customize state the cards only do the everyday things: start, open, copy.
 */
export function YourGoofs({ goofs, siteUrl }: { goofs: GoofRow[]; siteUrl: string }) {
  const [customizing, setCustomizing] = useState(false);

  return (
    <section className="dash-goofs">
      <div className="section-head section-head-start">
        <h2>Your goofs</h2>
        {goofs.length > 0 && (
          <button
            type="button"
            className={customizing ? "primary" : "btn-quiet"}
            onClick={() => setCustomizing((v) => !v)}
          >
            {customizing ? "Done" : "Customize"}
          </button>
        )}
      </div>

      {goofs.length === 0 ? (
        <p className="muted dash-empty">
          Nothing installed yet. Make one from the builder, or add a ready-made goof from the
          library.
        </p>
      ) : (
        <div className="goofcard-grid">
          {goofs.map((goof) => (
            <GoofCard
              key={goof.id}
              id={goof.id}
              name={goof.name}
              description={goof.description}
              running={goof.running}
              version={goof.version}
              overlayUrl={`${siteUrl}/overlay/${goof.id}/${goof.overlayToken}`}
              panelHref={`/control/${goof.id}`}
              customizing={customizing}
            />
          ))}
        </div>
      )}
    </section>
  );
}
