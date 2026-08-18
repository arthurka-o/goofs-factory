import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { goofDefinitionVersions, goofDefinitions, goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { LANES, EDGES, edgesFrom, nodeLane, nodeTitle, nodesInLane, type Lane } from "./content/map";
import { TRACES } from "./content/traces";
import { LaneTag, PageHead, Where } from "./parts";

/**
 * The map. Lanes are drawn as rows rather than columns because a lane is the thing worth
 * reading along — and because six columns of prose is unreadable at any width.
 *
 * The instance table at the bottom is live, on purpose: everything above it is abstractions,
 * and the fastest way to make "definition, pinned version, bundle hash, instance" concrete is
 * to show the four of them for the rows actually on this box.
 */

const LANE_ORDER: Lane[] = ["browser", "web", "runtime", "goof", "store", "outside"];

export default function DevIndex() {
  const instances = db
    .select({
      id: goofInstances.id,
      running: goofInstances.running,
      pinnedVersion: goofInstances.pinnedVersion,
      overlayToken: goofInstances.overlayToken,
      name: goofDefinitions.name,
      kind: goofDefinitions.kind,
      bundleHash: goofDefinitionVersions.bundleHash,
      capabilities: goofDefinitionVersions.capabilities,
    })
    .from(goofInstances)
    .innerJoin(goofDefinitions, eq(goofInstances.goofDefinitionId, goofDefinitions.id))
    .leftJoin(
      goofDefinitionVersions,
      and(
        eq(goofDefinitionVersions.definitionId, goofInstances.goofDefinitionId),
        eq(goofDefinitionVersions.version, goofInstances.pinnedVersion)
      )
    )
    .all();

  return (
    <>
      <PageHead
        eyebrow="System map"
        title="What talks to what"
        lede="Six lanes, and every wire between them. A lane is a trust or process boundary rather than a folder: two things in the same lane call each other directly, and anything crossing lanes has a transport — which is where the decisions worth knowing live."
      />

      <section className="dev-sec">
        <h2>The lanes</h2>
        <div className="dev-lane-grid">
          {LANE_ORDER.map((lane) => (
            <div className={`dev-lane-card lane-edge-${lane}`} key={lane}>
              <LaneTag lane={lane} />
              <span className="dev-lane-sub">{LANES[lane].sub}</span>
              <p>{LANES[lane].blurb}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="dev-sec">
        <h2>The parts</h2>
        <p className="dev-note">
          Each card lists what it sends and to whom. Read a row to understand one process; read
          the arrows to understand a hop.
        </p>

        <div className="dev-swim">
          {LANE_ORDER.map((lane) => (
            <div className={`dev-swim-row lane-edge-${lane}`} key={lane}>
              <div className="dev-swim-label">
                <LaneTag lane={lane} />
                <span className="dev-lane-sub">{LANES[lane].sub}</span>
              </div>

              <div className="dev-swim-nodes">
                {nodesInLane(lane).map((node) => (
                  <article className="dev-node" key={node.id}>
                    <h3>{node.title}</h3>
                    <p>{node.role}</p>
                    <div className="dev-node-files">
                      {node.files.map((file) => (
                        <Where key={file}>{file}</Where>
                      ))}
                    </div>
                    {node.note ? <p className="dev-node-note">{node.note}</p> : null}
                    {edgesFrom(node.id).length > 0 ? (
                      <ul className="dev-node-out">
                        {edgesFrom(node.id).map((edge) => (
                          <li key={`${edge.from}-${edge.to}-${edge.transport}`}>
                            <span className={`dev-arrow lane-text-${nodeLane(edge.to)}`}>→</span>
                            <span>
                              <strong>{nodeTitle(edge.to)}</strong>
                              <span className="dev-node-transport">{edge.transport}</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </article>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="dev-sec">
        <h2>Every wire</h2>
        <p className="dev-note">
          The same edges as a list, with what each one carries and the decision it encodes. A
          row whose two lane tags differ is a boundary crossing — those are the ones worth
          remembering.
        </p>

        <div className="dev-wires">
          {EDGES.map((edge) => (
            <article className="dev-wire" key={`${edge.from}-${edge.to}-${edge.transport}`}>
              <div className="dev-wire-ends">
                <span className="dev-wire-end">
                  <LaneTag lane={nodeLane(edge.from)} size="sm" />
                  <strong>{nodeTitle(edge.from)}</strong>
                </span>
                <span className="dev-wire-arrow">→</span>
                <span className="dev-wire-end">
                  <LaneTag lane={nodeLane(edge.to)} size="sm" />
                  <strong>{nodeTitle(edge.to)}</strong>
                </span>
              </div>
              <p className="dev-wire-transport">{edge.transport}</p>
              <p className="dev-wire-payload">{edge.payload}</p>
              {edge.why ? <p className="dev-wire-why">{edge.why}</p> : null}
            </article>
          ))}
        </div>
      </section>

      <section className="dev-sec">
        <h2>Follow a message</h2>
        <p className="dev-note">
          The map says what talks to what. A trace answers the harder question — in what order,
          and what changes on the way.
        </p>

        <div className="dev-trace-grid">
          {TRACES.map((trace) => (
            <Link className="dev-trace-card" href={`/dev/traces/${trace.id}`} key={trace.id}>
              <h3>{trace.title}</h3>
              <p className="dev-trace-q">{trace.question}</p>
              <span className="dev-trace-meta">{trace.steps.length} hops</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="dev-sec">
        <h2>This box, right now</h2>
        <p className="dev-note">
          Definition, pinned version, bundle hash and instance — the four nouns everything above
          is built on, as they actually exist in <Where>data/goofs.db</Where>.
        </p>

        {instances.length === 0 ? (
          <p className="dev-note">
            No instances. The runtime seeds the contract goofs on boot — start it with{" "}
            <code>pnpm dev</code>.
          </p>
        ) : (
          <div className="dev-inst-grid">
            {instances.map((row) => (
              <article className="dev-inst" key={row.id}>
                <header>
                  <strong>{row.name}</strong>
                  <span className={row.running ? "dev-pill on" : "dev-pill"}>
                    {row.running ? "running" : "stopped"}
                  </span>
                </header>
                <dl>
                  <div>
                    <dt>instance</dt>
                    <dd>
                      <code>{row.id}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>pinned version</dt>
                    <dd>
                      <code>v{row.pinnedVersion}</code> · {row.kind}
                    </dd>
                  </div>
                  <div>
                    <dt>bundle hash</dt>
                    <dd>
                      <code>{row.bundleHash ? row.bundleHash.slice(0, 16) : "—"}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>declared</dt>
                    <dd>
                      <code>
                        {row.capabilities && row.capabilities.length > 0
                          ? row.capabilities.join(", ")
                          : "nothing — a meaningful declaration"}
                      </code>
                    </dd>
                  </div>
                </dl>
                <footer>
                  <Link href={`/dev/live/${row.id}`}>Watch the wire →</Link>
                  <Link href={`/control/${row.id}`}>Panel</Link>
                  <Link href={`/overlay/${row.id}/${row.overlayToken}`}>Overlay</Link>
                </footer>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
