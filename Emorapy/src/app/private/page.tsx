import { cookies, headers } from "next/headers";
import type { Viewport } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { productName } from "@/features/mental-support/brand";
import { MentalSupportIdentity } from "@/features/mental-support/identity";
import {
  canPlayPersonalAvatar,
  canRunLocalOpenAIPersonalTurn,
  canSimulatePersonalReply,
} from "@/features/avatar-playback/personal-simulation-access";
import supportStyles from "@/features/mental-support/mental-support.module.css";
import { PrivateChat } from "@/features/private-conversation/private-chat";
import { canDictatePrivateDraft } from "@/features/private-conversation/private-dictation-access";
import {
  PrivateConversationFreshnessGuard,
  PrivateConversationWorkspace,
} from "@/features/chats/conversation-workspace";
import styles from "@/features/private-conversation/private-conversation.module.css";
import { ClerkLogoutButton } from "@/features/session/clerk-logout-button";
import { LogoutButton } from "@/features/session/logout-button";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { readPrivateEntry } from "@/server/domain/navigation/private-entry";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import { ApplicationError } from "@/shared/contracts/application-error";
import { getModelProcessingProvider } from "@/server/runtime/model-runtime";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { interactiveWidget: "resizes-content" };
export const metadata = {
  title: `Chat Room | ${productName}`,
  description: "Your personal Chat Room.",
};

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

  const requestHeaders = await headers();
  const dictationEnabled = canDictatePrivateDraft(requestHeaders, principal);
  const personalAvatarMode = canPlayPersonalAvatar(requestHeaders, principal)
    ? canRunLocalOpenAIPersonalTurn(requestHeaders, principal)
      ? "live-openai"
      : "live"
    : canSimulatePersonalReply(requestHeaders, principal)
      ? "simulation"
      : undefined;
  const runtime = getPrivateConversationRuntime();
  const service = runtime.service;
  const [privatePage, companion] = await Promise.all([
    service.listThreadPages(principal.id, "all"),
    getSupportWorkspace(principal)
      .readCompanion()
      .catch((error: unknown) => {
        if (
          error instanceof ApplicationError &&
          error.code === "retryable_failure"
        )
          return { pet: null };
        throw error;
      }),
  ]);
  const environment = getAuthEnvironment();
  const selection = (await searchParams)?.thread;
  let entry;
  try {
    entry = await readPrivateEntry(
      service,
      principal.id,
      privatePage,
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
        className={`${supportStyles.theme} ${styles.personalShell}`}
      >
        <PrivateConversationFreshnessGuard expectedPrincipalId={principal.id} />
        <header className={supportStyles.chatHeader}>
          <MentalSupportIdentity />
          <div className={supportStyles.chatHeaderActions}>
            <Link
              className={supportStyles.dashboardLink}
              href="/dashboard"
              prefetch={false}
            >
              Dashboard
            </Link>
            {principal.authProvider === "clerk" &&
            environment.provider === "clerk" ? (
              <ClerkLogoutButton publishableKey={environment.publishableKey} />
            ) : (
              <LogoutButton />
            )}
          </div>
        </header>
        <div className={styles.personalLayout}>
          <PrivateChat
            key={`${principal.id}:${entry.thread?.id ?? "empty"}`}
            personal
            companionPet={companion.pet ?? "cat"}
            principal={{ id: principal.id, displayName: principal.displayName }}
            initialThread={entry.thread}
            initialThreadList={entry.page}
            modelProvider={getModelProcessingProvider()}
            dictationEnabled={dictationEnabled}
            inlineSupportModules={runtime.ecrDescriptor !== undefined}
            {...(personalAvatarMode ? { personalAvatarMode } : {})}
            canStopPrivateRun={
              typeof runtime.stopPrivateConversationRun === "function"
            }
          />
        </div>
      </main>
    </PrivateConversationWorkspace>
  );
}
