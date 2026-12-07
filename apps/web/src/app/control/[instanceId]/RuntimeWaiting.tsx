"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** The runtime may be down for seconds mid-generation: generated code runs unsandboxed in that process and `tsx watch` restarts it. */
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
