import Link from "next/link";

/**
 * The overlay layout paints the page transparent, so this page brings its own background: text
 * on a transparent canvas over gameplay would be unreadable.
 */
export default function OverlayNotFound() {
  return (
    <main className="overlay-notfound">
      <h1>This overlay link does not work.</h1>
      <p className="muted">
        The goof was deleted, or the link was copied with a part missing.
      </p>
      <Link href="/" className="overlay-notfound-link">
        Open the factory
      </Link>
    </main>
  );
}
