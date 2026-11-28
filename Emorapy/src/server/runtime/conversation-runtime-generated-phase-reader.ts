import { and, desc, eq } from "drizzle-orm";

import type { ConversationRuntimeAuthorizeIdentity } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import type {
  ConversationRuntimeCompactionPhase,
  ConversationRuntimeCompactionPhaseProof,
  ConversationRuntimeCompactionSource,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import { providerRuntimeNodeBindings } from "@/server/data/schema/provider-runtime";
import {
  conversationRuntimeOutcomeMatchesFirstTerminal,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
} from "@/server/runtime/conversation-runtime-operation-service";

export type ConversationRuntimeGeneratedPhaseInput = Readonly<{
  phase: ConversationRuntimeCompactionPhase;
  nodeId: string;
  outcome: unknown;
}>;

export type ConversationRuntimeGeneratedPhaseAuthorityInput = Readonly<{
  fixtureNamespace: string;
  principalId: string;
  workerId: string;
  source: ConversationRuntimeCompactionSource;
  phase: ConversationRuntimeCompactionPhase;
  identity: ConversationRuntimeAuthorizeIdentity;
  executionFence: string;
  leaseExpiresAt: string;
  viewDigest: string;
}>;

export type ConversationRuntimeGeneratedPhaseReaderInput = Readonly<{
  fixtureNamespace: string;
  workerId: string;
  source: ConversationRuntimeCompactionSource;
  phases: readonly ConversationRuntimeGeneratedPhaseInput[];
  authorityDigestForPhase: (
    input: ConversationRuntimeGeneratedPhaseAuthorityInput,
  ) => string;
}>;

type FoundRegistration = Extract<
  Awaited<ReturnType<typeof loadRegistrationUsing>>,
  { status: "found" }
>["receipt"];
type FoundRuntimeNode = Extract<
  Awaited<ReturnType<typeof loadConversationRuntimeNodeUsing>>,
  { status: "found" }
>["node"];

export type ConversationRuntimeGeneratedNativePhases = Readonly<{
  registration: FoundRegistration;
  proofs: readonly ConversationRuntimeCompactionPhaseProof[];
  nodes: readonly FoundRuntimeNode[];
}>;

async function validateCompletedToolPredecessorForGeneratedPhaseUsing(
  transaction: ConversationRuntimeTransaction,
  fixtureNamespace: string,
  operationId: string,
  registration: FoundRegistration,
  child: FoundRuntimeNode,
): Promise<"valid" | "denied" | "unavailable"> {
  const predecessorNodeId = child.predecessorNodeId;
  if (predecessorNodeId === null) return "denied";
  const predecessorNode = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    predecessorNodeId,
  );
  if (predecessorNode.status !== "found") {
    return predecessorNode.status === "not_found" ? "denied" : "unavailable";
  }
  const node = predecessorNode.node;
  if (
    node.ordinal + 1 !== child.ordinal ||
    (node.purpose !== "reply" && node.purpose !== "tool_continuation") ||
    node.binding.requestKind !== "conversation"
  ) {
    return "denied";
  }
  const predecessorAttempt = await readConversationRuntimeAttemptUsing(
    transaction,
    { fixtureNamespace, operationId, nodeId: predecessorNodeId },
  );
  if (predecessorAttempt.status !== "found") {
    return predecessorAttempt.status === "unavailable"
      ? "unavailable"
      : "denied";
  }
  const admission = predecessorAttempt.receipt.admission;
  const terminal = predecessorAttempt.receipt.firstTerminal;
  if (
    admission.operationId !== operationId ||
    admission.graphId !== registration.graphId ||
    admission.nodeId !== node.nodeId ||
    admission.ordinal !== node.ordinal ||
    admission.purpose !== node.purpose ||
    admission.snapshotId !== node.snapshotId ||
    admission.profileDigest !== node.profile.digest ||
    admission.requestDigest !== node.binding.requestDigest ||
    terminal === null ||
    terminal.sequence !== 1 ||
    terminal.kind !== "result" ||
    terminal.payload.source !== "provider" ||
    terminal.payload.operationId !== operationId ||
    terminal.payload.graphId !== registration.graphId ||
    terminal.payload.nodeId !== node.nodeId ||
    terminal.payload.attemptId !== admission.attemptId ||
    terminal.payload.outcomeKind !== "tool_continuation" ||
    predecessorAttempt.nativeState.providerOutcome !== "runtime_known" ||
    predecessorAttempt.nativeState.validationOutcome !== "validated" ||
    predecessorAttempt.nativeState.publicationOutcome !== "withheld" ||
    predecessorAttempt.receipt.publicationBinding !== null
  ) {
    return "denied";
  }
  return "valid";
}

