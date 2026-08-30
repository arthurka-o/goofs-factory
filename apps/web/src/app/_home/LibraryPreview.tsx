import { LIBRARY_PREVIEW } from "@/lib/library";

/**
 * MOCK. The curated library the free tier draws from is not built — see `@/lib/library`.
 * "Add to channel" is inert; the section exists so the shelf reads as part of the product.
 */
export function LibraryPreview() {
  return (
    <section className="library">
      <div className="library-head">
        <h2>Goof library</h2>
        <span className="tag-mock">coming soon</span>
      </div>
      <p className="muted">
        Tested, ready-made goofs you can add in one click. Free-plan goofs come from here.
      </p>

      <ul className="library-grid">
        {LIBRARY_PREVIEW.map((goof) => (
          <li key={goof.id} className="librarycard">
            <strong>{goof.name}</strong>
            <p className="muted">{goof.blurb}</p>
            <div className="librarycard-foot">
              <span className="needs">
                {goof.needs.map((need) => (
                  <span key={need} className="need">
                    {need}
                  </span>
                ))}
              </span>
              <button type="button" className="btn-quiet" disabled>
                Add to channel
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
