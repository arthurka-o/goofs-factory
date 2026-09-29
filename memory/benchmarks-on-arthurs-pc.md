# Arthur is fine with benchmarks on his PC — head him up first

Said 2026-09-29, after I ran an uncapped `node --test` on the live machine to measure
concurrency and it took 15 of 16 cores. His stream's audio glitched. The correction was not
"don't benchmark" — it was "announce it, then ask afterwards whether it lagged."

**How to apply:** a measurement that deliberately loads the machine is fine and sometimes the
only way to answer the question. Run it, but say what you are about to do and roughly how
hard it will hit first, and **ask how it landed while the result is still fresh** — whether
the box coped is itself a data point, and it is one I cannot read from a load average.

What I got wrong was running it *silently*, in the middle of a stream, and treating the
result as the whole answer. The number I already had — the default is one process per test
file, across every core — was answerable by reading the `test` scripts.

**The useful thing I measured that day, and the thing I misdiagnosed:** I blamed cores, but
the real cause was memory. `zram` swap sat at 7.3 GB used of 15.1 GB with 8 Gi free of 30,
and audio breaks on memory pressure before video visibly stutters — a PipeWire thread stalls
on a page fault. A concurrency cap shrinks the peak; it does not prevent a swap spike,
because two concurrent `tsx` + `tsc` processes are multiple gigabytes by themselves. Check
`free -h` and `swapon --show`, not just `uptime`, when a desktop app misbehaves under load.

The cap itself stayed, in every package's `test` script and on `turbo run test` /
`typecheck`. He did not ask for it to be removed, and it is the right bound for anything that
kicks a suite off unattended — it just is not a safety guarantee, and should not be described
as one.
