import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";

import {
  inspectStoppedPrivateAttemptForRecoveryUsing,
  type PrivateRuntimeStoppedAttemptRecoveryInspection,
} from "./private-runtime-execution-store";

const inputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: z.uuid(),
  })
  .strict();

type RecoveryResult =
  | Readonly<{
      status: "recovered";
      operationId: string;
      graphId: string;
      nodeId: string;
      attemptId: string;
      eventDigest: string;
      disposition: "recorded" | "replayed";
    }>
  | Readonly<{
      status: "terminal";
      operationId: string;
      graphId: string;
      nodeId: string;
      attemptId: string;
      eventDigest: string;
    }>
  | Readonly<{
      status: "invalid_input" | "not_ready" | "not_found" | "unavailable";
    }>;

function inspectionResult(
  inspection: Exclude<
    PrivateRuntimeStoppedAttemptRecoveryInspection,
    { status: "recoverable" }
  >,
): RecoveryResult {
  if (inspection.status === "recovered") {
    return { ...inspection, disposition: "replayed" };
  }
  return inspection;
}

export async function recoverExpiredStoppedPrivateAttemptUsing(
  untrustedInput: unknown,
): Promise<RecoveryResult> {
  let database: EmorapyDatabase;
  let input: z.infer<typeof inputSchema>;
  try {
    if (
      typeof untrustedInput !== "object" ||
      untrustedInput === null ||
      Array.isArray(untrustedInput) ||
      !("database" in untrustedInput)
    ) {
      return { status: "invalid_input" };
    }
    const raw = untrustedInput as Record<string, unknown>;
    if (
      Object.keys(raw).some(
        (key) =>
          key !== "database" &&
          key !== "fixtureNamespace" &&
          key !== "operationId",
      )
    ) {
      return { status: "invalid_input" };
    }
    database = raw.database as EmorapyDatabase;
    const parsed = inputSchema.safeParse(
      structuredClone({
        fixtureNamespace: raw.fixtureNamespace,
        operationId: raw.operationId,
      }),
    );
    if (!parsed.success || typeof database?.transaction !== "function") {
      return { status: "invalid_input" };
    }
    input = parsed.data;
  } catch {
    return { status: "invalid_input" };
  }

  let inspection: PrivateRuntimeStoppedAttemptRecoveryInspection;
  try {
    inspection = await inspectStoppedPrivateAttemptForRecoveryUsing(
      database,
      input,
    );
  } catch {
    return { status: "unavailable" };
  }
  if (inspection.status !== "recoverable") {
    return inspectionResult(inspection);
  }

  const proof = inspection.proof;
  const attemptService = createConversationRuntimeAttemptService({
    database,
    fixtureNamespace: input.fixtureNamespace,
  });
  let recovered: Awaited<ReturnType<typeof attemptService.recover>>;
  try {
    recovered = await attemptService.recover({
      operationId: proof.operationId,
      nodeId: proof.nodeId,
      attemptId: proof.attemptId,
      admissionEventDigest: proof.admissionEventDigest,
    });
  } catch {
    return { status: "unavailable" };
  }
  if (recovered.status !== "recorded" && recovered.status !== "replayed") {
    return { status: "unavailable" };
  }

  const receipt = recovered.receipt;
  const event = recovered.event;
  if (
    recovered.disposition !== "first_terminal" ||
    event.sequence !== 1 ||
    event.kind !== "result" ||
    receipt.operationId !== proof.operationId ||
    receipt.graphId !== proof.graphId ||
    receipt.nodeId !== proof.nodeId ||
    receipt.attemptId !== proof.attemptId ||
    receipt.eventDigest !== proof.admissionEventDigest ||
    receipt.firstTerminal?.eventDigest !== event.eventDigest ||
    receipt.publicationBinding !== null ||
    receipt.nativeState.publicationOutcome !== "withheld" ||
    event.payload.operationId !== proof.operationId ||
    event.payload.graphId !== proof.graphId ||
    event.payload.nodeId !== proof.nodeId ||
    event.payload.attemptId !== proof.attemptId ||
    event.payload.admissionEventDigest !== proof.admissionEventDigest
  ) {
    return { status: "unavailable" };
  }
  if (event.payload.source !== "recovery") {
    return {
      status: "terminal",
      operationId: proof.operationId,
      graphId: proof.graphId,
      nodeId: proof.nodeId,
      attemptId: proof.attemptId,
      eventDigest: event.eventDigest,
    };
  }
  return {
    status: "recovered",
    operationId: proof.operationId,
    graphId: proof.graphId,
    nodeId: proof.nodeId,
    attemptId: proof.attemptId,
    eventDigest: event.eventDigest,
    disposition: recovered.status,
  };
}
