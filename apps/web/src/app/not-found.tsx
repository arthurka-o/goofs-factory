import Link from "next/link";

/** The page the app shows for a URL that names nothing. */
export default function NotFound() {
  return (
    <main className="errorpage">
      <h1>There is nothing at this address.</h1>
      <p className="muted">The link may be old, or the goof may have been deleted.</p>
      <div className="errorpage-actions">
        <Link className="primary" href="/">
          Back to your goofs
        </Link>
      </div>
    </main>
  );
}
