import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { PersonalContextPanel } from "@/features/personal-context/personal-context-panel";
import { PersonalContextWorkspace } from "@/features/personal-context/personal-context-workspace";
import styles from "@/features/personal-context/personal-context.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getPersonalContextRuntime } from "@/server/domain/personal-context/personal-context-runtime";
import { SharedFixedPreferencesPanel } from "@/features/personal-context/shared-fixed-preferences-panel";

export const dynamic = "force-dynamic";

export default async function PersonalContextPage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) {
    redirect("/start");
  }

  const authEnvironment = getAuthEnvironment();
  const runtime = getPersonalContextRuntime();
  const items = await runtime.service.list(principal.id);

  return (
    <PersonalContextWorkspace key={principal.id}>
      <main id="main-content" className={styles.shell}>
        <AuthenticatedHeader
          audience={`Private to ${principal.displayName}`}
          authProvider={principal.authProvider}
          clerkPublishableKey={
            authEnvironment.provider === "clerk"
              ? authEnvironment.publishableKey
              : null
          }
          current="support"
          displayName={principal.displayName}
        />
        <PersonalContextPanel initialItems={items} actorUserId={principal.id} />
        <SharedFixedPreferencesPanel actorUserId={principal.id} />
      </main>
    </PersonalContextWorkspace>
  );
}
