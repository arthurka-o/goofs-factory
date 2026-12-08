"use client";

/** The page the app shows when a render throws: what happened, and a way out. */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="errorpage">
      <h1>Something broke on this page.</h1>
      <p className="muted">
        The rest of the factory is still up. Trying again usually clears it.
      </p>
      {error.digest ? <p className="muted errorpage-digest">Reference: {error.digest}</p> : null}
      <div className="errorpage-actions">
        <button type="button" className="primary" onClick={reset}>
          Try again
        </button>
        <a className="btn-quiet" href="/">
          Back to your goofs
        </a>
      </div>
    </main>
  );
}
