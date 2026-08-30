import "server-only";

/**
 * The gate for `/dev` — the plumbing pages.
 *
 * Those pages describe internal seams, name env vars and quote source, so they are not a
 * thing to ship to a streamer. Off in production unless explicitly turned on. There is a
 * session layer now (`@/lib/auth`), but no notion of an *admin* streamer to gate these on —
 * so this stays an environment flag until there is, and a flag that fails closed is the
 * honest interim gate.
 *
 * `ENABLE_DEV_PAGES` exists so a deployed box can be inspected on purpose; it is opt-in per
 * environment, never a default.
 */
export const devPagesEnabled =
  process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_PAGES === "1";
