import { z } from "zod";

import type {
  InvitationOwnerPreview,
  InvitationOwnerReadModel,
} from "@/shared/contracts/invitation";

type Initial = InvitationOwnerPreview | InvitationOwnerReadModel;
type Action = "remind" | "withdraw" | "renew";
type Intent = Readonly<{
  action: Action;
  target: string;
  version: number;
  key: string;
  body: string;
  expiresAt: number | null;
}>;
type Snapshot = Readonly<{
  source: Initial;
  invitation: InvitationOwnerReadModel | null;
  phase: "ready" | "working" | "checking" | "unknown" | "denied";
  confirmation: Action | null;
  notice: string | null;
  unknownAction: Action | null;
  retryAvailable: boolean;
}>;

const ownerSchema = z.object({
  id: z.string().min(1),
  caseId: z.string().min(1),
  version: z.number().int().positive(),
  status: z.enum(["sent", "joined", "declined", "expired", "withdrawn"]),
  neutralTopic: z.string(),
  recipient: z.object({ displayName: z.string() }),
  expiresAt: z.iso.datetime(),
  processCopyVersion: z.literal("invitation-process-v1"),
  privacyCopyVersion: z.literal("invitation-privacy-v1"),
  deliveryStatus: z.enum([
    "pending",
    "sent",
    "failed_retryable",
    "failed_final",
    "suppressed",
    "expired",
  ]),
  reminderStatus: z.enum([
    "not_sent",
    "pending",
    "sent",
    "failed_retryable",
    "suppressed",
  ]),
  relationshipStatus: z.enum(["linked", "paused"]),
  availableActions: z.array(z.enum(["remind", "withdraw", "renew"])),
  initialRoomMode: z.literal("mention").optional(),
});
const receiptSchema = z.object({
  operationId: z.uuid(),
  commandType: z.string(),
  targetId: z.string(),
  resultingVersion: z.number().int().positive(),
  idempotencyStatus: z.enum(["created", "replayed"]),
  committedAt: z.iso.datetime(),
});

export function parseInitialInvitationStatus(payload: unknown, caseId: string) {
  const result = z
    .object({
      data: ownerSchema.extend({ id: z.uuid(), caseId: z.uuid() }),
    })
    .safeParse(payload);
  return result.success && result.data.data.caseId === caseId
    ? result.data.data
    : null;
}

export function parseInitialInvitationAcknowledgment(
  payload: unknown,
  caseId: string,
) {
  const current = parseInitialInvitationStatus(payload, caseId);
  const result = z
    .object({
      receipt: receiptSchema.extend({
        operationId: z.uuid(),
        targetId: z.uuid(),
        commandType: z.literal("case_invitation.send"),
        resultingVersion: z.literal(1),
      }),
    })
    .safeParse(payload);
  return current &&
    result.success &&
    result.data.receipt.targetId === current.id
    ? current
    : null;
}
const errorSchema = z.object({ error: z.object({ code: z.string() }) });
const routes = { remind: "reminder", withdraw: "withdrawal", renew: "renewal" };

