import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import { getRepairPlanHubRuntime } from "@/server/domain/room/repair-plan-hub-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  RepairPlanHubCurrentPlanItem,
  RepairPlanHubHistoryItem,
  RepairPlanHubPlanningItem,
  RepairPlanHubView,
} from "@/shared/contracts/repair-plan-hub";

import styles from "./plans.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Props = Readonly<{
  searchParams: Promise<
    Readonly<Record<string, string | string[] | undefined>>
  >;
}>;

function viewFrom(value: string | string[] | undefined): RepairPlanHubView {
  if (value === undefined || value === "current") return "current";
  if (value === "history") return "history";
  redirect("/plans");
}

function cursorFrom(value: string | string[] | undefined) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 4_096) {
    return "invalid" as const;
  }
  return value;
}

function BotanicalFlower() {
  return (
    <svg
      aria-hidden="true"
      className={styles.botanicalFlower}
      viewBox="0 0 280 360"
    >
      <path d="M44 350C66 267 104 188 151 104" />
      <path d="M106 205C62 195 36 161 32 119c45 1 78 24 90 66" />
      <path d="M132 157c-7-47 12-84 53-109 20 41 13 81-25 113" />
      <path d="M81 271c-39 3-68-15-83-53 40-10 73 3 95 37" />
      <path d="M156 111c7-37 30-62 70-73 9 40-5 70-43 91" />
      <path d="M111 232c19-34 48-51 88-47-2 41-24 68-65 80" />
      <circle cx="158" cy="91" r="16" />
      <path d="M157 91c-25-6-38-25-35-50 26 3 42 18 44 43" />
      <path d="M157 91c21-17 43-17 65-2-16 21-37 27-62 12" />
    </svg>
  );
}

function PlanningItem({ item }: Readonly<{ item: RepairPlanHubPlanningItem }>) {
  return (
    <li className={styles.planningItem}>
      <p className={styles.rowEyebrow}>{item.neutralTopic}</p>
      <h3>{item.candidateTitle ?? "Choose a shared next step"}</h3>
      <p className={styles.statusText}>{item.statusLabel}</p>
      <Link className={styles.primaryButton} href={item.planHref}>
        {item.primaryActionLabel}
        <span aria-hidden="true">→</span>
      </Link>
      <Link className={styles.quietLink} href={item.roomHref}>
        Return to conversation
        <span aria-hidden="true">→</span>
      </Link>
    </li>
  );
}

function CurrentPlanRow({
  item,
}: Readonly<{ item: RepairPlanHubCurrentPlanItem }>) {
  return (
    <li className={styles.planRow}>
      <div className={styles.planIdentity}>
        <p className={styles.rowEyebrow}>{item.neutralTopic}</p>
        <h3>{item.candidateTitle}</h3>
      </div>
      <div className={styles.participantColumn}>
        <span className={styles.columnLabel}>Participants</span>
        <span>You + {item.otherParticipantDisplayName}</span>
      </div>
      <div className={styles.statusColumn}>
        <span className={styles.columnLabel}>Status</span>
        <span
          className={
            item.state === "active" ? styles.activeStatus : styles.pausedStatus
          }
        >
          {item.statusLabel}
        </span>
      </div>
      <div className={styles.detailColumn}>
        <span className={styles.columnLabel}>Details</span>
        <span>{item.sharedTiming ?? "Timing not specified"}</span>
        <span>{item.sharedLocationMode ?? "Place not specified"}</span>
        {item.roomArchived ? (
          <span className={styles.localNote}>Room archived for you</span>
        ) : null}
      </div>
      <div className={styles.rowActions}>
        <Link className={styles.rowPrimaryAction} href={item.planHref}>
          {item.primaryActionLabel}
          <span aria-hidden="true">→</span>
        </Link>
        <Link className={styles.rowSecondaryAction} href={item.roomHref}>
          Conversation
        </Link>
      </div>
    </li>
  );
}

function HistoryRow({ item }: Readonly<{ item: RepairPlanHubHistoryItem }>) {
  return (
    <li className={styles.historyRow}>
      <div className={styles.planIdentity}>
        <p className={styles.rowEyebrow}>{item.neutralTopic}</p>
        <h3>{item.candidateTitle}</h3>
      </div>
      <div className={styles.participantColumn}>
        <span className={styles.columnLabel}>Participants</span>
        <span>You + {item.otherParticipantDisplayName}</span>
      </div>
      <div className={styles.statusColumn}>
        <span className={styles.columnLabel}>Status</span>
        <span className={styles.historyStatus}>{item.statusLabel}</span>
      </div>
      <div className={styles.detailColumn}>
        <span className={styles.columnLabel}>Details</span>
        <span>{item.sharedTiming ?? "Timing not specified"}</span>
        <span>{item.sharedLocationMode ?? "Place not specified"}</span>
      </div>
      <div className={styles.rowActions}>
        <Link className={styles.rowPrimaryAction} href={item.planHref}>
          {item.primaryActionLabel}
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </li>
  );
}

function ViewNavigation({ view }: Readonly<{ view: RepairPlanHubView }>) {
  return (
    <nav className={styles.viewNavigation} aria-label="Repair Plan views">
      <Link
        aria-current={view === "current" ? "page" : undefined}
        href="/plans"
      >
        Current
      </Link>
      <Link
        aria-current={view === "history" ? "page" : undefined}
        href="/plans?view=history"
      >
        History
      </Link>
    </nav>
  );
}

