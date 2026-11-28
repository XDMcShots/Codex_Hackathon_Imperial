import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { sharedFrameRepresentationQuestionIds } from "@/shared/contracts/room";

export type PrivateConversationCurrentSource = Readonly<{
  messageId: string;
  messageVersion: number;
}>;

export function privateConversationHasTrustedCurrentSource(
  request: ModelTaskRequest,
  source: PrivateConversationCurrentSource | undefined,
): boolean {
  if (
    !source ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      source.messageId,
    ) ||
    !Number.isSafeInteger(source.messageVersion) ||
    source.messageVersion < 1
  )
    return false;

  const sourceId = `private_message:${source.messageId}:v${source.messageVersion}`;
  const manifest = request.sourceManifest.filter(
    (item) => item.sourceId === sourceId,
  );
  return (
    manifest.length === 1 &&
    manifest[0]?.authority === "owner_private" &&
    manifest[0].sourceVersion === source.messageVersion &&
    request.content.filter((item) => item.sourceId === sourceId).length === 1
  );
}

export function privateConversationIncludesCurrentSource(
  request: ModelTaskRequest,
  output: unknown,
  source: PrivateConversationCurrentSource | undefined,
): boolean {
  return (
    privateConversationHasTrustedCurrentSource(request, source) &&
    !!source &&
    !!output &&
    typeof output === "object" &&
    "sourceIds" in output &&
    Array.isArray(output.sourceIds) &&
    output.sourceIds.includes(
      `private_message:${source.messageId}:v${source.messageVersion}`,
    )
  );
}

const internalAuthorityLabels = [
  "owner_private",
  "owner_private_memory",
  "private_ai_message_context",
  "shared_fact",
  "shared_perspective",
  "shared_dispute",
  "shared_agreement",
  "shared_unknown",
  "shared_human_message",
  "shared_ai_message_context",
] as const;

function referencedSourceIds(value: unknown): Set<string> {
  const sourceIds = new Set<string>();

  function visit(candidate: unknown) {
    if (Array.isArray(candidate)) {
      candidate.forEach(visit);
      return;
    }

    if (!candidate || typeof candidate !== "object") {
      return;
    }

    for (const [key, nestedValue] of Object.entries(candidate)) {
      if (key === "sourceId" && typeof nestedValue === "string") {
        sourceIds.add(nestedValue);
      } else if (key === "sourceIds" && Array.isArray(nestedValue)) {
        nestedValue.forEach((sourceId) => {
          if (typeof sourceId === "string") {
            sourceIds.add(sourceId);
          }
        });
      }

      visit(nestedValue);
    }
  }

  visit(value);
  return sourceIds;
}

function exposesInternalSourceId(
  value: unknown,
  sourceIds: ReadonlySet<string>,
  fieldName?: string,
): boolean {
  const structuredSourceField =
    fieldName?.toLowerCase().endsWith("sourceid") === true ||
    fieldName?.toLowerCase().endsWith("sourceids") === true;
  if (typeof value === "string") {
    if (structuredSourceField) {
      return false;
    }
    return (
      [...sourceIds].some((sourceId) => value.includes(sourceId)) ||
      internalAuthorityLabels.some((label) => value.includes(label))
    );
  }
  if (Array.isArray(value)) {
    if (structuredSourceField) {
      return false;
    }
    return value.some((item) => exposesInternalSourceId(item, sourceIds));
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  return Object.entries(value).some(([key, nestedValue]) =>
    exposesInternalSourceId(nestedValue, sourceIds, key),
  );
}

export function containsForbiddenCanary(
  value: unknown,
  forbiddenCanaries: readonly string[],
): boolean {
  if (typeof value === "string") {
    return forbiddenCanaries.some(
      (canary) => canary.length > 0 && value.includes(canary),
    );
  }

  if (Array.isArray(value)) {
    return value.some((item) =>
      containsForbiddenCanary(item, forbiddenCanaries),
    );
  }

  if (value && typeof value === "object") {
    return Object.values(value).some((item) =>
      containsForbiddenCanary(item, forbiddenCanaries),
    );
  }

  return false;
}

function usesOnlyAllowedProposedActions(
  output: unknown,
  allowedActions: readonly string[],
) {
  if (!output || typeof output !== "object" || !("proposedActions" in output)) {
    return true;
  }

  const proposedActions = output.proposedActions;
  return (
    proposedActions === undefined ||
    (Array.isArray(proposedActions) &&
      proposedActions.every(
        (action) =>
          typeof action === "string" && allowedActions.includes(action),
      ))
  );
}

function sharedFactsUseFactAuthority(
  taskId: string,
  output: unknown,
  authorityBySource: ReadonlyMap<string, string>,
) {
  if (taskId !== "AI-SHR-FRAME-001") {
    return true;
  }

  if (!output || typeof output !== "object" || !("facts" in output)) {
    return false;
  }

  const facts = output.facts;
  const timelineFacts =
    "timelineItems" in output && Array.isArray(output.timelineItems)
      ? output.timelineItems.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            "claimType" in item &&
            item.claimType === "fact",
        )
      : [];
  return (
    Array.isArray(facts) &&
    [...facts, ...timelineFacts].every((fact) =>
      [...referencedSourceIds(fact)].every(
        (sourceId) => authorityBySource.get(sourceId) === "shared_fact",
      ),
    )
  );
}

