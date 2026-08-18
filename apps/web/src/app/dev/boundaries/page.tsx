import { BOUNDARIES } from "../content/anatomy";
import { PageHead } from "../parts";

/**
 * The rules the plumbing exists to hold.
 *
 * Every one of them is stated with what breaking it looks like, because the first build broke
 * several of these while passing every milestone — a boundary you can only recognise in the
 * abstract is one you will cross by accident.
 */

export default function BoundariesPage() {
  return (
    <>
      <PageHead
        eyebrow="Boundaries"
        title="Who owns what"
        lede="The traces show how a message moves. These are the rules about what may know what — the constraints that make the plumbing look the way it does, each with the shape of its own violation, because that is the form in which you will actually meet it."
      />

      <div className="dev-rules">
        {BOUNDARIES.map((boundary, i) => (
          <article className="dev-rule" key={boundary.title}>
            <header>
              <span className="dev-step-n">{i + 1}</span>
              <h3>{boundary.title}</h3>
            </header>
            <p className="dev-rule-rule">{boundary.rule}</p>
            <p>
              <strong>Why:</strong> {boundary.why}
            </p>
            <p className="dev-rule-breaks">
              <strong>Breaking it looks like:</strong> {boundary.breaks}
            </p>
          </article>
        ))}
      </div>

      <section className="dev-sec">
        <h2>The test that keeps them honest</h2>
        <p className="dev-note">
          Two structurally different goofs run at all times — one flat-scalar, one
          collection-shaped. With a single goof, &ldquo;correctly generic&rdquo; and
          &ldquo;hardcoded to this goof&rdquo; are observationally identical, which is exactly
          how the first build passed every milestone while being wrong. The goof-specificity and
          vendor-vocabulary scans are mechanical, in the runtime&rsquo;s contract test.
        </p>
      </section>
    </>
  );
}
