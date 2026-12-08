"use client";

export interface LogLine {
  level: string;
  message: string;
  at: string;
}

export function DevPane({
  version,
  goofState,
  logs,
}: {
  version: number;
  goofState: unknown;
  logs: LogLine[];
}) {
  return (
    <>
      {/* The version is the throttle made visible: hold a control down and it climbs in steps,
          not per event. */}
      <section className="panel-sec">
        <h3>Live updates</h3>
        <p className="muted">
          State version <strong>{version}</strong> · pushed over the socket, coalesced to about
          frame rate.
        </p>
      </section>

      <section className="panel-sec">
        <h3>Log</h3>
        {logs.length === 0 ? (
          <p className="muted">Nothing logged yet.</p>
        ) : (
          <ul className="logs">
            {logs.map((line, i) => (
              <li key={`${line.at}-${i}`} className={line.level}>
                {line.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel-sec">
        <h3>Goof state · opaque to the platform</h3>
        <pre>{JSON.stringify(goofState, null, 2)}</pre>
      </section>
    </>
  );
}
