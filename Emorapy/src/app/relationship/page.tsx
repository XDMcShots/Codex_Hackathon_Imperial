import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { RelationshipPanel } from "@/features/relationship/relationship-panel";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import styles from "@/features/relationship/relationship.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getRelationshipOverview } from "@/server/domain/relationship/relationship-overview";

export const dynamic = "force-dynamic";

export default async function RelationshipPage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );

  if (!principal) {
    redirect("/start");
  }

  const authEnvironment = getAuthEnvironment();
  const overview = await getRelationshipOverview(principal.id);
  const currentDate = new Date();
  const defaultExpiry = new Date(currentDate);
  defaultExpiry.setUTCDate(defaultExpiry.getUTCDate() + 7);

  return (
    <ConversationWorkspace key={principal.id}>
      <main id="main-content" className={styles.shell}>
        <AuthenticatedHeader
          audience="Visible to both participants"
          authProvider={principal.authProvider}
          clerkPublishableKey={
            authEnvironment.provider === "clerk"
              ? authEnvironment.publishableKey
              : null
          }
          current="relationship"
          displayName={principal.displayName}
        />
        <RelationshipPanel
          currentUserId={principal.id}
          initialProposal={overview.proposal}
          initialLifecycle={overview.lifecycle}
          candidate={overview.candidate}
          connectionCode={principal.connectionCode}
          minimumExpiresOn={currentDate.toISOString().slice(0, 10)}
          defaultExpiresOn={defaultExpiry.toISOString().slice(0, 10)}
        />
      </main>
    </ConversationWorkspace>
  );
}
