import { and, asc, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  perspectiveExchangeDrafts,
  perspectiveExchangeEntries,
  protocolModuleDecisions,
  protocolModules,
  users,
} from "@/server/data/schema";
import {
  perspectiveExchangeRules,
  perspectiveExchangeRulesVersion,
  perspectiveExchangeStepLabel,
} from "@/server/domain/room/perspective-exchange-policy";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  PerspectiveExchangeReadModel,
  PerspectiveExchangeStep,
} from "@/shared/contracts/room";

type ReadDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function readPerspectiveExchangeUsing(
  database: ReadDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
): Promise<PerspectiveExchangeReadModel | null> {
  const [module] = await database
    .select()
    .from(protocolModules)
    .where(
      and(
        eq(protocolModules.caseId, caseId),
        eq(protocolModules.moduleType, "perspective_exchange"),
        eq(protocolModules.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!module) return null;
  if (module.rulesVersion !== perspectiveExchangeRulesVersion) {
    throw new ApplicationError("internal_failure");
  }

  const entries = await database
    .select({
      id: perspectiveExchangeEntries.id,
      stateVersion: perspectiveExchangeEntries.stateVersion,
      authorUserId: perspectiveExchangeEntries.authorUserId,
      subjectUserId: perspectiveExchangeEntries.subjectUserId,
      phase: perspectiveExchangeEntries.phase,
      entryType: perspectiveExchangeEntries.entryType,
      text: perspectiveExchangeEntries.exactText,
      reviewOutcome: perspectiveExchangeEntries.reviewOutcome,
      supersedesEntryId: perspectiveExchangeEntries.supersedesEntryId,
      createdAt: perspectiveExchangeEntries.createdAt,
    })
    .from(perspectiveExchangeEntries)
    .where(
      and(
        eq(perspectiveExchangeEntries.moduleId, module.id),
        eq(perspectiveExchangeEntries.proposalVersion, module.proposalVersion),
        eq(perspectiveExchangeEntries.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(asc(perspectiveExchangeEntries.stateVersion));

  const userIds = [
    module.proposerUserId,
    module.firstSpeakerUserId,
    ...(module.currentTurnUserId ? [module.currentTurnUserId] : []),
    ...entries.flatMap((entry) => [entry.authorUserId, entry.subjectUserId]),
  ];
  const people = await database
    .select({
      id: users.id,
      displayName: users.displayName,
    })
    .from(users)
    .where(
      and(
        inArray(users.id, [...new Set(userIds)]),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    );
  const displayNames = new Map(
    people.map((person) => [person.id, person.displayName]),
  );
  const proposerDisplayName = displayNames.get(module.proposerUserId);
  const firstSpeakerDisplayName = displayNames.get(module.firstSpeakerUserId);
  const currentTurnDisplayName = module.currentTurnUserId
    ? (displayNames.get(module.currentTurnUserId) ?? null)
    : null;
  if (
    !proposerDisplayName ||
    !firstSpeakerDisplayName ||
    (module.currentTurnUserId && !currentTurnDisplayName)
  ) {
    throw new ApplicationError("internal_failure");
  }

  const [actorDecision] = await database
    .select({ decision: protocolModuleDecisions.decision })
    .from(protocolModuleDecisions)
    .where(
      and(
        eq(protocolModuleDecisions.moduleId, module.id),
        eq(protocolModuleDecisions.proposalVersion, module.proposalVersion),
        eq(protocolModuleDecisions.participantUserId, actorUserId),
        eq(protocolModuleDecisions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);

  const activeActorStep =
    module.status === "active" &&
    module.currentTurnUserId === actorUserId &&
    module.currentStep
      ? (module.currentStep as PerspectiveExchangeStep)
      : null;
  const [privateDraft] = activeActorStep
    ? await database
        .select({
          step: perspectiveExchangeDrafts.step,
          text: perspectiveExchangeDrafts.exactText,
          version: perspectiveExchangeDrafts.version,
          submittedEntryId: perspectiveExchangeDrafts.submittedEntryId,
        })
        .from(perspectiveExchangeDrafts)
        .where(
          and(
            eq(perspectiveExchangeDrafts.moduleId, module.id),
            eq(
              perspectiveExchangeDrafts.proposalVersion,
              module.proposalVersion,
            ),
            eq(perspectiveExchangeDrafts.ownerUserId, actorUserId),
            eq(perspectiveExchangeDrafts.step, activeActorStep),
            eq(perspectiveExchangeDrafts.fixtureNamespace, fixtureNamespace),
          ),
        )
        .limit(1)
    : [];

  const availableActions: PerspectiveExchangeReadModel["availableActions"][number][] =
    [];
  if (module.status === "offered" && !actorDecision) {
    availableActions.push(
      "accept_perspective_exchange",
      "decline_perspective_exchange",
    );
  }
  if (module.status === "active") {
    availableActions.push("leave_perspective_exchange");
    if (activeActorStep) {
      availableActions.push("save_perspective_exchange_draft");
      if (
        activeActorStep === "first_perspective" ||
        activeActorStep === "second_perspective"
      ) {
        availableActions.push("submit_perspective");
      } else if (
        activeActorStep === "first_restatement" ||
        activeActorStep === "first_restatement_correction" ||
        activeActorStep === "second_restatement" ||
        activeActorStep === "second_restatement_correction"
      ) {
        availableActions.push("submit_restatement");
      } else if (
        activeActorStep === "first_review" ||
        activeActorStep === "second_review"
      ) {
        availableActions.push("review_restatement");
      }
    }
  }

  return {
    id: module.id,
    moduleType: "perspective_exchange",
    rulesVersion: perspectiveExchangeRulesVersion,
    proposalVersion: module.proposalVersion,
    stateVersion: module.stateVersion,
    status: module.status,
    currentStep: module.currentStep,
    currentStepLabel: module.currentStep
      ? perspectiveExchangeStepLabel(module.currentStep)
      : null,
    proposerUserId: module.proposerUserId,
    proposerDisplayName,
    firstSpeakerUserId: module.firstSpeakerUserId,
    firstSpeakerDisplayName,
    currentTurnUserId: module.currentTurnUserId,
    currentTurnDisplayName,
    actorDecision: actorDecision?.decision ?? null,
    rules: perspectiveExchangeRules,
    entries: entries.map((entry) => {
      const authorDisplayName = displayNames.get(entry.authorUserId);
      const subjectDisplayName = displayNames.get(entry.subjectUserId);
      if (!authorDisplayName || !subjectDisplayName) {
        throw new ApplicationError("internal_failure");
      }
      return {
        ...entry,
        authorDisplayName,
        subjectDisplayName,
        createdAt: entry.createdAt.toISOString(),
      };
    }),
    privateDraft: privateDraft
      ? {
          step: privateDraft.step,
          text: privateDraft.text,
          version: privateDraft.version,
          submitted: privateDraft.submittedEntryId !== null,
        }
      : null,
    availableActions,
    createdAt: module.createdAt.toISOString(),
    updatedAt: module.updatedAt.toISOString(),
  };
}
