import { SignInButton, SignUpButton } from "@clerk/nextjs";
import Link from "next/link";
import type { ReactNode } from "react";

import type { PublicAccountEntryPlacement } from "@/features/analytics/public-analytics-client";

export type ProductAccount = Readonly<{
  provider: "clerk" | "demo";
  displayName: string | null;
}>;

type Props = Readonly<{
  account: ProductAccount;
  intent: "sign-in" | "create-account";
  placement?: PublicAccountEntryPlacement;
  className: string | undefined;
  children: ReactNode;
}>;

// The unchanged root ClerkProvider supplies SDK context and legal appearance.
export function ProductAccountAction({
  account,
  intent,
  placement = "navigation",
  className,
  children,
}: Props) {
  const chatPath = "/private";
  const analyticsAction = intent === "sign-in" ? "sign_in" : "sign_up";
  const analyticsAttributes =
    account.provider === "clerk" && !account.displayName
      ? {
          "data-public-analytics-action": analyticsAction,
          "data-public-analytics-placement": placement,
        }
      : {};
  if (account.provider === "demo" || account.displayName) {
    return (
      <Link
        {...analyticsAttributes}
        className={className}
        href={
          account.provider === "demo"
            ? `/local/session?intent=${intent}&next=private`
            : chatPath
        }
      >
        {children}
      </Link>
    );
  }
  const button = (
    <button {...analyticsAttributes} className={className} type="button">
      {children}
    </button>
  );
  return intent === "sign-in" ? (
    <SignInButton
      forceRedirectUrl={chatPath}
      signUpForceRedirectUrl={chatPath}
      mode="modal"
    >
      {button}
    </SignInButton>
  ) : (
    <SignUpButton
      forceRedirectUrl={chatPath}
      signInForceRedirectUrl={chatPath}
      mode="modal"
    >
      {button}
    </SignUpButton>
  );
}
