import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { destroySession } from "@/lib/auth";

export async function POST(_req: NextRequest) {
  await destroySession();
  return NextResponse.redirect(`${env.siteUrl}/`, { status: 303 });
}
