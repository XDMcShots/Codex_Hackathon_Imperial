import { cookies } from "next/headers";
import type { Viewport } from "next";
import { notFound, redirect } from "next/navigation";

import { PrivateChat } from "@/features/private-conversation/private-chat";
import {
  PrivateConversationFreshnessGuard,
  PrivateConversationWorkspace,
} from "@/features/chats/conversation-workspace";
import styles from "@/features/private-conversation/private-conversation.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getConversationOverview } from "@/server/domain/navigation/conversation-overview";
import { readPrivateEntry } from "@/server/domain/navigation/private-entry";
import { ApplicationError } from "@/shared/contracts/application-error";
import { getModelProcessingProvider } from "@/server/runtime/model-runtime";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default async function PrivateConversationPage({
  searchParams,
}: Readonly<{
  searchParams?: Promise<
    Readonly<Record<string, string | string[] | undefined>>
  >;
}>) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );

  if (!principal) redirect("/start");

  const runtime = getPrivateConversationRuntime();
  const service = runtime.service;
  const index = await getConversationOverview(principal.id);
  const environment = getAuthEnvironment();
  const selection = (await searchParams)?.thread;
  if (index.privateUnavailable) throw new ApplicationError("retryable_failure");
  let entry;
  try {
    entry = await readPrivateEntry(
      service,
      principal.id,
      index.privatePage,
      selection,
    );
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      ["not_found", "forbidden", "invalid_request"].includes(error.code)
    )
      notFound();
    throw error;
  }

  return (
    <PrivateConversationWorkspace
      key={`${principal.id}:${entry.thread?.id ?? "empty"}`}
    >
      <main
        id="main-content"
        className={`${styles.shell} ${styles.fullHeightShell}`}
      >
        <PrivateConversationFreshnessGuard expectedPrincipalId={principal.id} />
        <AuthenticatedHeader
          compactOnNarrow
          current="chats"
          displayName={principal.displayName}
          authProvider={principal.authProvider}
          clerkPublishableKey={
            environment.provider === "clerk" ? environment.publishableKey : null
          }
        />
        <PrivateChat
          key={`${principal.id}:${entry.thread?.id ?? "empty"}`}
          conversationIndex={index}
          principal={principal}
          initialThread={entry.thread}
          initialThreadList={entry.page}
          modelProvider={getModelProcessingProvider()}
          canStopPrivateRun={
            typeof runtime.stopPrivateConversationRun === "function"
          }
        />
      </main>
    </PrivateConversationWorkspace>
  );
}
