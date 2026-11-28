import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  mintAnamAvatarToken,
  requestHasBody,
} from "@/features/avatar-playback/anam-session-token";
import { canPlayInterviewVoice } from "@/features/avatar-playback/interview-voice-access";
import {
  personalAvatarAvatarId,
  personalAvatarVoiceId,
} from "@/features/avatar-playback/personal-avatar-fixture";

import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createInterviewHarness } from "@/server/domain/private/interview/personal-interview-harness";
import {
  interviewSyntheticFetch,
  localInterviewAccess,
  localInterviewAccessForPrincipal,
} from "@/server/domain/private/interview/personal-interview-policy";
import { createInterviewService } from "@/server/domain/private/interview/personal-interview-service";
import {
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedRouteSession,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  interviewCommandSchema,
  interviewQuestionLimit,
} from "@/shared/contracts/personal-interview";

export const runtime = "nodejs";

let service: ReturnType<typeof createInterviewService> | undefined;

export async function POST(request: NextRequest) {
  try {
    if (!localInterviewAccess()) throw new ApplicationError("not_found");
    const origin = request.headers.get("origin");
    if (
      (origin && origin !== request.nextUrl.origin) ||
      request.headers.get("sec-fetch-site") === "cross-site"
    ) {
      throw new ApplicationError("forbidden");
    }

    const session = await authenticatedRouteSession(request);
    assertExpectedPrincipal(request, session.principal.id);
    const access = localInterviewAccessForPrincipal(
      request.headers,
      session.principal,
    );
    if (!access) throw new ApplicationError("not_found");

    const input = await parseAuthenticatedRequest(
      request,
      interviewCommandSchema,
    );
    const runLocalOpenAI = (
      globalThis as typeof globalThis & {
        mentalSupportRunLocalOpenAI?: <T>(
          sourceMessageId: string,
          run: () => Promise<T>,
        ) => Promise<T>;
      }
    ).mentalSupportRunLocalOpenAI;
    if (access.mode === "openai" && typeof runLocalOpenAI !== "function")
      throw new ApplicationError("model_unavailable");

    if (!service) {
      const fetch =
        access.mode === "openai"
          ? globalThis.fetch
          : (Reflect.get(globalThis, interviewSyntheticFetch) as unknown);
      if (typeof fetch !== "function")
        throw new ApplicationError("model_unavailable");
      const runTurn = createInterviewHarness({
        database: getDatabaseConnection().database,
        fixtureNamespace:
          getApplicationRuntimeEnvironment().DEMO_FIXTURE_NAMESPACE,
        environment: process.env,
        fetch: fetch as typeof globalThis.fetch,
      });
      service = createInterviewService({ runTurn });
    }
    const interview = service;
    const execute = () => interview(session, input);
    const result =
      access.mode === "openai" && runLocalOpenAI
        ? await runLocalOpenAI(input.requestId, execute)
        : await execute();
    return privateNoStore(queryResponse(result));
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}

const voiceSelection = z.strictObject({
  sessionId: z.uuidv4(),
  version: z.coerce.number().int().positive(),
  questionNumber: z.coerce.number().int().min(1).max(interviewQuestionLimit),
});

async function voice(request: NextRequest) {
  const status = (code: number) =>
    privateNoStore(new NextResponse(null, { status: code }));
  try {
    if (process.env.EMORAPY_INTERVIEW_ANAM_VOICE !== "1") return status(404);
    const apiKey = process.env.ANAM_AVATAR_PLAYBACK_DEV_API_KEY;
    if (!apiKey) return status(404);
    if (
      request.headers.get("origin") !== process.env.APP_BASE_URL ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      (await requestHasBody(request))
    )
      return status(403);

    const session = await authenticatedRouteSession(request);
    assertExpectedPrincipal(request, session.principal.id);
    if (
      !canPlayInterviewVoice(request.headers, session.principal) ||
      !localInterviewAccessForPrincipal(request.headers, session.principal)
    )
      return status(404);

    const query = request.nextUrl.searchParams;
    const selection = voiceSelection.safeParse(Object.fromEntries(query));
    if (query.size !== 3 || !selection.success) return status(404);
    const question = service?.readVoiceQuestion(session, selection.data);
    if (!question || request.signal.aborted) return status(404);
    const existing = question.voiceAttempt;
    if (request.method === "PATCH") {
      if (
        !existing ||
        existing.id !== request.headers.get("X-Emorapy-Avatar-Attempt") ||
        existing.claimed ||
        existing.expiresAt <= Date.now()
      )
        return status(404);
      existing.claimed = true;
      return privateNoStore(NextResponse.json({ text: question.ask.question }));
    }

    if (existing) return status(429);
    const attempt = { id: randomUUID(), expiresAt: 0, claimed: false };
    question.voiceAttempt = attempt;
    const sessionToken = await mintAnamAvatarToken(
      {
        apiKey,
        avatarId: personalAvatarAvatarId,
        voiceId: personalAvatarVoiceId,
      },
      `mental-support-interview-voice-${attempt.id}`,
      request.signal,
    );
    if (!sessionToken) return status(502);
    if (
      request.signal.aborted ||
      service?.readVoiceQuestion(session, selection.data) !== question
    )
      return status(404);
    attempt.expiresAt = Date.now() + 30_000;
    return privateNoStore(
      NextResponse.json({ sessionToken, attemptId: attempt.id }),
    );
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}

export { voice as PUT, voice as PATCH };
