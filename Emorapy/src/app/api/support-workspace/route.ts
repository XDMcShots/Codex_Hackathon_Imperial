import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { parsePrivateConversationRuntimeEnvironment } from "@/server/config/private-conversation-runtime-environment";
import { decidePersonalChatTodo } from "@/server/domain/private/private-personal-chat-todo";
import {
  companionChangeSchema,
  memoryChangeSchema,
  memoryRefSchema,
  todoChangeSchema,
} from "@/server/domain/support-workspace/contracts";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import {
  errorResponse,
  privateNoStore,
  queryResponse,
} from "@/server/http/api-envelope";
import {
  authenticatedRoutePrincipal,
  parseAuthenticatedRequest,
} from "@/server/http/authenticated-route";
import { assertExpectedPrincipal } from "@/server/http/expected-principal";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  personalTodoDecisionSchema,
  personalTodoReplySelectionSchema,
} from "@/shared/contracts/personal-chat-todo";
import { profileChatChangeSchema } from "@/shared/contracts/profile-chat";
import { workspaceChatChangeSchema } from "@/shared/contracts/workspace-chat";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const chatTodoDecisionSchema = z.strictObject({
  reply: personalTodoReplySelectionSchema,
  decision: personalTodoDecisionSchema,
});

function personalChatAvailable() {
  try {
    return (
      parsePrivateConversationRuntimeEnvironment(process.env).mode === "ecr_v1"
    );
  } catch {
    return false;
  }
}

async function withWorkspace(
  request: NextRequest,
  operation: (
    workspace: ReturnType<typeof getSupportWorkspace>,
    query: Record<string, string>,
    principalId: string,
  ) => Promise<unknown>,
) {
  try {
    const principal = await authenticatedRoutePrincipal(request);
    assertExpectedPrincipal(request, principal.id);
    const entries = [...request.nextUrl.searchParams];
    const query = Object.fromEntries(entries);
    if (Object.keys(query).length !== entries.length)
      throw new ApplicationError("invalid_request");
    const data = await operation(
      getSupportWorkspace(principal),
      query,
      principal.id,
    );
    return privateNoStore(queryResponse(data));
  } catch (error) {
    return privateNoStore(errorResponse(error, randomUUID()));
  }
}

export async function GET(request: NextRequest) {
  return withWorkspace(request, async (workspace, { view, ...target }) => {
    if (view === "document") {
      const result = memoryRefSchema.safeParse(target);
      if (!result.success) throw new ApplicationError("invalid_request");
      return workspace.readMemory(result.data);
    }
    if (Object.keys(target).length === 0) {
      if (view === "companion") return workspace.readCompanion();
      if (view === "profile-chat") {
        return {
          ...(await workspace.readProfileChatPermission()),
          chatAvailable: personalChatAvailable(),
        };
      }
      if (view === "workspace-chat") {
        return {
          ...(await workspace.readWorkspaceChatPermission()),
          chatAvailable: personalChatAvailable(),
        };
      }
      if (view === "todo") return workspace.readTodo();
      if (view === "catalog") return workspace.listMemory();
    }
    throw new ApplicationError("invalid_request");
  });
}

export async function POST(request: NextRequest) {
  return withWorkspace(request, async (workspace, query, principalId) => {
    const { view, ...target } = query;
    const origin = request.headers.get("origin");
    if (
      (origin && origin !== request.nextUrl.origin) ||
      request.headers.get("sec-fetch-site") === "cross-site"
    ) {
      throw new ApplicationError("forbidden");
    }
    if (Object.keys(target).length === 0) {
      if (view === "companion")
        return workspace.changeCompanion(
          await parseAuthenticatedRequest(request, companionChangeSchema),
        );
      if (view === "todo")
        return workspace.changeTodo(
          await parseAuthenticatedRequest(request, todoChangeSchema),
        );
      if (view === "chat-todo") {
        if (!personalChatAvailable()) throw new ApplicationError("not_found");
        const { reply, decision } = await parseAuthenticatedRequest(
          request,
          chatTodoDecisionSchema,
        );
        return decidePersonalChatTodo(principalId, reply, decision);
      }
      if (view === "document")
        return workspace.changeMemory(
          await parseAuthenticatedRequest(request, memoryChangeSchema),
        );
      if (view === "profile-chat") {
        const change = await parseAuthenticatedRequest(
          request,
          profileChatChangeSchema,
        );
        const chatAvailable = personalChatAvailable();
        if (change.operation === "allow" && !chatAvailable) {
          throw new ApplicationError("forbidden");
        }
        return {
          ...(await workspace.changeProfileChatPermission(change)),
          chatAvailable,
        };
      }
      if (view === "workspace-chat") {
        const change = await parseAuthenticatedRequest(
          request,
          workspaceChatChangeSchema,
        );
        const chatAvailable = personalChatAvailable();
        if (change.operation === "allow" && !chatAvailable) {
          throw new ApplicationError("forbidden");
        }
        return {
          ...(await workspace.changeWorkspaceChatPermission(change)),
          chatAvailable,
        };
      }
    }
    throw new ApplicationError("invalid_request");
  });
}
