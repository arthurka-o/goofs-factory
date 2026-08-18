import Link from "next/link";
import { notFound } from "next/navigation";
import { LANES } from "../../content/map";
import { TRACES, traceById } from "../../content/traces";
import { Code, LaneTag, PageHead, StatusTag, Where } from "../../parts";

/**
 * One trace, hop by hop.
 *
 * The connector between two steps is a first-class element rather than a caption: it carries
 * the transport, and it is where a lane change becomes visible. That crossing is the thing
 * that is hard to hold in your head — inside a lane it is just function calls.
 */

export default async function TracePage({
  params,
}: {
  params: Promise<{ traceId: string }>;
}) {
  const { traceId } = await params;
  const trace = traceById(traceId);
  if (!trace) notFound();

  const index = TRACES.findIndex((t) => t.id === trace.id);
  const previous = TRACES[index - 1];
  const next = TRACES[index + 1];

  return (
    <>
      <PageHead eyebrow="Trace" title={trace.title} lede={trace.blurb} />

      <p className="dev-question">{trace.question}</p>

      <ol className="dev-steps">
        {trace.steps.map((step, i) => {
          const before = trace.steps[i - 1];
          const crosses = before !== undefined && before.lane !== step.lane;

          return (
            <li className="dev-step-wrap" key={`${step.title}-${i}`}>
              {step.via ? (
                <div className={crosses ? "dev-via dev-via-cross" : "dev-via"}>
                  <span className="dev-via-mark" />
                  <span className="dev-via-text">
                    {step.via}
                    {crosses ? (
                      <em>
                        {" "}
                        — crosses into {LANES[step.lane].label.toLowerCase()}
                      </em>
                    ) : null}
                  </span>
                </div>
              ) : null}

              <article className={`dev-step lane-edge-${step.lane}`}>
                <header>
                  <span className="dev-step-n">{i + 1}</span>
                  <LaneTag lane={step.lane} size="sm" />
                  <h3>{step.title}</h3>
                  {step.status ? <StatusTag status={step.status} /> : null}
                </header>

                <p>{step.detail}</p>

                {step.where ? (
                  <p className="dev-step-where">
                    <Where>{step.where}</Where>
                  </p>
                ) : null}

                {step.code ? <Code>{step.code}</Code> : null}

                {step.trap ? (
                  <p className="dev-trap">
                    <strong>Cost time here:</strong> {step.trap}
                  </p>
                ) : null}
              </article>
            </li>
          );
        })}
      </ol>

      <section className="dev-sec">
        <h2>What to take from this</h2>
        <ul className="dev-takeaways">
          {trace.takeaways.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <nav className="dev-pager">
        {previous ? (
          <Link href={`/dev/traces/${previous.id}`}>← {previous.title}</Link>
        ) : (
          <span />
        )}
        {next ? <Link href={`/dev/traces/${next.id}`}>{next.title} →</Link> : <span />}
      </nav>
    </>
  );
}
