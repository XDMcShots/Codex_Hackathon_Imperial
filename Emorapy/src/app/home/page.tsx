import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  homeAgreement,
  homeHero,
  homePrivateRows,
  homeSharedRows,
  type HomeRow,
} from "@/features/home/home-layout";
import { homeRelationshipSummary } from "@/features/home/home-overview";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { LocalDate } from "@/features/time/viewer-time";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { getConversationOverview } from "@/server/domain/navigation/conversation-overview";
import { getRepairPlanHubRuntime } from "@/server/domain/room/repair-plan-hub-runtime";
import { scheduleServerProductPageAnalytics } from "@/server/analytics/analytics-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  conversationIndexItems,
  filterConversationItems,
} from "@/shared/contracts/conversation-index";

import styles from "./home.module.css";
import { HeroPrivateFirst } from "./hero-private-first";
import { HomeLauncher } from "./home-launcher";
import { HomeWelcomeHeading } from "./home-welcome-heading";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PersonalHomePage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const [index, notificationsRead, repairRead] = await Promise.all([
    getConversationOverview(principal.id),
    Promise.resolve()
      .then(() =>
        getInvitationRuntime().service.listNotifications(principal.id),
      )
      .then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      ),
    Promise.resolve()
      .then(() => getRepairPlanHubRuntime().service.getCurrent(principal.id))
      .then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      ),
  ]);
  for (const read of [notificationsRead, repairRead]) {
    if (
      read.status === "rejected" &&
      read.reason instanceof ApplicationError &&
      read.reason.code === "unauthenticated"
    )
      throw read.reason;
  }
  const relationship = homeRelationshipSummary(
    index.relationship,
    principal.id,
    index.sharedUnavailable,
  );
  const items = filterConversationItems(
    conversationIndexItems(index.privatePage, index.cases),
    "all",
  );
  const repair =
    repairRead.status === "fulfilled" && repairRead.value.status === "available"
      ? repairRead.value
      : null;
  const planning = repair ? repair.planning : [];
  const invitations =
    notificationsRead.status === "fulfilled" ? notificationsRead.value : [];
  const hero = homeHero({ relationship, invitations, planning });
  const privateRows = homePrivateRows(items);
  const sharedRows = homeSharedRows({
    planning,
    items,
    heroRoundId: hero?.roundId ?? null,
  });
  const agreement = repair ? homeAgreement(repair.plans) : null;
  const sharedHeading = relationship.name
    ? `With ${relationship.name}`
    : "Shared space";

  if (!index.privateUnavailable && !index.sharedUnavailable) {
    scheduleServerProductPageAnalytics({
      pageCategory: "home",
      headers: await headers(),
    });
  }
  return (
    <main id="main-content" className={styles.homeShell}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <AuthenticatedHeader
        authProvider={principal.authProvider}
        clerkPublishableKey={
          authEnvironment.provider === "clerk"
            ? authEnvironment.publishableKey
            : null
        }
        current="home"
        displayName={principal.displayName}
      />
      <section className={styles.greeting} aria-labelledby="welcome-title">
        <HomeWelcomeHeading
          dateClassName={styles.greetingDate}
          displayName={principal.displayName}
        />
        <p className={styles.privateBoundary}>
          Private reflection stays private unless you explicitly choose
          something to share.{" "}
          <Link className={styles.inlineLink} href="/memory" prefetch={false}>
            Review AI Memory
          </Link>
        </p>
      </section>

      {hero ? (
        <section className={styles.hero} aria-label="Needs you">
          <svg
            className={styles.heroArt}
            viewBox="0 0 400 320"
            aria-hidden="true"
          >
            <circle cx="150" cy="160" r="112" />
            <circle cx="250" cy="160" r="112" />
          </svg>
          <div className={styles.heroCopy}>
            {hero.meta ? (
              <p className={styles.heroMeta}>
                <span className={styles.avatars} aria-hidden="true">
                  <span className={styles.avatarSelf}>
                    {principal.displayName.slice(0, 1)}
                  </span>
                  {relationship.name ? (
                    <span className={styles.avatarPartner}>
                      {relationship.name.slice(0, 1)}
                    </span>
                  ) : null}
                </span>
                {hero.meta}
              </p>
            ) : null}
            <h2>{hero.title}</h2>
            <p className={styles.heroBody}>{hero.body}</p>
            <div className={styles.heroActions}>
              <Link
                className={styles.heroAction}
                href={hero.action.href}
                prefetch={false}
              >
                {hero.action.label}
              </Link>
              {hero.privateFirstDraft ? (
                <HeroPrivateFirst
                  className={styles.heroSecondary}
                  draft={hero.privateFirstDraft}
                  principalId={principal.id}
                />
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <HomeLauncher key={principal.id} principalId={principal.id} />

      {notificationsRead.status === "rejected" ? (
        <p className={styles.availability} role="status">
          Couldn&apos;t check for invitations right now.{" "}
          <a href="/home">Try again</a>
        </p>
      ) : null}
      {repair === null ? (
        <p className={styles.availability} role="status">
          Couldn&apos;t summarize your Repair plans here.{" "}
          <Link href="/plans" prefetch={false}>
            Open Repair
          </Link>
        </p>
      ) : null}

      <div className={styles.columns}>
        <section aria-labelledby="private-title">
          <div className={styles.columnHeading}>
            <h2 id="private-title">
              <span className={styles.privateMark} aria-hidden="true" />
              Just you
            </h2>
            <Link className={styles.seeAll} href="/chats" prefetch={false}>
              See all
            </Link>
          </div>
          {index.privateUnavailable ? (
            <p className={styles.availability} role="status">
              Private conversations couldn&apos;t load right now.{" "}
              <a href="/home">Try again</a>
            </p>
          ) : privateRows.length > 0 ? (
            <RowGroup rows={privateRows} audience="private" />
          ) : (
            <p className={styles.columnNote}>
              No private conversations yet. Start one above.
            </p>
          )}
        </section>

        <section aria-labelledby="shared-title">
          <div className={styles.columnHeading}>
            <h2 id="shared-title">
              <span className={styles.sharedMark} aria-hidden="true" />
              {sharedHeading}
            </h2>
            {relationship.canStartRoom ? (
              <Link
                className={styles.seeAllShared}
                href="/cases/new"
                prefetch={false}
              >
                New Room
              </Link>
            ) : null}
          </div>
          {sharedRows.length > 0 ? (
            <RowGroup rows={sharedRows} audience="shared" />
          ) : relationship.state === "linked" ? (
            <p className={styles.columnNote}>No shared conversations yet.</p>
          ) : null}
          {relationship.state === "unavailable" ? (
            <p className={styles.availability} role="status">
              {relationship.note}{" "}
              {relationship.action ? (
                <a href={relationship.action.href}>
                  {relationship.action.label}
                </a>
              ) : null}
            </p>
          ) : relationship.state !== "linked" ? (
            <div className={styles.sharedState} data-shared-state="">
              <p className={styles.sharedStatus}>{relationship.status}</p>
              <p className={styles.columnNote}>{relationship.note}</p>
              {relationship.action ? (
                <Link
                  className={
                    relationship.action.style === "button"
                      ? styles.sharedAction
                      : styles.seeAllShared
                  }
                  data-shared-action=""
                  href={relationship.action.href}
                  prefetch={false}
                >
                  {relationship.action.label}
                </Link>
              ) : null}
            </div>
          ) : null}
          {agreement ? (
            <Link
              className={styles.agreement}
              href={agreement.href}
              prefetch={false}
            >
              <span className={styles.agreementLabel}>You both agreed</span>
              <span className={styles.agreementTitle}>{agreement.title}</span>
            </Link>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function RowGroup({
  rows,
  audience,
}: Readonly<{ rows: readonly HomeRow[]; audience: "private" | "shared" }>) {
  return (
    <ul className={styles.group}>
      {rows.map((row) => (
        <li key={row.key}>
          <Link className={styles.row} href={row.href} prefetch={false}>
            <span
              className={
                audience === "private" ? styles.tilePrivate : styles.tileShared
              }
              aria-hidden="true"
            >
              <RowIcon kind={row.kind} />
            </span>
            <span className={styles.rowText}>
              <span className={styles.rowTitle}>{row.title}</span>
              <span className={styles.rowSubtitle}>{row.subtitle}</span>
            </span>
            <span className={styles.rowMeta}>
              {row.badge ? (
                <span className={styles.badge}>{row.badge}</span>
              ) : row.updatedAt ? (
                <LocalDate value={row.updatedAt} />
              ) : null}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function RowIcon({ kind }: Readonly<{ kind: HomeRow["kind"] }>) {
  const common = {
    width: 19,
    height: 19,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (kind === "repair") {
    return (
      <svg {...common}>
        <path d="M8.5 12.5l2.5 2.5 5-5" />
        <circle cx="12" cy="12" r="8.5" />
      </svg>
    );
  }
  if (kind === "preparation") {
    return (
      <svg {...common}>
        <path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2" />
      </svg>
    );
  }
  if (kind === "shared_room") {
    return (
      <svg {...common} viewBox="0 0 34 22" strokeWidth={2.6}>
        <circle cx="11" cy="11" r="9" />
        <circle cx="23" cy="11" r="9" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M20 12a8 8 0 0 1-11.5 7.2L4 20l.9-4.3A8 8 0 1 1 20 12z" />
    </svg>
  );
}
