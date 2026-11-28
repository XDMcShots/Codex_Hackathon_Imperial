import type { NextRequest } from "next/server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** Compatibility tombstone: old browser beacons are never processed. */
export async function POST(_request: NextRequest) {
  void _request;
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
}
