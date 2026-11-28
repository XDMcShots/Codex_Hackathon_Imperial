import { cookies } from "next/headers";

import { ProductEntry } from "@/features/brand/product-entry";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "EMORAPY — Find the words. Choose a way forward.",
  description:
    "Begin privately, review what you share, and choose a next step under visible human choices.",
  alternates: { canonical: "/start" },
};

export default async function ProductEntryPage() {
  const authEnvironment = getAuthEnvironment();
  if (authEnvironment.provider === "disabled") {
    return (
      <main id="main-content">
        <p>Authentication is inactive for this deployment.</p>
      </main>
    );
  }
  const cookieStore = await cookies();
  const currentPrincipal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  return (
    <ProductEntry
      account={{
        provider: authEnvironment.provider,
        displayName:
          authEnvironment.provider === "clerk"
            ? (currentPrincipal?.displayName ?? null)
            : null,
      }}
    />
  );
}