function HistoryUnavailable() {
  return (
    <section
      className={styles.unavailable}
      aria-labelledby="history-error-title"
    >
      <p className={styles.eyebrow}>History unavailable</p>
      <h2 id="history-error-title">This history page changed.</h2>
      <p>
        Nothing out of date is shown. Start History again to see the latest
        records.
      </p>
      <Link className={styles.primaryButton} href="/plans?view=history">
        Restart History
        <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}

export default async function RepairPlanHubPage({ searchParams }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();

  const parameters = await searchParams;
  const view = viewFrom(parameters.view);
  const cursor = cursorFrom(parameters.cursor);
  let historyUnavailable = cursor === "invalid";
  const runtime = getRepairPlanHubRuntime();
  // Presentation only: the empty state names how a plan starts in this mode.
  const coDesignEnabled = parseRepairPlanCoDesignEnvironment(
    process.env,
  ).enabled;
  const current =
    view === "current" ? await runtime.service.getCurrent(principal.id) : null;
  let history = null;
  if (view === "history" && !historyUnavailable) {
    try {
      history = await runtime.service.getHistory(principal.id, cursor);
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        ["invalid_request", "forbidden", "conflict"].includes(error.code)
      ) {
        historyUnavailable = true;
      } else {
        throw error;
      }
    }
  }

  return (
    <main id="main-content" className={styles.page}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <AuthenticatedHeader
        authProvider={principal.authProvider}
        clerkPublishableKey={
          authEnvironment.provider === "clerk"
            ? authEnvironment.publishableKey
            : null
        }
        current="plans"
        displayName={principal.displayName}
      />

      <header className={styles.hero}>
        <p className={styles.eyebrow}>Repair Plans</p>
        <h1 tabIndex={-1}>Your shared next steps.</h1>
        <p>
          Only shared plan facts and information that belongs to you appear
          here.
        </p>
      </header>

      <ViewNavigation view={view} />

      {view === "current" && current?.status === "unavailable" ? (
        <section
          className={styles.unavailable}
          aria-labelledby="current-error-title"
        >
          <p className={styles.eyebrow}>Current plans unavailable</p>
          <h2 id="current-error-title">
            We couldn&apos;t show all your plans here.
          </h2>
          <p>
            Nothing is being hidden from you. Open each plan from its Room in
            Chats for now.
          </p>
          <Link className={styles.primaryButton} href="/chats">
            Go to Chats
            <span aria-hidden="true">→</span>
          </Link>
        </section>
      ) : null}

      {view === "current" && current?.status === "available" ? (
        current.planning.length === 0 && current.plans.length === 0 ? (
          <section className={styles.emptyState} aria-labelledby="empty-title">
            <p className={styles.eyebrow}>Nothing waiting here</p>
            {coDesignEnabled ? (
              <>
                <h2 id="empty-title">No shared next step yet.</h2>
                <p>
                  When you and your partner choose a next step together in a
                  Room, it appears here.
                </p>
              </>
            ) : (
              <>
                <h2 id="empty-title">No Repair Plan yet.</h2>
                <p>
                  A Repair Plan can start in a Room after you both agree on
                  something there, and then appears here.
                </p>
              </>
            )}
            <Link className={styles.primaryButton} href="/home">
              Go to Home
              <span aria-hidden="true">→</span>
            </Link>
          </section>
        ) : (
          <div
            className={`${styles.currentWorkspace} ${
              current.planning.length === 0 ? styles.withoutPlanning : ""
            } ${current.plans.length === 0 ? styles.withoutPlans : ""}`}
          >
            {current.plans.length > 0 ? (
              <section
                className={styles.currentPlans}
                aria-labelledby="current-plans-title"
              >
                <div className={styles.sectionHeading}>
                  <div>
                    <p className={styles.eyebrow}>Shared and current</p>
                    <h2 id="current-plans-title">Current plans</h2>
                  </div>
                  <p>
                    Active means you are still working on it, not that things
                    are fixed.
                  </p>
                </div>
                <ul className={styles.planList}>
                  {current.plans.map((item) => (
                    <CurrentPlanRow item={item} key={item.caseId} />
                  ))}
                </ul>
              </section>
            ) : null}

            {current.planning.length > 0 ? (
              <aside
                className={styles.planningRail}
                aria-labelledby="planning-title"
              >
                <p className={styles.eyebrow}>Private choice</p>
                <h2 id="planning-title">Planning</h2>
                <p className={styles.planningIntro}>
                  Your next action appears without showing another person’s
                  private progress.
                </p>
                <ul className={styles.planningList}>
                  {current.planning.map((item) => (
                    <PlanningItem item={item} key={item.caseId} />
                  ))}
                </ul>
              </aside>
            ) : null}
          </div>
        )
      ) : null}

      {view === "history" ? (
        historyUnavailable ? (
          <HistoryUnavailable />
        ) : history && history.items.length > 0 ? (
          <section
            className={styles.historySection}
            aria-labelledby="history-title"
          >
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>Read-only records</p>
                <h2 id="history-title">History</h2>
              </div>
              <p>
                Cancelled or permanently closed Plans remain neutral records.
              </p>
            </div>
            <ul className={styles.historyList}>
              {history.items.map((item) => (
                <HistoryRow item={item} key={item.caseId} />
              ))}
            </ul>
            {history.olderCursor ? (
              <div className={styles.olderHistory}>
                <Link
                  href={`/plans?view=history&cursor=${encodeURIComponent(
                    history.olderCursor,
                  )}`}
                >
                  Older records
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            ) : null}
          </section>
        ) : (
          <section
            className={styles.emptyState}
            aria-labelledby="history-empty-title"
          >
            <p className={styles.eyebrow}>History</p>
            <h2 id="history-empty-title">No Plan history yet.</h2>
            <p>
              Cancelled or closed plans appear here for as long as you can still
              see them.
            </p>
            <Link className={styles.primaryButton} href="/plans">
              View Current
              <span aria-hidden="true">→</span>
            </Link>
          </section>
        )
      ) : null}

      <BotanicalFlower />
    </main>
  );
}
