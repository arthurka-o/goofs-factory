import Link from "next/link";
import { PageHead, Where } from "../parts";
import {
  isRefusal,
  loadRequestLog,
  OUTCOME_LABEL,
  TRIAGE_CLASS_LABEL,
  type DraftDiff,
  type TriageClass,
} from "./data";

/**
 * The request log, read back.
 *
 * `docs/STATUS.md` calls this "the only thing that will ever say whether a prompt change
 * helped." Three questions it answers: how often triage says no (and whether that clears the
 * break-even the M6 section computed at roughly one refusal in thirty), which capabilities
 * streamers keep asking for that we cannot build, and whether a heavily-rewritten draft was a
 * bad draft or a bad description.
 */

export const dynamic = "force-dynamic";

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
const when = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ");

export default function RequestLogPage() {
  const view = loadRequestLog();
  const { triage, draftStats } = view;

  return (
    <>
      <PageHead
        eyebrow="Request log"
        title="Every description, and what became of it"
        lede="One row per generation run in generation_runs / generation_events. A run carries the streamer's words, the triage verdict, the drafted and approved sentences, every round, and the outcome — kept whatever the verdict, because the refused half is half the signal."
      />

      {view.total === 0 ? (
        <section className="dev-sec">
          <p className="dev-note">
            No runs yet. Generate a goof through <Where>/create</Where>, or drive the web path
            headless with{" "}
            <code>pnpm --filter @goofs/runtime generate-web &quot;…&quot;</code>.
          </p>
        </section>
      ) : null}

      {/* -------- Section 1: refusal rate -------- */}
      <section className="dev-sec">
        <h2>Refusal rate</h2>
        <p className="dev-note">
          Over the {triage.triaged} run{triage.triaged === 1 ? "" : "s"} that reached a triage
          verdict. Break-even for the triage tax sits near one refusal in thirty (~3%) — below
          that it is close to noise, above it triage is paying for itself by killing doomed
          runs before a round is spent.
        </p>

        <div className="rl-tiles">
          <Tile
            label="Refusal rate"
            value={triage.refusalRate === null ? "—" : pct(triage.refusalRate)}
            sub={`${triage.refusals} of ${triage.triaged}`}
            tone={
              triage.refusalRate !== null && triage.refusalRate >= 0.03 ? "good" : "plain"
            }
          />
          <Tile
            label="Waved through"
            value={String(triage.byClass.passed)}
            sub="built without narrowing"
          />
          <Tile
            label="Narrowed"
            value={String(triage.byClass.partial)}
            sub="partial yes — a clause parked"
          />
          <Tile
            label="Can't build"
            value={String(triage.byClass.parked)}
            sub="capability parked — see below"
          />
          <Tile
            label="Won't build"
            value={String(triage.byClass.policy)}
            sub="policy refusal"
            tone={triage.byClass.policy > 0 ? "warn" : "plain"}
          />
          <Tile
            label="Overridden"
            value={String(triage.byClass.waved)}
            sub={`${triage.overridesBuilt} then built · ${triage.overridesFailed} then failed`}
            tone={triage.overridesBuilt > 0 ? "warn" : "plain"}
          />
        </div>
        {triage.overridesBuilt > 0 ? (
          <p className="dev-note">
            {triage.overridesBuilt} run{triage.overridesBuilt === 1 ? "" : "s"} triage refused
            went on to build after an override — each one is a candidate wrong no, the expensive
            mistake this gate can make.
          </p>
        ) : null}
      </section>

      {/* -------- Section 2: parked capabilities -------- */}
      <section className="dev-sec">
        <h2>Parked capabilities</h2>
        <p className="dev-note">
          What triage named as missing, from <code>cannot_build</code> and partial-yes verdicts
          and from second-pass scenario problems. Ranked demand, in the words of the people who
          asked — this is what says which reservation to make next, and whether the
          drafted-sentence capability check is ever worth building.
        </p>

        {view.parked.length === 0 ? (
          <p className="dev-note">Nothing parked.</p>
        ) : (
          <div className="dev-tables">
            {view.parked.map((cap) => (
              <article className="dev-table" key={cap.capability}>
                <header>
                  <strong>{cap.capability}</strong>
                  <span className="dev-pill on">
                    {cap.count} ask{cap.count === 1 ? "" : "s"}
                  </span>
                </header>
                <ul className="rl-caplist">
                  {cap.runs.map((run) => (
                    <li key={run.id}>
                      <Link href={`/dev/requests/${run.id}`}>
                        {run.redacted ? <em>words redacted</em> : run.description}
                      </Link>
                      <span className="dev-nav-sub">{when(run.startedAt)}</span>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* -------- Section 3: draft vs approved -------- */}
      <section className="dev-sec">
        <h2>Draft vs approved</h2>
        <p className="dev-note">
          {draftStats.reviewed === 0
            ? "No run has reached the review screen yet."
            : `${draftStats.approvedUntouched} of ${draftStats.reviewed} drafts approved untouched · mean ${draftStats.meanChanged?.toFixed(1)} sentences changed per run. Heaviest rewrites first — read the pair to decide whether the draft was bad or the description was.`}
        </p>

        {view.diffs.map((diff) => (
          <DiffCard diff={diff} key={diff.runId} />
        ))}
      </section>

      {/* -------- Section 4: every run -------- */}
      <section className="dev-sec">
        <h2>Every run</h2>
        <p className="dev-note">
          {view.total} run{view.total === 1 ? "" : "s"}, newest first.{" "}
          {view.retentionDays === 0
            ? "Words are kept — no retention window set (GENERATION_RETENTION_DAYS=0)."
            : view.redactedCount > 0
              ? `${view.redactedCount} redacted — words removed after ${view.retentionDays} days, counts kept.`
              : `Words are redacted after ${view.retentionDays} days; none yet.`}
        </p>

        <div className="rl-runs">
          <div className="rl-run rl-run-head">
            <span>Description</span>
            <span>Origin</span>
            <span>Triage</span>
            <span>Outcome</span>
            <span>Rounds</span>
            <span>Tokens</span>
            <span>Started</span>
          </div>
          {view.runs.map((run) => (
            <Link className="rl-run" href={`/dev/requests/${run.id}`} key={run.id}>
              <span className="rl-run-desc">
                {run.redacted ? <em>words redacted</em> : run.description}
              </span>
              <span>{run.origin}</span>
              <span>{run.triage ? TRIAGE_CLASS_LABEL[run.triage] : "—"}</span>
              <span>{run.outcome ? OUTCOME_LABEL[run.outcome] : "running"}</span>
              <span>{run.rounds || "—"}</span>
              <span>{run.tokens ? run.tokens.toLocaleString() : "—"}</span>
              <span className="dev-nav-sub">{when(run.startedAt)}</span>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}

function Tile({
  label,
  value,
  sub,
  tone = "plain",
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "plain" | "good" | "warn";
}) {
  return (
    <div className={`rl-tile rl-tile-${tone}`}>
      <span className="rl-tile-label">{label}</span>
      <strong className="rl-tile-value">{value}</strong>
      <span className="rl-tile-sub">{sub}</span>
    </div>
  );
}

function DiffCard({ diff }: { diff: DraftDiff }) {
  const changed = diff.reworkedOrAdded + diff.removed;
  return (
    <article className="dev-table">
      <header>
        <Link href={`/dev/requests/${diff.runId}`}>
          <strong>{diff.redacted ? <em>words redacted</em> : diff.description}</strong>
        </Link>
        <span className={changed === 0 ? "dev-pill" : "dev-pill on"}>
          {changed === 0 ? "approved untouched" : `${changed} changed`}
        </span>
      </header>
      <p>
        {diff.drafted} drafted → {diff.approved} approved · {diff.keptVerbatim} kept verbatim,{" "}
        {diff.reworkedOrAdded} reworded or added, {diff.removed} removed
        {diff.secondPass ? " · second triage pass ran" : ""}
      </p>
      {diff.lines ? (
        <ul className="rl-diff">
          {diff.lines.map((line, i) => (
            <li className={`rl-diff-${line.tag}`} key={`${line.tag}-${i}`}>
              <span className="rl-diff-mark">
                {line.tag === "removed" ? "−" : line.tag === "new" ? "+" : "="}
              </span>
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