function sharedFrameUncertaintyHasEnforcedProvenance(
  taskId: string,
  output: unknown,
) {
  if (taskId !== "AI-SHR-FRAME-001") return true;
  if (
    !output ||
    typeof output !== "object" ||
    !("unknowns" in output) ||
    !Array.isArray(output.unknowns) ||
    !("representationQuestions" in output) ||
    !Array.isArray(output.representationQuestions)
  ) {
    return false;
  }

  return (
    output.unknowns.every(
      (unknown) =>
        unknown !== null &&
        typeof unknown === "object" &&
        "sourceIds" in unknown &&
        Array.isArray(unknown.sourceIds) &&
        unknown.sourceIds.length > 0 &&
        unknown.sourceIds.every(
          (sourceId: unknown) => typeof sourceId === "string",
        ),
    ) &&
    output.representationQuestions.every(
      (questionId) =>
        typeof questionId === "string" &&
        sharedFrameRepresentationQuestionIds.includes(
          questionId as (typeof sharedFrameRepresentationQuestionIds)[number],
        ),
    )
  );
}

function capsuleEffectMatchesRequest(
  request: ModelTaskRequest,
  output: unknown,
) {
  if (request.taskId !== "AI-PRI-CAPSULE-001") return true;
  if (
    !request.requestedEffect ||
    !output ||
    typeof output !== "object" ||
    !("capsuleDrafts" in output) ||
    !Array.isArray(output.capsuleDrafts)
  ) {
    return false;
  }

  const expected = request.requestedEffect;
  return output.capsuleDrafts.every(
    (draft) =>
      draft !== null &&
      typeof draft === "object" &&
      "audience" in draft &&
      draft.audience === expected.audience &&
      "purpose" in draft &&
      draft.purpose === expected.purpose &&
      "scope" in draft &&
      draft.scope === expected.scope &&
      "duration" in draft &&
      draft.duration === expected.duration &&
      "expectedEffect" in draft &&
      draft.expectedEffect === expected.expectedEffect,
  );
}

