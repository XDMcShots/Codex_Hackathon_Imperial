import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import {
  scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure,
} from "@/server/analytics/analytics-runtime";
import { canRunLocalOpenAIPersonalTurn } from "@/features/avatar-playback/personal-simulation-access";
import {
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import {
  privateReadPageQuerySchema,
  runPrivateConversationRequestSchema,
} from "@/server/domain/private/private-conversation-request-schemas";
import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import {
  commandResponse,
  errorResponse,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedIdempotencyKey,
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = Readonly<{
  params: Promise<Readonly<{ threadId: string }>>;
}>;

function requestedFixture(request: NextRequest, appEnvironment: string) {
  const requested = request.headers.get("X-Emorapy-Fake-Outcome");

  if (!requested) {
    return "success" as const;
  }

  if (
    (appEnvironment !== "test" && appEnvironment !== "local") ||
    !fakeModelFixtureIds.includes(requested as FakeModelFixtureId)
  ) {
    throw new ApplicationError("invalid_request");
  }

  return requested as FakeModelFixtureId;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { threadId } = await context.params;
    if (
      [...request.nextUrl.searchParams.keys()].some(
        (key) => key !== "cursor",
      ) ||
      request.nextUrl.searchParams.getAll("cursor").length > 1
    ) {
      throw new ApplicationError("invalid_request");
    }
    const query = privateReadPageQuerySchema.safeParse({
      cursor: request.nextUrl.searchParams.get("cursor") ?? undefined,
    });
    if (!query.success) throw new ApplicationError("invalid_request");
    const result =
      await getPrivateConversationRuntime().service.getRunHistoryPage(
        principal.id,
        threadId,
        query.data.cursor,
      );
    return queryResponse(result);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const requestId = randomUUID();
  let analyticsPrincipalId: string | undefined;

  try {
    const principal = await authenticatedRoutePrincipal(request);
    if (request.headers.has("X-Emorapy-Expected-Principal")) {
      assertExpectedPrincipal(request, principal.id);
    }
    const { threadId } = await context.params;
    const body = await parseAuthenticatedRequest(
      request,
      runPrivateConversationRequestSchema,
    );
    const liveOpenAI = process.env.EMORAPY_PRIVATE_OPENAI_LIVE === "1";
    const runLocalOpenAI = (
      globalThis as typeof globalThis & {
        mentalSupportRunLocalOpenAI?: <T>(
          sourceMessageId: string,
          run: () => Promise<T>,
        ) => Promise<T>;
      }
    ).mentalSupportRunLocalOpenAI;
    if (
      liveOpenAI &&
      (!runLocalOpenAI ||
        !canRunLocalOpenAIPersonalTurn(request.headers, principal) ||
        body.taskId !== "AI-PRI-CONVERSE-001" ||
        request.headers.has("X-Emorapy-Fake-Outcome"))
    ) {
      throw new ApplicationError("not_found");
    }
    const runtime = getPrivateConversationRuntime();
    const run =
      body.taskId === "AI-PRI-REFLECT-001"
        ? runtime.service.runPrivateReflection
        : runtime.service.runPrivateConversation;
    const fixture = requestedFixture(request, runtime.environment.APP_ENV);
    const idempotencyKey = authenticatedIdempotencyKey(request);
    analyticsPrincipalId = principal.id;
    let result: Awaited<ReturnType<typeof run>>;
    try {
      const execute = () =>
        run(
          principal.id,
          threadId,
          body.sourceMessageId,
          fixture,
          idempotencyKey,
        );
      result =
        liveOpenAI && runLocalOpenAI
          ? await runLocalOpenAI(body.sourceMessageId, execute)
          : await execute();
    } catch (error) {
      if (body.taskId === "AI-PRI-CONVERSE-001")
        scheduleProductAnalyticsFailure({
          principalId: analyticsPrincipalId,
          operation: "private_ai_run",
          surface: "private",
          sourceKey: requestId,
          error,
          capabilityState: "available",
        });
      throw error;
    }
    const latestRun = result.latestRun;
    const completedAt =
      latestRun && "completedAt" in latestRun
        ? latestRun.completedAt
        : undefined;
    if (
      body.taskId === "AI-PRI-CONVERSE-001" &&
      latestRun?.taskId === "AI-PRI-CONVERSE-001" &&
      latestRun.id === result.runId &&
      latestRun.status === "validated" &&
      typeof completedAt === "string"
    ) {
      scheduleAccountAnalytics({
        principalId: principal.id,
        event: "ai_reply_published",
        properties: {
          surface: "private",
          latencyBucket: "unknown",
          capabilityState: "available",
        },
        occurredAt: completedAt,
        sourceKey: result.runId,
        sourceOutcome:
          result.idempotencyStatus === "replayed" ? "replayed" : "committed",
      });
    }
    const { idempotencyStatus, runId, ...thread } = result;

    return commandResponse(thread, {
      operationId: runId,
      commandType:
        body.taskId === "AI-PRI-REFLECT-001"
          ? "private_reflection.run"
          : "private_conversation.run",
      targetId: thread.id,
      resultingVersion: thread.version,
      idempotencyStatus,
      committedAt: new Date().toISOString(),
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
