import { BUNDLE_FILES, SYNTHESIZED, TABLES } from "../content/anatomy";
import { PageHead, Where } from "../parts";

/**
 * The nouns. Traces are motion; this page is the two shapes that motion moves between — what
 * a bundle is on the way in, and what the database holds once it is there.
 */

export default function AnatomyPage() {
  return (
    <>
      <PageHead
        eyebrow="Anatomy"
        title="Bundles and tables"
        lede="A goof is four files (five with a view) and nothing else. Once compiled it becomes an immutable version row, and a streamer's use of it becomes an instance row. Almost every design decision in the traces follows from that split."
      />

      <section className="dev-sec">
        <h2>What a goof author writes</h2>
        <p className="dev-note">
          Read and written as one unit, always. The bundle hash is a sha256 over a canonical
          serialization of these files with keys sorted, which is what makes it a dedup key
          rather than just a change detector.
        </p>

        <div className="dev-files">
          {BUNDLE_FILES.map((file) => (
            <article className="dev-file" key={file.path}>
              <header>
                <Where>{file.path}</Where>
                <span className={file.required ? "dev-pill on" : "dev-pill"}>
                  {file.required ? "required" : "optional"}
                </span>
              </header>
              <p className="dev-file-exports">
                exports <code>{file.exports}</code>
              </p>
              <p>{file.role}</p>
              {file.why ? <p className="dev-node-note">{file.why}</p> : null}
            </article>
          ))}
        </div>
      </section>

      <section className="dev-sec">
        <h2>What the platform writes for it</h2>
        <p className="dev-note">
          Two files the loader synthesizes at compile time. No goof author sees them, and the
          authored bundle keeps exactly the shape the contract describes.
        </p>

        <div className="dev-files">
          {SYNTHESIZED.map((file) => (
            <article className="dev-file" key={file.name}>
              <header>
                <Where>{file.name}</Where>
                <span className="dev-pill">synthesized</span>
              </header>
              <p>{file.role}</p>
              <p className="dev-node-note">{file.detail}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="dev-sec">
        <h2>Where it all lands</h2>
        <p className="dev-note">
          Five tables in one SQLite file, held open by both processes. Who writes a column and
          who reads it is the part that matters — it is the reason some writes are allowed to
          wait and others are not.
        </p>

        <div className="dev-tables">
          {TABLES.map((table) => (
            <article className="dev-table" key={table.name}>
              <header>
                <Where>{table.name}</Where>
              </header>
              <p>{table.holds}</p>

              <dl className="dev-table-meta">
                <div>
                  <dt>mutability</dt>
                  <dd>{table.mutability}</dd>
                </div>
                <div>
                  <dt>written by</dt>
                  <dd>{table.writtenBy}</dd>
                </div>
                <div>
                  <dt>read by</dt>
                  <dd>{table.readBy}</dd>
                </div>
              </dl>

              <ul className="dev-cols">
                {table.columns.map((column) => (
                  <li key={column.name}>
                    <code>{column.name}</code>
                    <span>{column.note}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
