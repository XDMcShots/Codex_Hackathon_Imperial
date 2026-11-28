import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { ProductAccountAction } from "@/features/brand/product-account-action";
import { productName } from "@/features/mental-support/brand";
import { MentalSupportAccountShell } from "@/features/mental-support/identity";
import styles from "@/features/mental-support/mental-support.module.css";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";

export const dynamic = "force-dynamic";

export const metadata = {
  title: `Sign in | ${productName}`,
  description: `Sign in to your ${productName} dashboard.`,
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
  if (currentPrincipal) redirect("/dashboard");

  const account = { provider: authEnvironment.provider, displayName: null };

  return (
    <MentalSupportAccountShell>
      <h1>Sign in</h1>
      <p>
        {account.provider === "demo"
          ? `Explore ${productName} with a demo account.`
          : "Continue to your dashboard."}
      </p>
      <div className={styles.accountActions}>
        <ProductAccountAction
          account={account}
          destination="/dashboard"
          intent="sign-in"
          placement="hero"
          className={styles.primary}
        >
          {account.provider === "demo" ? "Try the demo" : "Sign in"}
        </ProductAccountAction>
        {account.provider === "clerk" ? (
          <ProductAccountAction
            account={account}
            destination="/dashboard"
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
