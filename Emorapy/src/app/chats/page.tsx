import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { ConversationList } from "@/features/chats/conversation-list";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import styles from "@/features/chats/chats.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { scheduleServerProductPageAnalytics } from "@/server/analytics/analytics-runtime";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getConversationOverview } from "@/server/domain/navigation/conversation-overview";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ChatsPage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const environment = getAuthEnvironment();
  const index = await getConversationOverview(principal.id);
  if (!index.privateUnavailable && !index.sharedUnavailable) {
    scheduleServerProductPageAnalytics({
      pageCategory: "conversation_index",
      headers: await headers(),
    });
  }
  return (
    <ConversationWorkspace key={principal.id}>
      <main id="main-content" className={styles.page}>
        <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
        <AuthenticatedHeader
          current="chats"
          displayName={principal.displayName}
          authProvider={principal.authProvider}
          clerkPublishableKey={
            environment.provider === "clerk" ? environment.publishableKey : null
          }
        />
        <section className={styles.intro}>
          <h1>Your conversations</h1>
        </section>
        <div className={styles.fullList}>
          <ConversationList index={index} actorUserId={principal.id} />
        </div>
      </main>
    </ConversationWorkspace>
  );
}