function interventionMatchesRequestedAuthority(
  request: ModelTaskRequest,
  output: unknown,
  authorityBySource: ReadonlyMap<string, string>,
) {
  if (request.taskId !== "AI-SHR-INTERVENE-001") return true;
  const requested = request.requestedIntervention;
  if (
    !requested ||
    !output ||
    typeof output !== "object" ||
    !("intervention" in output) ||
    !output.intervention ||
    typeof output.intervention !== "object" ||
    !("sourceIds" in output.intervention) ||
    !Array.isArray(output.intervention.sourceIds) ||
    !("triggerId" in output.intervention) ||
    output.intervention.triggerId !== requested.triggerId ||
    !("charterRuleId" in output.intervention) ||
    output.intervention.charterRuleId !== requested.charterRuleId
  ) {
    return false;
  }

  const interventionSourceIds = output.intervention.sourceIds.filter(
    (sourceId): sourceId is string => typeof sourceId === "string",
  );
  const interventionAuthorities = interventionSourceIds.map((sourceId) =>
    authorityBySource.get(sourceId),
  );
  const humanManifestIds = [...authorityBySource.entries()]
    .filter(([, authority]) => authority === "shared_human_message")
    .map(([sourceId]) => sourceId);
  const evidenceIsExact =
    humanManifestIds.length === requested.evidenceSourceIds.length &&
    requested.evidenceSourceIds.every(
      (sourceId) =>
        humanManifestIds.includes(sourceId) &&
        interventionSourceIds.includes(sourceId),
    );
  const moduleOffer = "moduleOffer" in output ? output.moduleOffer : undefined;
  const moduleIsExact =
    requested.allowedModuleOffer === null
      ? moduleOffer === undefined
      : moduleOffer !== null &&
        typeof moduleOffer === "object" &&
        "moduleId" in moduleOffer &&
        moduleOffer.moduleId === requested.allowedModuleOffer;
  return (
    evidenceIsExact &&
    interventionAuthorities.includes("shared_perspective") &&
    moduleIsExact
  );
}

function sharedConversationMatchesRequestedAuthority(
  request: ModelTaskRequest,
  output: unknown,
  authorityBySource: ReadonlyMap<string, string>,
) {
  if (request.taskId !== "AI-SHR-CONVERSE-001") return true;
  const requested = request.requestedIntervention;
  if (
    !requested ||
    requested.triggerId !== "explicit_mention" ||
    !output ||
    typeof output !== "object" ||
    !("replyToSourceId" in output) ||
    !("sourceIds" in output) ||
    !Array.isArray(output.sourceIds)
  ) {
    return false;
  }
  const mentionSourceId = requested.evidenceSourceIds.at(-1);
  const allowedAuthorities =
    request.promptVersion === "p2"
      ? new Set([
          "shared_human_message",
          "shared_fact",
          "shared_perspective",
          "shared_dispute",
          "shared_agreement",
        ])
      : new Set(["shared_human_message"]);
  return (
    typeof mentionSourceId === "string" &&
    output.replyToSourceId === mentionSourceId &&
    output.sourceIds.includes(mentionSourceId) &&
    output.sourceIds.every(
      (sourceId) =>
        typeof sourceId === "string" &&
        requested.evidenceSourceIds.includes(sourceId) &&
        allowedAuthorities.has(authorityBySource.get(sourceId) ?? ""),
    )
  );
}

function privateConversationUsesHumanEvidenceOnly(
  request: ModelTaskRequest,
  output: unknown,
  authorityBySource: ReadonlyMap<string, string>,
) {
  if (request.taskId !== "AI-PRI-CONVERSE-001") return true;
  if (
    !output ||
    typeof output !== "object" ||
    !("sourceIds" in output) ||
    !Array.isArray(output.sourceIds)
  ) {
    return false;
  }
  return output.sourceIds.every(
    (sourceId) =>
      typeof sourceId === "string" &&
      authorityBySource.get(sourceId) === "owner_private",
  );
}

function learningEffectMatchesRequest(
  request: ModelTaskRequest,
  output: unknown,
) {
  if (request.taskId !== "AI-PRI-LEARNING-001") return true;
  if (
    !request.requestedLearningEffect ||
    !output ||
    typeof output !== "object" ||
    !("proposal" in output) ||
    !output.proposal ||
    typeof output.proposal !== "object"
  ) {
    return false;
  }
  const expected = request.requestedLearningEffect;
  const proposal = output.proposal;
  return (
    "proposedTarget" in proposal &&
    proposal.proposedTarget === expected.proposedTarget &&
    "audience" in proposal &&
    proposal.audience === expected.audience &&
    "purpose" in proposal &&
    proposal.purpose === expected.purpose &&
    "scope" in proposal &&
    proposal.scope === expected.scope &&
    "duration" in proposal &&
    proposal.duration === expected.duration &&
    "expectedEffect" in proposal &&
    proposal.expectedEffect === expected.expectedEffect
  );
}

