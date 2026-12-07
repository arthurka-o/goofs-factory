import type { ReactNode } from "react";
import { eq } from "drizzle-orm";
import { goofDefinitions, goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { getSession } from "@/lib/auth";
import { dailyStreamerUsage, streamerUsage } from "@/lib/usage";
import { assetUsage, listAssets } from "@/lib/assets";
import { fetchCreateContext } from "@/lib/runtime";
import { SignIn } from "./SignIn";
import { DashboardShell, type SectionId } from "./_home/DashboardShell";
import { MakeGoof } from "./_home/MakeGoof";
import { YourGoofs } from "./_home/YourGoofs";
import { UsagePanel } from "./_home/UsagePanel";
import { LibraryView } from "./_home/LibraryView";
import { AssetLibraryView } from "./_home/AssetLibraryView";
import { SettingsView } from "./_home/SettingsView";

/** Goof-token balance, library, and settings are mocked; goofs, raw usage, and Twitch identity are real. */
export const dynamic = "force-dynamic";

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

  // Context is null when the runtime is down; the dashboard still renders and the builder section shows the missing-context state.
  const context = await fetchCreateContext().catch(() => null);

  const sections: Record<SectionId, ReactNode> = {
    make: <MakeGoof context={context} />,
    goofs: <YourGoofs goofs={goofs} siteUrl={env.siteUrl} />,
    usage: (
      <UsagePanel
        streamerId={session.streamerId}
        usage={usage}
        daily={daily}
        assetBytes={asset.bytes}
        goofCount={goofs.length}
      />
    ),
    assets: (
      <AssetLibraryView
        assets={listAssets(session.streamerId)}
        usage={asset}
      />
    ),
    library: <LibraryView />,
    settings: <SettingsView displayName={name} login={streamer.twitchLogin} />,
  };

  return (
    <DashboardShell
      account={{ name, login: streamer.twitchLogin, avatar: streamer.twitchProfileImageUrl }}
      goofCount={goofs.length}
      sections={sections}
      initialSection={initialSection}
    />
  );
}