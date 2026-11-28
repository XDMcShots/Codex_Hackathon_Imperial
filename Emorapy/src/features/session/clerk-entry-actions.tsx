import {
  ClerkProvider,
  SignInButton,
  SignUpButton,
  UserButton,
} from "@clerk/nextjs";
import Link from "next/link";

import { clerkAppearance } from "./clerk-appearance";
import styles from "./session.module.css";

type Props = Readonly<{
  displayName: string | null;
  publishableKey: string;
}>;

export function ClerkEntryActions({ displayName, publishableKey }: Props) {
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
      <div
        className={styles.entryChooser}
        aria-labelledby="account-access-title"
      >
        <div className={styles.entryIntro}>
          <p className={styles.chooserLabel} id="account-access-title">
            Welcome to EMORAPY
          </p>
          <p className={styles.chooserHint}>
            Sign in to continue, or create an account to begin privately.
          </p>
        </div>
        {displayName ? (
          <>
            <div className={styles.entryCurrentSession} role="status">
              <strong>Signed in as {displayName}</strong>
              <span>One account resolves to one EMORAPY participant.</span>
            </div>
            <div className={styles.entryActions}>
              <Link
                aria-describedby="account-access-boundary"
                className={`${styles.entryButton} ${styles.entryButtonPrimary}`}
                href="/home"
              >
                <span>Continue to your conversations</span>
                <span aria-hidden="true" className={styles.entryButtonHint}>
                  Resume privately
                </span>
              </Link>
              <UserButton />
            </div>
          </>
        ) : (
          <div className={styles.entryActions}>
            <SignInButton
              forceRedirectUrl="/home"
              signUpForceRedirectUrl="/home"
              mode="modal"
            >
              <button
                aria-describedby="account-access-boundary"
                className={`${styles.entryButton} ${styles.entryButtonPrimary}`}
                type="button"
              >
                <span>Sign in</span>
                <span aria-hidden="true" className={styles.entryButtonHint}>
                  Existing account
                </span>
              </button>
            </SignInButton>
            <SignUpButton
              forceRedirectUrl="/home"
              signInForceRedirectUrl="/home"
              mode="modal"
            >
              <button
                aria-describedby="account-access-boundary"
                className={`${styles.entryButton} ${styles.entryButtonSecondary}`}
                type="button"
              >
                <span>Create account</span>
                <span aria-hidden="true" className={styles.entryButtonHint}>
                  Begin privately
                </span>
              </button>
            </SignUpButton>
          </div>
        )}
        <p className={styles.entryBoundary} id="account-access-boundary">
          Authentication identifies your account; it never creates shared access
          or relationship authority by itself.
        </p>
        <p className={styles.entryBoundary}>
          Early access: AI can make mistakes. Relevant content is processed by
          OpenAI. Not therapy or emergency support.{" "}
          <Link href="/terms">Terms of Use</Link>
          {" · "}
          <Link href="/privacy">Privacy, data requests and support</Link>
        </p>
      </div>
    </ClerkProvider>
  );
}