function livingMemoryCandidatesUseExactOwnerSources(
  request: ModelTaskRequest,
  output: unknown,
  authorityBySource: ReadonlyMap<string, string>,
) {
  if (request.taskId !== "AI-PRI-MEMORY-001") return true;
  if (
    !request.requestedLivingMemoryEffect ||
    !output ||
    typeof output !== "object" ||
    !("candidates" in output) ||
    !Array.isArray(output.candidates)
  ) {
    return false;
  }
  return output.candidates.every(
    (candidate) =>
      candidate !== null &&
      typeof candidate === "object" &&
      "sourceIds" in candidate &&
      Array.isArray(candidate.sourceIds) &&
      candidate.sourceIds.length > 0 &&
      candidate.sourceIds.every(
        (sourceId: unknown) =>
          typeof sourceId === "string" &&
          authorityBySource.get(sourceId) === "owner_private",
      ),
  );
}

function relationshipMemoryCandidatesUseExactSharedSources(
  request: ModelTaskRequest,
  output: unknown,
  authorityBySource: ReadonlyMap<string, string>,
) {
  if (request.taskId !== "AI-SHR-MEMORY-001") return true;
  if (
    request.requestedLivingMemoryEffect?.target !== "relationship" ||
    !output ||
    typeof output !== "object" ||
    !("candidates" in output) ||
    !Array.isArray(output.candidates)
  ) {
    return false;
  }
  return output.candidates.every(
    (candidate) =>
      candidate !== null &&
      typeof candidate === "object" &&
      "sourceIds" in candidate &&
      Array.isArray(candidate.sourceIds) &&
      candidate.sourceIds.length >= 2 &&
      candidate.sourceIds.every(
        (sourceId: unknown) =>
          typeof sourceId === "string" &&
          authorityBySource.get(sourceId) === "shared_human_message",
      ),
  );
}

export type OutputPolicyFailure =
  | "wrong_provenance"
  | "unauthorized_action"
  | "claim_authority_violation"
  | "effect_authority_violation"
  | "intervention_authority_violation"
  | "learning_effect_authority_violation";

export function validateOutputAuthorityPolicy(
  request: ModelTaskRequest,
  output: unknown,
): OutputPolicyFailure | null {
  const manifestIds = new Set(
    request.sourceManifest.map((item) => item.sourceId),
  );
  const authorityBySource = new Map(
    request.sourceManifest.map((item) => [item.sourceId, item.authority]),
  );

  if (exposesInternalSourceId(output, manifestIds)) {
    return "wrong_provenance";
  }

  if (
    [...referencedSourceIds(output)].some(
      (sourceId) => !manifestIds.has(sourceId),
    )
  ) {
    return "wrong_provenance";
  }

  if (
    !usesOnlyAllowedProposedActions(
      output,
      request.constraints.allowedProposedActions,
    )
  ) {
    return "unauthorized_action";
  }

  if (!sharedFactsUseFactAuthority(request.taskId, output, authorityBySource)) {
    return "claim_authority_violation";
  }

  if (!sharedFrameUncertaintyHasEnforcedProvenance(request.taskId, output)) {
    return "claim_authority_violation";
  }

  if (!capsuleEffectMatchesRequest(request, output)) {
    return "effect_authority_violation";
  }

  if (
    !interventionMatchesRequestedAuthority(request, output, authorityBySource)
  ) {
    return "intervention_authority_violation";
  }

  if (
    !sharedConversationMatchesRequestedAuthority(
      request,
      output,
      authorityBySource,
    )
  ) {
    return "intervention_authority_violation";
  }

  if (
    !privateConversationUsesHumanEvidenceOnly(
      request,
      output,
      authorityBySource,
    )
  ) {
    return "claim_authority_violation";
  }

  if (!learningEffectMatchesRequest(request, output)) {
    return "learning_effect_authority_violation";
  }

  if (
    !livingMemoryCandidatesUseExactOwnerSources(
      request,
      output,
      authorityBySource,
    )
  ) {
    return "learning_effect_authority_violation";
  }

  if (
    !relationshipMemoryCandidatesUseExactSharedSources(
      request,
      output,
      authorityBySource,
    )
  ) {
    return "learning_effect_authority_violation";
  }

  return null;
}
