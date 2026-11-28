import { z } from "zod";

import {
  caseBriefSchema,
  type CaseBrief,
} from "@/server/ai/conversation-runtime/contracts/case";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import type { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type { SharedRuntimeSourceViewLoadResult } from "@/server/domain/room/shared-runtime-source-read-port";

export const sharedRuntimeCaseBriefContextCaptureSchema = z
  .object({
    brief: caseBriefSchema,
    contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type SharedRuntimeCaseBriefContextCapture = z.infer<
  typeof sharedRuntimeCaseBriefContextCaptureSchema
>;

export function sharedRuntimeCaseBriefContentDigest(brief: CaseBrief): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_case_brief_context.v1",
    brief,
  );
}

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type AvailableSharedRuntimeSourceView = Extract<
  SharedRuntimeSourceViewLoadResult,
  { status: "available" }
>;
type ReadyCanonicalSourceAssessment = Extract<
  ReturnType<typeof assessCanonicalSourceView>,
  { status: "ready" }
>;

export type SharedRuntimeCaseBriefContextReadInput = Readonly<{
  fixtureNamespace: string;
  principalId: string;
  turn: TurnIdentity;
  sourceView: AvailableSharedRuntimeSourceView;
  sourceAssessment: ReadyCanonicalSourceAssessment;
  expectedCapture?: Readonly<{ revision: string; contentDigest: string }>;
}>;

export type SharedRuntimeCaseBriefContextReadResult =
  | Readonly<{
      status: "available";
      caseBrief: SharedRuntimeCaseBriefContextCapture | null;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "authority_changed" }>
  | Readonly<{ status: "unavailable"; reason: string }>;

export type SharedRuntimeCaseBriefContextReader = (
  transaction: Transaction,
  input: SharedRuntimeCaseBriefContextReadInput,
) => Promise<SharedRuntimeCaseBriefContextReadResult>;
