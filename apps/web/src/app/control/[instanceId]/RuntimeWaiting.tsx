"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-renders the panel until the runtime answers again.
 *
 * The runtime goes away routinely in development — `tsx watch` restarts it on every edit to
 * `apps/runtime/src`, and generated code runs unsandboxed in that same process, so a bad goof
 * can take it down. Both come back within seconds. What used to happen is that whoever was
 * looking at the panel during those seconds got a dead end that stayed dead after the runtime
 * had recovered, because a server component fetches once.
 *
 * Landing here straight off a generation is the case that made it worth fixing: the streamer
 * is redirected the instant the goof is stored, which is the moment most likely to coincide
 * with the runtime being busy or restarting.
 */
export function RuntimeWaiting() {
  const router = useRouter();
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds((s) => s + 2);
      router.refresh();
    }, 2000);
    return () => clearInterval(timer);
  }, [router]);

  return (
    <p className="muted">
      Retrying… {seconds > 0 ? `${seconds}s` : ""}
    </p>
  );
}
