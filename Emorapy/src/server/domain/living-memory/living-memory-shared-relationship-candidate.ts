import {
  modelTaskRequestSchema,
  type ModelTaskRequest,
} from "@/server/ai/contracts/model-task-request";
import {
  sharedRelationshipSupportContextPolicyVersion,
  sharedRelationshipSupportContextSchema,
} from "@/server/ai/contracts/model-input-vnext-task-state";
import { resolveModelTaskConfiguration } from "@/server/ai/contracts/task-registry";

import type { SharedRelationshipContextShadowCompilation } from "./living-memory-shared-context-shadow-compiler";

export const sharedRelationshipEvidenceContextLimit = 8;
export const sharedRelationshipEvidenceCharacterLimit = 8_000;
export const sharedRelationshipCandidateCombinedItemLimit = 32;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sharedMemorySourceId(itemId: string, itemVersion: number) {
  return `shared_memory:${itemId}:v${itemVersion}`;
}

export function projectSharedRelationshipSupportContext(
  compilation: SharedRelationshipContextShadowCompilation,
) {
  return deepFreeze(
    sharedRelationshipSupportContextSchema.parse({
      policyVersion: sharedRelationshipSupportContextPolicyVersion,
      role: "non_evidence_relationship_support",
      disclosurePolicy: "do_not_quote_cite_or_treat_as_evidence",
      entries: compilation.relationshipSupport.map((entry) => ({
        statement: entry.statement,
        supportImplication: entry.supportImplication,
        sensitivity: entry.sensitivity,
        assertionAuthority: entry.assertionAuthority,
      })),
    }),
  );
}

export function projectSharedRelationshipDirectMentionCandidate(
  legacyRequestInput: ModelTaskRequest,
  compilation: SharedRelationshipContextShadowCompilation,
): ModelTaskRequest {
  const legacyRequest = modelTaskRequestSchema.parse(legacyRequestInput);
  if (
    legacyRequest.taskId !== "AI-SHR-CONVERSE-001" ||
    legacyRequest.promptVersion !== "p1" ||
    legacyRequest.relationshipSupportContext !== undefined ||
    !legacyRequest.requestedIntervention
  ) {
    throw new Error(
      "Relationship candidate requires one legacy Shared direct Mention.",
    );
  }

  const transcriptCharacters = legacyRequest.content.reduce(
    (total, item) => total + item.text.length,
    0,
  );
  if (
    legacyRequest.sourceManifest.length > 16 ||
    transcriptCharacters > 16_000
  ) {
    throw new Error(
      "Legacy Shared transcript exceeds its fixed candidate budget.",
    );
  }
  if (
    compilation.sharedEvidence.length > sharedRelationshipEvidenceContextLimit
  ) {
    throw new Error("Shared evidence exceeds its fixed candidate item budget.");
  }
  const sharedEvidenceCharacters = compilation.sharedEvidence.reduce(
    (total, item) => total + item.exactText.length,
    0,
  );
  if (sharedEvidenceCharacters > sharedRelationshipEvidenceCharacterLimit) {
    throw new Error(
      "Shared evidence exceeds its fixed candidate character budget.",
    );
  }

  const relationshipSupportContext =
    projectSharedRelationshipSupportContext(compilation);
  if (
    compilation.sharedEvidence.length +
      relationshipSupportContext.entries.length ===
    0
  ) {
    throw new Error(
      "Relationship candidate requires selected Relationship context.",
    );
  }
  if (
    legacyRequest.sourceManifest.length +
      compilation.sharedEvidence.length +
      relationshipSupportContext.entries.length >
    sharedRelationshipCandidateCombinedItemLimit
  ) {
    throw new Error(
      "Relationship candidate exceeds the combined item ceiling.",
    );
  }

  const evidenceManifest = compilation.sharedEvidence.map((entry) => ({
    sourceId: sharedMemorySourceId(entry.itemId, entry.itemVersion),
    sourceVersion: entry.itemVersion,
    authority: entry.authority,
  }));
  const evidenceContent = compilation.sharedEvidence.map((entry) => ({
    sourceId: sharedMemorySourceId(entry.itemId, entry.itemVersion),
    text: entry.exactText,
  }));
  const candidateConfiguration = resolveModelTaskConfiguration(
    "AI-SHR-CONVERSE-001",
    "p2",
  );
  if (!candidateConfiguration) {
    throw new Error("Shared Relationship candidate task is not registered.");
  }

  return deepFreeze(
    modelTaskRequestSchema.parse({
      ...legacyRequest,
      taskVersion: candidateConfiguration.taskVersion,
      promptVersion: candidateConfiguration.promptVersion,
      schemaVersion: candidateConfiguration.schemaVersion,
      sourceManifest: [...evidenceManifest, ...legacyRequest.sourceManifest],
      content: [...evidenceContent, ...legacyRequest.content],
      relationshipSupportContext,
      requestedIntervention: {
        ...legacyRequest.requestedIntervention,
        evidenceSourceIds: [
          ...evidenceManifest.map((source) => source.sourceId),
          ...legacyRequest.requestedIntervention.evidenceSourceIds,
        ],
      },
    }),
  );
}
