import Link from "next/link";

import { ClerkLogoutButton } from "@/features/session/clerk-logout-button";
import { LogoutButton } from "@/features/session/logout-button";
import { isLocalDemoUsageAvailable } from "@/shared/contracts/usage-display";

import styles from "./authenticated-header.module.css";

type Destination =
  | "home"
  | "chats"
  | "memory"
  | "repair"
  | "private"
  | "relationship"
  | "usage"
  | "support"
  | "rooms"
  | "plans";

type Props = Readonly<{
  accountUtilityCurrent?: boolean;
  audience?: string;
  back?: Readonly<{ href: string; label: string }> | undefined;
  current: Destination | null;
  displayName: string;
  authProvider: string;
  clerkPublishableKey: string | null;
  compactOnNarrow?: boolean;
  variant?: "full" | "focus";
}>;

const destinations = [
  { id: "home", label: "Home", href: "/home" },
  { id: "chats", label: "Chats", href: "/chats" },
  { id: "memory", label: "AI Memory", href: "/memory" },
  { id: "repair", label: "Repair", href: "/plans" },
] as const;

const accountDestinations = [
  { id: "relationship", label: "Relationship", href: "/relationship" },
  { id: "usage", label: "Usage", href: "/private/usage" },
  { id: "support", label: "How I want support", href: "/private/context" },
  { id: "privacy", label: "Privacy & support", href: "/privacy" },
  { id: "get-support", label: "Get support now", href: "/privacy#support" },
] as const;

// Presentation only. Pages that enforce account freshness render
// AuthenticatedPageFreshnessGuard themselves.
export function AuthenticatedHeader({
  accountUtilityCurrent = false,
  audience,
  back = { href: "/home", label: "Return home" },
  current,
  displayName,
  authProvider,
  clerkPublishableKey,
  compactOnNarrow = false,
  variant = "full",
}: Props) {
  const activeDestination = accountUtilityCurrent
    ? "memory"
    : current === "private" || current === "rooms"
      ? "chats"
      : current === "plans"
        ? "repair"
        : current;
  const signOut =
    authProvider === "clerk" && clerkPublishableKey ? (
      <ClerkLogoutButton publishableKey={clerkPublishableKey} />
    ) : (
      <LogoutButton />
    );
  const accountLinks = accountDestinations
    .filter(
      (destination) =>
        destination.id !== "usage" ||
        isLocalDemoUsageAvailable({
          appEnv: process.env.APP_ENV,
          authProvider: process.env.AUTH_PROVIDER,
          databaseTarget: process.env.DATABASE_TARGET,
        }),
    )
    .map((destination) => (
      <Link
        aria-current={current === destination.id ? "page" : undefined}
        href={destination.href}
        key={destination.id}
        prefetch={false}
      >
        {destination.label}
      </Link>
    ));
  const menu = (className?: string) => (
    <details
      className={`${styles.accountMenu}${className ? ` ${className}` : ""}`}
    >
      <summary>Menu</summary>
      <div className={styles.accountMenuLinks}>
        <nav aria-label="Primary">
          {destinations.map((destination) => (
            <Link
              aria-current={
                activeDestination === destination.id ? "page" : undefined
              }
              href={destination.href}
              key={destination.id}
              prefetch={false}
            >
              {destination.label}
            </Link>
          ))}
        </nav>
        <div className={styles.menuGroup}>
          <span className={styles.menuIdentity}>{displayName}</span>
          {accountLinks}
        </div>
        <div className={styles.menuAction}>{signOut}</div>
      </div>
    </details>
  );
  const audienceLabel = audience ? (
    <span className={styles.audience}>{audience}</span>
  ) : null;

  if (variant === "focus") {
    return (
      <header className={`${styles.header} ${styles.focusHeader}`}>
        <Link className={styles.wordmark} href="/home">
          EMORAPY
        </Link>
        <a className={styles.backLink} href={back.href}>
          ← {back.label}
        </a>
        <div className={styles.focusUtilities}>
          {audienceLabel}
          {menu()}
        </div>
      </header>
    );
  }

  const header = (
    <header
      className={`${styles.header}${compactOnNarrow ? ` ${styles.compactHeader}` : ""}`}
    >
      <Link className={styles.wordmark} href="/home">
        EMORAPY
      </Link>

      <nav className={styles.navigation} aria-label="Primary">
        {destinations.map((destination) => (
          <Link
            aria-current={
              activeDestination === destination.id ? "page" : undefined
            }
            href={destination.href}
            prefetch={false}
            key={destination.id}
          >
            {destination.label}
          </Link>
        ))}
      </nav>

      <div className={styles.accountArea}>
        <Link
          aria-label="New private chat"
          className={styles.newChat}
          href="/private#new-conversation"
          prefetch={false}
        >
          <span aria-hidden="true" className={styles.newChatIcon}>
            +
          </span>
          <span className={styles.newChatLabel}>New private chat</span>
        </Link>
        <details className={`${styles.accountMenu} ${styles.accountButton}`}>
          <summary aria-label="Account menu">
            <span className={styles.accountAvatar} aria-hidden="true">
              {displayName.slice(0, 1)}
            </span>
            <span className={styles.accountName}>{displayName}</span>
            <span className={styles.accountChevron} aria-hidden="true">
              ▾
            </span>
          </summary>
          <div className={styles.accountMenuLinks}>
            <span className={styles.menuIdentity}>{displayName}</span>
            {accountLinks}
            <div className={styles.menuAction}>{signOut}</div>
          </div>
        </details>
      </div>
      {compactOnNarrow ? menu(styles.narrowMenu) : null}
    </header>
  );

  return audienceLabel ? (
    <>
      {header}
      <div className={styles.audienceRow}>{audienceLabel}</div>
    </>
  ) : (
    header
  );
}
