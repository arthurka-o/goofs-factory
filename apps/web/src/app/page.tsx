import type { ReactNode } from "react";
import { eq } from "drizzle-orm";
import { goofDefinitions, goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { devPagesEnabled } from "@/lib/dev";
import { getSession } from "@/lib/auth";
import { dailyStreamerUsage, streamerUsage } from "@/lib/usage";
import { assetUsage, listAssets } from "@/lib/assets";
import { fetchCreateContext } from "@/lib/runtime";
import { SignIn } from "./SignIn";
import { DashboardShell, type SectionId } from "./_home/DashboardShell";
import { NewGoofBox } from "./_home/NewGoofBox";
import { YourGoofs } from "./_home/YourGoofs";
import { UsagePanel } from "./_home/UsagePanel";
import { LibraryView } from "./_home/LibraryView";
import { AssetLibraryView } from "./_home/AssetLibraryView";
import { SettingsView } from "./_home/SettingsView";

/**
 * The streamer's home. Logged out it is only a sign-in; logged in it is the dashboard app
 * shell — a functional top bar, a nav rail, and one section at a time on the right.
 *
 * Real where the data is (goofs, raw usage, Twitch identity); mocked and labelled where it is
 * not (goof-token balance, library, settings).
 */
export const dynamic = "force-dynamic";

const FALLBACK_PLACEHOLDER =
  "Every 10 messages in chat, one is picked at random and read out loud on stream.";

const SECTIONS: SectionId[] = ["make", "goofs", "usage", "assets", "library", "settings"];

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ s?: string }>;
}) {
  const session = await getSession();
  if (!session) return <SignIn />;

  const { s } = await searchParams;
  const initialSection: SectionId = SECTIONS.includes(s as SectionId)
    ? (s as SectionId)
    : "make";

  const { streamer } = session;
  const name = streamer.twitchDisplayName ?? streamer.twitchLogin ?? "signed in";

  const goofs = db
    .select({
      id: goofInstances.id,
      running: goofInstances.running,
      version: goofInstances.pinnedVersion,
      overlayToken: goofInstances.overlayToken,
      name: goofDefinitions.name,
      description: goofDefinitions.description,
    })
    .from(goofInstances)
    .innerJoin(goofDefinitions, eq(goofInstances.goofDefinitionId, goofDefinitions.id))
    .where(eq(goofInstances.streamerId, session.streamerId))
    .all();

  const usage = streamerUsage(session.streamerId);
  const daily = dailyStreamerUsage(session.streamerId);
  const asset = assetUsage(session.streamerId);

  // The builder placeholder lives in the runtime (it is the worked example the model is taught
  // from). If the runtime is down the dashboard still renders — the builder screen handles that.
  const context = await fetchCreateContext().catch(() => null);
  const placeholder = context?.placeholder ?? FALLBACK_PLACEHOLDER;

  const sections: Record<SectionId, ReactNode> = {
    make: <NewGoofBox placeholder={placeholder} />,
    goofs: <YourGoofs goofs={goofs} siteUrl={env.siteUrl} />,
    usage: (
      <UsagePanel
        usage={usage}
        daily={daily}
        assetBytes={asset.bytes}
        goofCount={goofs.length}
      />
    ),
    assets: (
      <AssetLibraryView
        assets={listAssets(session.streamerId)}
        usage={assetUsage(session.streamerId)}
      />
    ),
    library: <LibraryView />,
    settings: <SettingsView displayName={name} login={streamer.twitchLogin} />,
  };

  return (
    <DashboardShell
      account={{ name, login: streamer.twitchLogin, avatar: streamer.twitchProfileImageUrl }}
      goofCount={goofs.length}
      devPages={devPagesEnabled}
      sections={sections}
      initialSection={initialSection}
    />
  );
}