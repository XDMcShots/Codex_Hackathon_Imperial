import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  mintAnamAvatarToken,
  requestHasBody,
} from "@/features/avatar-playback/anam-session-token";
import {
  personalAvatarAvatarId,
  personalAvatarFixtureReply,
  personalAvatarFixtureSource,
  personalAvatarVoiceId,
} from "@/features/avatar-playback/personal-avatar-fixture";
import {
  canPlayPersonalAvatar,
  canRunLocalOpenAIPersonalTurn,
} from "@/features/avatar-playback/personal-simulation-access";
import { getDatabaseEnvironment } from "@/server/config/database-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { readCurrentPersonalReplyUsing } from "@/server/domain/private/private-current-personal-reply";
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

type Attempt = {
  id: string;
  threadVersion: number;
  messageId: string;
  messageVersion: number;
  selectionKey: string;
  receiptId: string;
  speechDeadline: number;
  speechClaimed: boolean;
};

const devProcess = globalThis as typeof globalThis & {
  mentalSupportPersonalAvatarAttempts?: Map<string, Attempt>;
};

async function handle(
  request: NextRequest,
  context: Readonly<{ params: Promise<Readonly<{ threadId: string }>> }>,
) {
  const status = (code: number) =>
    privateNoStore(new NextResponse(null, { status: code }));
  const apiKey = process.env.ANAM_AVATAR_PLAYBACK_DEV_API_KEY;
  if (!process.env.PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID || !apiKey)
    return status(404);
  const { method } = request;
  if (method !== "GET" && method !== "POST" && method !== "PATCH")
    return status(405);

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (!canPlayPersonalAvatar(request.headers, principal)) return status(404);
    assertExpectedPrincipal(request, principal.id);
    if (
      method !== "GET" &&
      (request.headers.get("origin") !== process.env.APP_BASE_URL ||
        request.headers.get("sec-fetch-site") !== "same-origin" ||
        (await requestHasBody(request)))
    ) {
      return status(403);
    }

    const query = request.nextUrl.searchParams;
    const parsed = selection.safeParse({
      threadId: (await context.params).threadId,
      threadVersion: query.get("threadVersion"),
      segmentId: query.get("segmentId"),
      messageId: query.get("messageId"),
      messageVersion: query.get("messageVersion"),
    });
    if (!parsed.success) return status(404);

    const input = { principalId: principal.id, ...parsed.data };
    const { DEMO_FIXTURE_NAMESPACE: namespace } = getDatabaseEnvironment();
    const { database } = getDatabaseConnection();
    const reply = await readCurrentPersonalReplyUsing(
      database,
      namespace,
      input,
      "avatar-live",
    );
    if (
      !reply ||
      (!canRunLocalOpenAIPersonalTurn(request.headers, principal) &&
        (reply.content !== personalAvatarFixtureReply ||
          reply.sourceContent !== personalAvatarFixtureSource))
    ) {
      return status(404);
    }

    if (method === "GET") return status(204);

    const attempts = (devProcess.mentalSupportPersonalAvatarAttempts ??= new Map());
    const threadKey = JSON.stringify([namespace, principal.id, input.threadId]);
    const selectionKey = JSON.stringify(input);
    const existing = attempts.get(threadKey);
    if (method === "PATCH") {
      if (
        !existing ||
        existing.id !== request.headers.get("X-Emorapy-Avatar-Attempt") ||
        existing.selectionKey !== selectionKey ||
        existing.receiptId !== reply.receiptId ||
        existing.speechDeadline <= Date.now() ||
        existing.speechClaimed
      ) {
        return status(404);
      }
      existing.speechClaimed = true;
      return privateNoStore(NextResponse.json({ text: reply.content }));
    }

    if (
      existing &&
      (input.threadVersion <= existing.threadVersion ||
        (input.messageId === existing.messageId &&
          input.messageVersion === existing.messageVersion))
    ) {
      return status(429);
    }
    const attempt: Attempt = {
      id: randomUUID(),
      threadVersion: input.threadVersion,
      messageId: input.messageId,
      messageVersion: input.messageVersion,
      selectionKey,
      receiptId: reply.receiptId,
      speechDeadline: 0,
      speechClaimed: false,
    };
    // Reserve synchronously before minting. The newest reservation also fences
    // any older lookup that finished after a new reply, including on reload.
    attempts.set(threadKey, attempt);
    const sessionToken = await mintAnamAvatarToken(
      {
        apiKey,
        avatarId: personalAvatarAvatarId,
        voiceId: personalAvatarVoiceId,
      },
      `mental-support-personal-avatar-${attempt.id}`,
      request.signal,
    );
    if (!sessionToken) return status(502);
    if (attempts.get(threadKey) !== attempt) return status(404);
    attempt.speechDeadline = Date.now() + 30_000;
    return privateNoStore(
      NextResponse.json({ sessionToken, attemptId: attempt.id }),
    );
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}

export { handle as GET, handle as POST, handle as PATCH };
