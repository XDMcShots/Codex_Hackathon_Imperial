import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { canSimulatePersonalReply } from "@/features/avatar-playback/personal-simulation-access";
import { hasCurrentPersonalSimulationReply } from "@/server/domain/private/private-avatar-simulation";
import { errorResponse, privateNoStore } from "@/server/http/api-envelope";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const selection = z.object({
  threadId: z.uuid(),
  threadVersion: z.coerce.number().int().positive(),
  segmentId: z.uuid(),
  messageId: z.uuid(),
  messageVersion: z.coerce.number().int().positive(),
});

export async function GET(
  request: NextRequest,
  context: Readonly<{ params: Promise<Readonly<{ threadId: string }>> }>,
) {
  const availability = (available: boolean) =>
    privateNoStore(new NextResponse(null, { status: available ? 204 : 404 }));

  if (!process.env.PERSONAL_CHAT_AVATAR_SIMULATION_PRINCIPAL_ID)
    return availability(false);

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (!canSimulatePersonalReply(request.headers, principal))
      return availability(false);
    assertExpectedPrincipal(request, principal.id);

    const query = request.nextUrl.searchParams;
    const parsed = selection.safeParse({
      threadId: (await context.params).threadId,
      threadVersion: query.get("threadVersion"),
      segmentId: query.get("segmentId"),
      messageId: query.get("messageId"),
      messageVersion: query.get("messageVersion"),
    });
    if (!parsed.success) return availability(false);

    return availability(
      await hasCurrentPersonalSimulationReply({
        principalId: principal.id,
        ...parsed.data,
      }),
    );
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}
