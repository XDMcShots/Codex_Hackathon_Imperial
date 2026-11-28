import { cookies } from "next/headers";
import Link from "next/link";

import { ProductAccountAction } from "@/features/brand/product-account-action";
import { MentalSupportAccountShell } from "@/features/mental-support/identity";
import styles from "@/features/mental-support/mental-support.module.css";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sign in | Mental Support",
  description: "Sign in to your personal Chat Room.",
  alternates: { canonical: "/start" },
};

export default async function ProductEntryPage() {
  const authEnvironment = getAuthEnvironment();
  if (authEnvironment.provider === "disabled") {
    return (
      <MentalSupportAccountShell>
        <h1>Sign in unavailable</h1>
        <p>Account access is unavailable on this deployment.</p>
      </MentalSupportAccountShell>
    );
  }
  const cookieStore = await cookies();
  const currentPrincipal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  const account = {
    provider: authEnvironment.provider,
    displayName:
      authEnvironment.provider === "clerk"
        ? (currentPrincipal?.displayName ?? null)
        : null,
  };

  return (
    <MentalSupportAccountShell>
      <h1>{currentPrincipal ? "Open your Chat Room" : "Sign in"}</h1>
      <p>
        {currentPrincipal
          ? `Signed in as ${currentPrincipal.displayName}.`
          : account.provider === "demo"
            ? "Try the Chat Room with a demo account."
            : "Continue to your personal Chat Room."}
      </p>
      <div className={styles.accountActions}>
        {currentPrincipal && account.provider === "demo" ? (
          <Link href="/private" className={styles.primary}>
            Continue to chat
          </Link>
        ) : (
          <ProductAccountAction
            account={account}
            intent="sign-in"
            placement="hero"
            className={styles.primary}
          >
            {currentPrincipal
              ? "Continue to chat"
              : account.provider === "demo"
                ? "Try the demo"
                : "Sign in"}
          </ProductAccountAction>
        )}
        {!currentPrincipal && account.provider === "clerk" ? (
          <ProductAccountAction
            account={account}
            intent="create-account"
            placement="hero"
            className={styles.secondary}
          >
            Create account
          </ProductAccountAction>
        ) : null}
      </div>
    </MentalSupportAccountShell>
  );
}