export async function readConversationRuntimeGeneratedPhasesUsing(
  transaction: ConversationRuntimeTransaction,
  input: ConversationRuntimeGeneratedPhaseReaderInput,
): Promise<
  | Readonly<{
      status: "found";
      value: ConversationRuntimeGeneratedNativePhases;
    }>
  | Readonly<{ status: "denied" | "unavailable" }>
> {
  const { fixtureNamespace, workerId, source, phases } = input;
  const registrationLookup = await loadRegistrationUsing(
    transaction,
    fixtureNamespace,
    source.turn.operationId,
  );
  if (registrationLookup.status !== "found") {
    return {
      status:
        registrationLookup.status === "not_found" ||
        registrationLookup.status === "foreign_lane"
          ? "denied"
          : "unavailable",
    };
  }
  const registration = registrationLookup.receipt;
  if (
    registration.operationId !== source.turn.operationId ||
    registration.runtimeRevision !== source.turn.runtimeRevision ||
    registration.runPolicy.maxProviderAttempts < phases.length ||
    phases.length !== source.plannedPhases.length ||
    phases.some((entry, index) => entry.phase !== source.plannedPhases[index])
  ) {
    return { status: "denied" };
  }

  const proofs: ConversationRuntimeCompactionPhaseProof[] = [];
  const nodes: FoundRuntimeNode[] = [];
  const attemptIds = new Set<string>();
  for (const [index, entry] of phases.entries()) {
    const nodeLookup = await loadConversationRuntimeNodeUsing(
      transaction,
      fixtureNamespace,
      registration,
      entry.nodeId,
    );
    if (nodeLookup.status !== "found") {
      return {
        status: nodeLookup.status === "not_found" ? "denied" : "unavailable",
      };
    }
    const node = nodeLookup.node;
    const priorNode = nodes[index - 1];
    if (
      node.purpose !== "compaction" ||
      node.binding.requestKind !== "summary" ||
      node.snapshotId !== source.sourceSnapshotId ||
      node.ordinal > registration.runPolicy.maxProviderAttempts ||
      !registration.runPolicy.approvedProfileDigests.includes(
        node.profile.digest,
      ) ||
      (index === 0 &&
        (node.ordinal === 1
          ? node.nodeId !== registration.firstNode.nodeId ||
            node.predecessorNodeId !== null ||
            node.allowedPredecessorOutcome !== null
          : node.predecessorNodeId === null ||
            (node.allowedPredecessorOutcome !== "ecr_summary" &&
              node.allowedPredecessorOutcome !== "ecr_tool_continuation"))) ||
      (priorNode !== undefined &&
        (node.ordinal !== priorNode.ordinal + 1 ||
          node.predecessorNodeId !== priorNode.nodeId ||
          node.allowedPredecessorOutcome !== "ecr_summary"))
    ) {
      return { status: "denied" };
    }

    if (
      index === 0 &&
      node.ordinal > 1 &&
      node.allowedPredecessorOutcome === "ecr_tool_continuation"
    ) {
      const predecessor =
        await validateCompletedToolPredecessorForGeneratedPhaseUsing(
          transaction,
          fixtureNamespace,
          source.turn.operationId,
          registration,
          node,
        );
      if (predecessor !== "valid") {
        return predecessor === "unavailable"
          ? { status: "unavailable" }
          : { status: "denied" };
      }
    }

    const attempt = await readConversationRuntimeAttemptUsing(transaction, {
      fixtureNamespace,
      operationId: source.turn.operationId,
      nodeId: node.nodeId,
    });
    if (attempt.status !== "found") {
      return {
        status: attempt.status === "not_found" ? "denied" : "unavailable",
      };
    }
    const terminal = attempt.receipt.firstTerminal;
    const admission = attempt.receipt.admission;
    const authorityIdentity = {
      operationId: admission.operationId,
      graphId: admission.graphId,
      nodeId: admission.nodeId,
      scopeKeyDigest: admission.authorityProof.scopeKeyDigest,
      snapshotId: admission.snapshotId,
      requestDigest: admission.requestDigest,
      profileDigest: admission.profileDigest,
      expectedAuthorizationRevision: admission.authorizationRevision,
    };
    const authorityProof = admission.authorityProof;
    if (
      terminal === null ||
      terminal.sequence !== 1 ||
      terminal.kind !== "result" ||
      terminal.payload.source !== "provider" ||
      terminal.payload.outcomeKind !== "summary" ||
      attempt.nativeState.providerOutcome !== "runtime_known" ||
      attempt.nativeState.validationOutcome !== "validated" ||
      attempt.nativeState.publicationOutcome !== "withheld" ||
      attempt.receipt.admission.purpose !== "compaction" ||
      attempt.receipt.admission.ordinal !== node.ordinal ||
      attempt.receipt.admission.snapshotId !== source.sourceSnapshotId ||
      attempt.receipt.admission.profileDigest !== node.profile.digest ||
      attempt.receipt.admission.requestDigest !== node.binding.requestDigest ||
      admission.graphId !== registration.graphId ||
      admission.authorizationRevision !== registration.authorization.revision ||
      admission.authorityProof.snapshotId !== source.sourceSnapshotId ||
      admission.authorityProof.requestDigest !== node.binding.requestDigest ||
      admission.authorityProof.authorityDigest !==
        input.authorityDigestForPhase({
          fixtureNamespace,
          principalId: source.turn.actorId,
          workerId,
          source,
          phase: entry.phase,
          identity: authorityIdentity,
          executionFence: authorityProof.executionFence,
          leaseExpiresAt: authorityProof.leaseExpiresAt,
          viewDigest: source.readStamp.viewDigest,
        }) ||
      entry.outcome === null ||
      typeof entry.outcome !== "object" ||
      (entry.outcome as { kind?: unknown }).kind !== "summary" ||
      !conversationRuntimeOutcomeMatchesFirstTerminal(
        entry.outcome,
        attempt.receipt,
        node.profile,
      ) ||
      attemptIds.has(attempt.receipt.attemptId)
    ) {
      return { status: "denied" };
    }
    attemptIds.add(attempt.receipt.attemptId);
    if (
      index === 0 &&
      node.ordinal > 1 &&
      node.allowedPredecessorOutcome === "ecr_summary"
    ) {
      const predecessorNode = await loadConversationRuntimeNodeUsing(
        transaction,
        fixtureNamespace,
        registration,
        node.predecessorNodeId!,
      );
      const predecessorAttempt = await readConversationRuntimeAttemptUsing(
        transaction,
        {
          fixtureNamespace,
          operationId: source.turn.operationId,
          nodeId: node.predecessorNodeId!,
        },
      );
      const predecessorTerminal =
        predecessorAttempt.status === "found"
          ? predecessorAttempt.receipt.firstTerminal
          : null;
      if (
        predecessorNode.status !== "found" ||
        predecessorNode.node.ordinal + 1 !== node.ordinal ||
        predecessorNode.node.purpose !== "compaction" ||
        predecessorNode.node.binding.requestKind !== "summary" ||
        predecessorTerminal === null ||
        predecessorTerminal.sequence !== 1 ||
        predecessorTerminal.kind !== "result" ||
        predecessorTerminal.payload.source !== "provider" ||
        predecessorTerminal.payload.outcomeKind !== "summary" ||
        predecessorAttempt.status !== "found" ||
        predecessorAttempt.nativeState.providerOutcome !== "runtime_known" ||
        predecessorAttempt.nativeState.validationOutcome !== "validated" ||
        predecessorAttempt.nativeState.publicationOutcome !== "withheld"
      ) {
        return {
          status:
            predecessorAttempt.status === "unavailable" ||
            predecessorNode.status === "unavailable"
              ? "unavailable"
              : "denied",
        };
      }
    }
    nodes.push(node);
    proofs.push({
      phase: entry.phase,
      nodeId: node.nodeId,
      attemptId: attempt.receipt.attemptId,
      admissionEventDigest: attempt.receipt.eventDigest,
      resultEventDigest: terminal.eventDigest,
      resultDigest: terminal.payload.resultDigest,
    });
  }

  const lastNode = nodes.at(-1);
  if (!lastNode) return { status: "denied" };
  const [tail] = await transaction
    .select({ nodeId: providerRuntimeNodeBindings.nodeId })
    .from(providerRuntimeNodeBindings)
    .where(
      and(
        eq(providerRuntimeNodeBindings.fixtureNamespace, fixtureNamespace),
        eq(providerRuntimeNodeBindings.graphId, registration.graphId),
      ),
    )
    .orderBy(desc(providerRuntimeNodeBindings.ordinal))
    .limit(1);
  if (tail?.nodeId !== lastNode.nodeId) return { status: "denied" };
  return { status: "found", value: { registration, proofs, nodes } };
}
