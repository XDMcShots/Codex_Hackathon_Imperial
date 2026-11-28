import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  canDictatePrivateDraft,
  localPrivateDictationConfigured,
} from "@/features/private-conversation/private-dictation-access";
import {
  readPrivateDictationAudio,
  transcribeLocalPrivateAudio,
} from "@/server/ai/openai/local-private-transcription";
import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { errorResponse, privateNoStore } from "@/server/http/api-envelope";
import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  const unavailable = () => privateNoStore(new NextResponse(null, { status: 404 }));
  if (!localPrivateDictationConfigured()) return unavailable();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (!canDictatePrivateDraft(request.headers, principal)) return unavailable();
    assertExpectedPrincipal(request, principal.id);
    if (
      request.headers.get("origin") !== process.env.APP_BASE_URL ||
      request.headers.get("sec-fetch-site") !== "same-origin"
    ) {
      throw new ApplicationError("forbidden");
    }
    const requestedThread = request.headers.get("X-Emorapy-Private-Thread");
    if (requestedThread !== null) {
      const threadId = z.uuid().safeParse(requestedThread);
      if (!threadId.success) throw new ApplicationError("invalid_request");
      const thread = await getPrivateConversationRuntime().service.getThreadPage(
        principal.id,
        threadId.data,
      );
      if (thread.status !== "active") return unavailable();
    }
    const audio = await readPrivateDictationAudio(request);
    const text = await transcribeLocalPrivateAudio(audio, requestId, request.signal);
    return privateNoStore(NextResponse.json({ text, requestId }));
  } catch (error) {
    return privateNoStore(errorResponse(error, requestId));
  }
}