/** Component-local recovery, never a background mutation queue. */
export function createOwnerInvitationRecovery(
  initial: Initial,
  dependencies: Readonly<{
    request?: typeof fetch;
    now?: () => number;
    newKey?: () => string;
    timeoutMs?: number;
    actorUserId?: string;
    onSessionDenied?: () => void;
    isStopped?: () => boolean;
  }> = {},
) {
  const request = dependencies.request ?? fetch;
  const now = dependencies.now ?? Date.now;
  const newKey =
    dependencies.newKey ?? (() => `case_invitation_${crypto.randomUUID()}`);
  const intents = new Map<Action, Intent>();
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = {
    source: initial,
    invitation: "id" in initial ? initial : null,
    phase: "ready",
    confirmation: null,
    notice: null,
    unknownAction: null,
    retryAvailable: false,
  };
  let uncertainIntent: Intent | null = null;
  let generation = 0;
  let active = true;
  let abort: AbortController | null = null;

  function publish(change: Partial<Snapshot>) {
    if (!active || dependencies.isStopped?.()) return;
    snapshot = { ...snapshot, ...change };
    listeners.forEach((listener) => listener());
  }

  function invalidate() {
    generation += 1;
    abort?.abort();
    abort = null;
    return generation;
  }

  // The deadline covers both transport and body parsing. Aborting a request
  // does not prove that its server transaction was cancelled.
  async function exchange(url: string, init: RequestInit = {}) {
    if (!active || dependencies.isStopped?.()) {
      throw new Error("Invitation workspace is unavailable.");
    }
    if (dependencies.onSessionDenied && !dependencies.actorUserId) {
      if (active) dependencies.onSessionDenied();
      throw new Error("Mounted invitation principal is unavailable.");
    }
    const controller = new AbortController();
    abort = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => {
          const response = await request(url, {
            ...init,
            headers: {
              ...Object.fromEntries(new Headers(init.headers).entries()),
              ...(dependencies.actorUserId
                ? { "X-Emorapy-Expected-Principal": dependencies.actorUserId }
                : {}),
            },
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
          });
          if (response.status === 401 && dependencies.onSessionDenied) {
            if (active && !dependencies.isStopped?.())
              dependencies.onSessionDenied();
            return { response, payload: null };
          }
          const payload: unknown = await response.json().catch(() => null);
          return { response, payload };
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Invitation response deadline exceeded."));
          }, dependencies.timeoutMs ?? 10_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (abort === controller) abort = null;
    }
  }

  function isCurrent(token: number) {
    return active && !dependencies.isStopped?.() && token === generation;
  }

  function denied(status: number, payload: unknown) {
    const error = errorSchema.safeParse(payload);
    return (
      [401, 403, 404].includes(status) ||
      (error.success &&
        [
          "unauthenticated",
          "forbidden",
          "not_found",
          "relationship_unlinked",
        ].includes(error.data.error.code))
    );
  }

  function removeAccess() {
    intents.clear();
    uncertainIntent = null;
    publish({
      invitation: null,
      confirmation: null,
      phase: "denied",
      unknownAction: null,
      retryAvailable: false,
      notice:
        "This invitation is not available in this session. Return home to continue.",
    });
  }

  function readOwner(payload: unknown) {
    const result = z.object({ data: ownerSchema }).parse(payload).data;
    if (
      result.caseId !== initial.caseId ||
      (uncertainIntent && result.id !== uncertainIntent.target) ||
      (snapshot.invitation && result.id !== snapshot.invitation.id)
    ) {
      throw new Error("Invitation identity changed.");
    }
    if (snapshot.invitation && result.version < snapshot.invitation.version) {
      throw new Error("Invitation readback is older than the current view.");
    }
    return result;
  }

  function applyCurrent(invitation: InvitationOwnerReadModel, notice: string) {
    for (const [action, intent] of intents) {
      if (
        intent.target !== invitation.id ||
        intent.version !== invitation.version ||
        !invitation.availableActions.includes(action) ||
        (intent.expiresAt !== null && intent.expiresAt <= now())
      )
        intents.delete(action);
    }
    publish({
      invitation,
      phase: "ready",
      confirmation: null,
      notice,
      unknownAction: null,
      retryAvailable: false,
    });
  }

  async function reconcile(notice: string) {
    const token = invalidate();
    publish({
      phase: "checking",
      confirmation: null,
      notice: "Checking the current invitation…",
    });
    try {
      const { response, payload } = await exchange(
        `/api/cases/${initial.caseId}/invitation`,
      );
      if (!isCurrent(token)) return;
      if (response.status === 401) {
        if (dependencies.onSessionDenied) return;
        return removeAccess();
      }
      if (uncertainIntent) {
        if (!response.ok) {
          publish({
            invitation: null,
            phase: "unknown",
            confirmation: null,
            unknownAction: uncertainIntent.action,
            retryAvailable: false,
            notice:
              "The current invitation could not be verified. The earlier action may still finish.",
          });
          return;
        }
        const current = readOwner(payload);
        publish({
          invitation: current,
          phase: "unknown",
          confirmation: null,
          unknownAction: uncertainIntent.action,
          retryAvailable:
            uncertainIntent.expiresAt === null ||
            uncertainIntent.expiresAt > now(),
          notice:
            "Showing current invitation status. The earlier action remains unconfirmed.",
        });
        return;
      }
      if (denied(response.status, payload)) return removeAccess();
      if (!response.ok) throw new Error("Current invitation unavailable.");
      applyCurrent(readOwner(payload), notice);
    } catch {
      if (isCurrent(token))
        publish({
          invitation: uncertainIntent ? null : snapshot.invitation,
          phase: "unknown",
          unknownAction: uncertainIntent?.action ?? snapshot.unknownAction,
          retryAvailable: false,
          notice:
            "We could not verify the current invitation. A previous action may have completed. Check status before taking another action.",
        });
    }
  }

  async function dispatch(intent: Intent, retrying: boolean) {
    if (!active || dependencies.isStopped?.()) return;
    if (intent.expiresAt !== null && intent.expiresAt <= now()) {
      publish({
        phase: "unknown",
        retryAvailable: false,
        notice:
          "The original request has expired. The earlier action may still finish.",
      });
      return;
    }
    uncertainIntent = intent;
    const token = invalidate();
    publish({
      phase: "working",
      confirmation: null,
      unknownAction: retrying ? intent.action : null,
      retryAvailable: false,
      notice: null,
    });
    try {
      const { response, payload } = await exchange(
        `/api/invitations/${intent.target}/${routes[intent.action]}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": intent.key,
          },
          body: intent.body,
        },
      );
      if (!isCurrent(token)) return;
      if (response.status === 401) {
        if (dependencies.onSessionDenied) return;
        return removeAccess();
      }
      if (response.status !== 200)
        throw new Error("Unconfirmed invitation action.");
      const current = readOwner(payload);
      const receipt = z
        .object({ receipt: receiptSchema })
        .parse(payload).receipt;
      if (
        receipt.targetId !== intent.target ||
        receipt.commandType !== `case_invitation.${intent.action}` ||
        current.version < receipt.resultingVersion ||
        receipt.resultingVersion !==
          intent.version + (intent.action === "renew" ? 1 : 0)
      )
        throw new Error("Unconfirmed invitation receipt.");
      intents.delete(intent.action);
      uncertainIntent = null;
      applyCurrent(
        current,
        "Action confirmed. Showing the currently available invitation state.",
      );
    } catch {
      if (isCurrent(token)) {
        publish({
          phase: "unknown",
          confirmation: null,
          unknownAction: intent.action,
          retryAvailable: false,
          notice: "The action could not be confirmed. It may still finish.",
        });
        await reconcile("The action could not be confirmed.");
      }
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect() {
      active = true;
      if (snapshot.phase === "working" || snapshot.phase === "checking")
        void reconcile(
          "Current invitation updated. Review its available actions.",
        );
      return () => {
        active = false;
        invalidate();
      };
    },
    receiveInitial(next: Initial) {
      if (!active || snapshot.source === next) return;
      if (next.caseId !== initial.caseId) {
        invalidate();
        publish({ source: next });
        removeAccess();
        return;
      }
      publish({ source: next });
      if (snapshot.invitation || "id" in next) {
        // A late server-rendered snapshot must not overwrite a newer command
        // result, including capability changes without a version increment.
        void reconcile(
          "Current invitation updated. Review its available actions.",
        );
      }
    },
    adoptSent(invitation: InvitationOwnerReadModel) {
      if (active && invitation.caseId === initial.caseId)
        applyCurrent(invitation, "Showing the current invitation status.");
    },
    select(action: Action) {
      if (
        active &&
        snapshot.phase === "ready" &&
        snapshot.invitation?.availableActions.includes(action)
      )
        publish({ confirmation: action });
    },
    cancel() {
      if (snapshot.phase === "ready") publish({ confirmation: null });
      // Closing confirmation does not abandon an unresolved operation.
    },
    async check() {
      if (
        !active ||
        snapshot.phase === "working" ||
        snapshot.phase === "checking" ||
        snapshot.phase === "denied"
      )
        return;
      await reconcile(
        "Current invitation updated. This check did not send another invitation.",
      );
    },
    async confirm() {
      const invitation = snapshot.invitation;
      const action = snapshot.confirmation;
      if (
        !active ||
        snapshot.phase !== "ready" ||
        !invitation ||
        !action ||
        !invitation.availableActions.includes(action)
      )
        return;
      let intent = intents.get(action);
      if (!intent) {
        const expiresAt = action === "renew" ? now() + 7 * 86_400_000 : null;
        intent = Object.freeze({
          action,
          target: invitation.id,
          version: invitation.version,
          key: newKey(),
          expiresAt,
          body: JSON.stringify({
            expectedVersion: invitation.version,
            ...(expiresAt === null
              ? {}
              : { expiresAt: new Date(expiresAt).toISOString() }),
          }),
        });
        intents.set(action, intent);
      }
      await dispatch(intent, false);
    },
    async retry() {
      if (
        !active ||
        snapshot.phase !== "unknown" ||
        !snapshot.retryAvailable ||
        !uncertainIntent
      )
        return;
      await dispatch(uncertainIntent, true);
    },
  };
}
