import "server-only";

/**
 * The gate for `/dev` — the plumbing pages.
 *
 * Those pages describe internal seams, name env vars and quote source, so they are not a
 * thing to ship to a streamer. Off in production unless explicitly turned on, rather than
 * behind a login, because there is no auth layer yet and a flag that fails closed is the only
 * honest gate available today.
 *
 * `ENABLE_DEV_PAGES` exists so a deployed box can be inspected on purpose; it is opt-in per
 * environment, never a default.
 */
export const devPagesEnabled =
  process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_PAGES === "1";
