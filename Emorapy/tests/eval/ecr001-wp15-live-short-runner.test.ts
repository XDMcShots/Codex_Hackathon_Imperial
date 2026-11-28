import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { describe, expect, it, vi } from "vitest";

import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import {
  buildEcr001Wp15SharedLongCandidate,
  matchEcr001Wp15SharedLongExpectedIdentity,
  type Ecr001Wp15SharedLongExpectedIdentity,
} from "../../scripts/evaluation/ecr001-wp15-shared-long-candidate";
import {
  describeEcr001Wp15LiveSharedLongBatch,
  parseEcr001Wp15LiveSharedLongCaseArguments,
} from "../../scripts/evaluation/ecr001-wp15-live-shared-long-runner";
import { ecr001Wp15LiveSharedLongAcceptedLimits } from "../../scripts/evaluation/ecr001-wp15-live-shared-long-preflight";
import {
  ecr001Wp15SharedLongExactSourceCaseId,
  ecr001Wp15SharedLongExactSourceMaterial,
  ecr001Wp15SharedLongExactSourceMaterialDigest,
  ecr001Wp15SharedLongCandidatePolicy,
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongHistoryMaterial,
  ecr001Wp15SharedLongMaterialDigest,
  ecr001Wp15SharedLongPolicyDigest,
} from "../../scripts/evaluation/ecr001-wp15-shared-long-case-material";
import {
  buildEcr001Wp15LiveShortCandidate,
  ecr001Wp15LiveShortPriceVersion,
  type Ecr001Wp15LiveTargetIdentity,
} from "../../scripts/evaluation/ecr001-wp15-live-short-candidate";
import { ecr001Wp15PersonalAssistantRevisionMaterial } from "../../scripts/evaluation/ecr001-wp15-personal-case-material";
import {
  createEcr001Wp15LiveSharedLongDispatchGuard,
  createEcr001Wp15LiveProviderProfile,
  createEcr001Wp15LiveShortDispatchGuard,
  describeEcr001Wp15LiveShortBatch,
  preflightEcr001Wp15LiveShortBatch,
  parseEcr001Wp15LiveShortCliArguments,
  runEcr001Wp15LiveShortBatch,
} from "../../scripts/evaluation/ecr001-wp15-live-short-runner";
import { createEcr001Wp15LiveSharedLongConfiguration } from "../../scripts/evaluation/ecr001-wp15-shared-long-execution";
import { projectEcr001Wp15GenerationRequest } from "../../scripts/evaluation/ecr001-wp15-wire";
import {
  readEcr001Wp15LiveCliTargetIdentity,
  retrieveEcr001Wp15LiveCliCredential,
} from "../../scripts/evaluation/ecr001-wp15-live-cli-common";
import { createEcr001Wp15ShortBatchSyntheticConfiguration } from "../../scripts/evaluation/ecr001-wp15-short-batch-setup";
import { sharedWireInput } from "../fixtures/conversation-runtime/wire";

const repositoryRoot = realpathSync(process.cwd());
const responsesUrl = "https://api.openai.com/v1/responses";
const inputTokensUrl = `${responsesUrl}/input_tokens`;
const now = new Date("2026-11-13T12:00:00.000Z");
const targetIdentity: Ecr001Wp15LiveTargetIdentity = Object.freeze({
  organizationId: "org_wp15_live_test",
  projectId: "proj_wp15_live_test",
  credentialProfileLocator:
    "macos-keychain://login/wp15-live-test?account=owner",
});

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function candidate(identity: Ecr001Wp15LiveTargetIdentity = targetIdentity) {
  const result = buildEcr001Wp15LiveShortCandidate({
    repositoryRoot,
    targetIdentity: identity,
    now,
  });
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("candidate_not_ready");
  return result.candidate;
}

function preflightInput(
  identity: Ecr001Wp15LiveTargetIdentity = targetIdentity,
) {
  const built = candidate(identity);
  const approvalRecord = {
    schemaVersion: "ecr001_wp15_live_short_approval/1",
    batchId: "wp15-live-runner-eval-01",
    approvedAt: "2026-11-13T11:00:00.000Z",
    expiresAt: "2026-11-14T13:00:00.000Z",
    approvalRef: "review-wp15-live-runner-eval",
    sourceManifestDigest: built.sourceManifestDigest,
    caseBindings: built.caseBindings,
    projectKeyDigest: built.identityBinding.projectKeyDigest,
    credentialProfileLocatorDigest:
      built.identityBinding.credentialProfileLocatorDigest,
    priceVersion: ecr001Wp15LiveShortPriceVersion,
    maxSpendNanoUsd: 629_024_000,
    maxCountCalls: 8,
    maxGenerations: 8,
  };
  const approvalRecordBytes = Buffer.from(
    JSON.stringify(approvalRecord),
    "utf8",
  );
  return Object.freeze({
    repositoryRoot,
    targetIdentity: identity,
    expectedIdentity: Object.freeze({
      sourceManifestDigest: built.sourceManifestDigest,
      targetDigest: built.identityBinding.projectKeyDigest,
      credentialProfileLocatorDigest:
        built.identityBinding.credentialProfileLocatorDigest,
    }),
    approvalRecordBytes,
    trustedApprovalDigest: sha256(approvalRecordBytes),
    environmentSource: Object.freeze({
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3000",
      DATABASE_URL: "postgresql://test:test@127.0.0.1:51003/emorapy_test",
      DEMO_FIXTURE_NAMESPACE: "wp15-live-runner-eval",
      LOG_LEVEL: "error",
    }),
    expectedDatabaseSystemId: "1234567890123456789",
  });
}

function requestFor(
  input: Readonly<{
    url: string;
    model: "gpt-5.6-luna" | "gpt-5.6-sol";
    endpoint: "count" | "generation";
    redirect?: RequestRedirect;
    reasoningEffort?: "high" | "medium";
  }>,
) {
  const body = {
    model: input.model,
    reasoning: {
      effort:
        input.reasoningEffort ??
        (input.model === "gpt-5.6-luna" ? "high" : "medium"),
    },
    ...(input.endpoint === "generation"
      ? { max_output_tokens: 800, store: false }
      : {}),
  };
  const serializedBody = JSON.stringify(body);
  return Object.freeze({
    request: new Request(input.url, {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic-test-key",
        "openai-organization": targetIdentity.organizationId,
        "openai-project": targetIdentity.projectId,
      },
      body: serializedBody,
      redirect: input.redirect ?? "manual",
    }),
    serializedBody,
  });
}

async function sdkSerializedBody(
  request: ResponseCreateParamsNonStreaming,
): Promise<string> {
  let serializedBody: string | null = null;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (typeof init?.body === "string") {
      serializedBody = init.body;
    } else if (input instanceof Request) {
      serializedBody = await input.clone().text();
    }
    return new Response(
      JSON.stringify({
        id: "resp_wp15_live_guard_eval",
        object: "response",
        created_at: 1,
        status: "completed",
        model: request.model,
        output: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const client = new OpenAI({
    apiKey: "synthetic-test-key",
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    fetch,
  });
  await client.responses.create(request);
  if (serializedBody === null) throw new Error("sdk_request_body_missing");
  return serializedBody;
}

function nativeLongProjection(serializedRequest: string) {
  const projection = projectEcr001Wp15GenerationRequest({
    lane: "shared_long_history",
    serializedRequest,
  });
  if (projection.status !== "projected") {
    throw new Error(`long_wire_projection_failed:${projection.reason}`);
  }
  return projection;
}

function sharedLongWireInput() {
  const input = sharedWireInput();
  return {
    ...input,
    profile: { ...input.profile, maxOutputTokens: 800 },
    snapshot: {
      ...input.snapshot,
      budget: {
        ...input.snapshot.budget,
        outputReserve: 800,
        window: 2_048,
      },
    },
  };
}

describe("WP15 live short runner", () => {
  it("keeps the short provider timeout default and accepts the long override", () => {
    expect(
      createEcr001Wp15LiveProviderProfile("synthetic-key", targetIdentity)
        .timeoutMs,
    ).toBe(25_000);
    expect(
      createEcr001Wp15LiveProviderProfile(
        "synthetic-key",
        targetIdentity,
        45_000,
      ).timeoutMs,
    ).toBe(45_000);
  });

  it("rejects a Railway locator in the live CLI", async () => {
    const locator =
      "railway://project/12345678-1234-4234-8234-123456789abc/environment/22345678-1234-4234-8234-123456789abc/service/32345678-1234-4234-8234-123456789abc#OPENAI_API_KEY";
    const identity = { ...targetIdentity, credentialProfileLocator: locator };

    vi.stubEnv("ECR001_WP15_LIVE_ORGANIZATION_ID", identity.organizationId);
    vi.stubEnv("ECR001_WP15_LIVE_PROJECT_ID", identity.projectId);
    vi.stubEnv("ECR001_WP15_LIVE_CREDENTIAL_PROFILE_LOCATOR", locator);
    try {
      expect(() => readEcr001Wp15LiveCliTargetIdentity()).toThrow(
        "ecr001_wp15_live_cli_credential_locator_invalid",
      );
      await expect(
        retrieveEcr001Wp15LiveCliCredential(locator, identity),
      ).rejects.toThrow("ecr001_wp15_live_cli_credential_locator_invalid");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["project", "environment", "service"] as const)(
    "blocks an unapproved Railway %s locator before database or credential access",
    async (changedComponent) => {
      const projectId = "12345678-1234-4234-8234-123456789abc";
      const environmentId = "22345678-1234-4234-8234-123456789abc";
      const serviceId = "32345678-1234-4234-8234-123456789abc";
      const locator = `railway://project/${projectId}/environment/${environmentId}/service/${serviceId}#OPENAI_API_KEY`;
      const railwayIdentity = Object.freeze({
        ...targetIdentity,
        credentialProfileLocator: locator,
      });
      const approved = preflightInput(railwayIdentity);
      const changedLocator =
        changedComponent === "project"
          ? locator.replace(projectId, "42345678-1234-4234-8234-123456789abc")
          : changedComponent === "environment"
            ? locator.replace(
                environmentId,
                "52345678-1234-4234-8234-123456789abc",
              )
            : locator.replace(
                serviceId,
                "62345678-1234-4234-8234-123456789abc",
              );
      const changedIdentity = Object.freeze({
        ...railwayIdentity,
        credentialProfileLocator: changedLocator,
      });
      const dependencies = {
        now: () => now,
        connectDatabase: vi.fn(() => {
          throw new Error("unexpected_database_connection");
        }),
        attestDatabase: vi.fn(async () => {
          throw new Error("unexpected_database_attestation");
        }),
        retrieveCredential: vi.fn(async () => {
          throw new Error("unexpected_credential_read");
        }),
        downstreamFetch: vi.fn(async () => {
          throw new Error("unexpected_transport");
        }),
        evidenceKind: "synthetic" as const,
      };

      const result = await runEcr001Wp15LiveShortBatch(
        { ...approved, targetIdentity: changedIdentity },
        dependencies,
      );

      expect(result).toMatchObject({ status: "blocked", stage: "identity" });
      expect(dependencies.connectDatabase).not.toHaveBeenCalled();
      expect(dependencies.attestDatabase).not.toHaveBeenCalled();
      expect(dependencies.retrieveCredential).not.toHaveBeenCalled();
      expect(dependencies.downstreamFetch).not.toHaveBeenCalled();
    },
  );

  it("describes and validates the exact candidate without runtime dependencies", () => {
    const built = candidate();
    const described = describeEcr001Wp15LiveShortBatch({
      repositoryRoot,
      targetIdentity,
      now,
    });
    expect(described).toMatchObject({
      status: "ready",
      summary: {
        sourceManifestDigest: built.sourceManifestDigest,
        sourceFileCount: built.sourceFileCount,
        caseBindings: built.caseBindings,
        projectKeyDigest: built.identityBinding.projectKeyDigest,
        credentialProfileLocatorDigest:
          built.identityBinding.credentialProfileLocatorDigest,
        priceVersion: ecr001Wp15LiveShortPriceVersion,
      },
    });

    const prepared = preflightEcr001Wp15LiveShortBatch(preflightInput(), now);
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") throw new Error("preflight_not_ready");
    expect(prepared.authorizedScope).toMatchObject({
      batchId: "wp15-live-runner-eval-01",
      sourceManifestDigest: built.sourceManifestDigest,
      projectKeyDigest: built.identityBinding.projectKeyDigest,
      maxCountCalls: 8,
      maxGenerations: 8,
      maxSpendNanoUsd: 629_024_000,
    });
  });

  it("binds the explicitly selected Personal revision material as its own case", () => {
    const built = buildEcr001Wp15LiveShortCandidate({
      repositoryRoot,
      targetIdentity,
      now,
      caseSelection: "personal_assistant_revision",
    });
    expect(built.status).toBe("ready");
    if (built.status !== "ready") {
      throw new Error("personal_revision_candidate_not_ready");
    }
    const expectedMaterial = Object.freeze({
      schemaVersion: "ecr001_wp15_live_case_material/1",
      caseId: "personal_assistant_revision",
      humanTurns: Object.freeze([
        Object.freeze({
          turn: "first",
          author: "user",
          text: ecr001Wp15PersonalAssistantRevisionMaterial.first,
        }),
        Object.freeze({
          turn: "followup",
          author: "user",
          text: ecr001Wp15PersonalAssistantRevisionMaterial.followup,
        }),
      ]),
    });
    expect(built.candidate).toMatchObject({
      schemaVersion: "ecr001_wp15_live_short_candidate/1",
      caseSelection: "personal_assistant_revision",
      caseBindings: [
        {
          caseId: "personal_assistant_revision",
          materialDigest: sha256(Buffer.from(JSON.stringify(expectedMaterial))),
        },
      ],
    });
    expect(built.candidate).not.toHaveProperty("material");

    const invalidSelection = {
      repositoryRoot,
      targetIdentity,
      now,
      caseSelection: "shared_speaker_handoff",
    } as unknown as Parameters<typeof buildEcr001Wp15LiveShortCandidate>[0];
    expect(buildEcr001Wp15LiveShortCandidate(invalidSelection)).toEqual({
      status: "blocked",
      reason: "case_selection_invalid",
    });
  });

  it("accepts only the explicit Personal revision CLI extension", () => {
    expect(parseEcr001Wp15LiveShortCliArguments(["--describe"])).toEqual({
      modeArguments: ["--describe"],
    });
    expect(
      parseEcr001Wp15LiveShortCliArguments([
        "--execute",
        "--case",
        "personal_assistant_revision",
      ]),
    ).toEqual({
      modeArguments: ["--execute"],
      caseSelection: "personal_assistant_revision",
    });
    expect(() =>
      parseEcr001Wp15LiveShortCliArguments([
        "--execute",
        "--case",
        "shared_speaker_handoff",
      ]),
    ).toThrow("ecr001_wp15_live_cli_arguments_rejected");
    expect(() =>
      parseEcr001Wp15LiveShortCliArguments([
        "--execute",
        "--case",
        "personal_assistant_revision",
        "--force",
      ]),
    ).toThrow("ecr001_wp15_live_cli_arguments_rejected");
  });

  it("accepts only the named Shared exact-source case before all CLI modes", () => {
    for (const mode of ["--describe", "--preflight", "--execute"]) {
      expect(
        parseEcr001Wp15LiveSharedLongCaseArguments([
          mode,
          "--case",
          ecr001Wp15SharedLongExactSourceCaseId,
        ]),
      ).toEqual({
        modeArguments: [mode],
        caseSelection: ecr001Wp15SharedLongExactSourceCaseId,
      });
    }
    expect(parseEcr001Wp15LiveSharedLongCaseArguments(["--describe"])).toEqual({
      modeArguments: ["--describe"],
    });
    expect(() =>
      parseEcr001Wp15LiveSharedLongCaseArguments([
        "--execute",
        "--case",
        "unknown",
      ]),
    ).toThrow("ecr001_wp15_live_cli_arguments_rejected");
    expect(() =>
      parseEcr001Wp15LiveSharedLongCaseArguments([
        "--preflight",
        "--case",
        ecr001Wp15SharedLongExactSourceCaseId,
        "--case",
        ecr001Wp15SharedLongExactSourceCaseId,
      ]),
    ).toThrow("ecr001_wp15_live_cli_arguments_rejected");
  });

  it("binds the Shared long case material and policy to the exact source and project", () => {
    const buildLongCandidate = () =>
      buildEcr001Wp15SharedLongCandidate({
        repositoryRoot,
        targetIdentity,
        now,
      });
    const first = buildLongCandidate();
    expect(first.status).toBe("ready");
    if (first.status !== "ready") {
      throw new Error("shared_long_candidate_not_ready");
    }

    const candidate = first.candidate;
    expect(candidate).not.toHaveProperty("caseSelection");
    expect(candidate).toMatchObject({
      schemaVersion: "ecr001_wp15_live_shared_long_candidate/1",
      caseId: "shared_compacted_proposal",
      material: ecr001Wp15SharedLongHistoryMaterial,
      materialDigest: ecr001Wp15SharedLongMaterialDigest,
      policy: {
        schemaVersion: "ecr001_wp15_shared_long_candidate_policy/1",
        model: "gpt-5.6-sol",
        reasoningEffort: "medium",
        requestTimeoutMs: 45_000,
        leaseMs: 300_000,
        compactionSoftTriggerTokens: 3_500,
        summaryOutputTokenLimit: 2_400,
        replyOutputTokenLimit: 800,
        retentionReserveTokens: 3_000,
        generationInputTokenLimit: 12_000,
        maxCountCalls: 7,
        maxGenerations: 4,
      },
      policyDigest: ecr001Wp15SharedLongPolicyDigest,
      priceVersion: ecr001Wp15LiveShortPriceVersion,
      priceExpiresAt: "2026-11-30T00:00:00.000Z",
    });
    expect(candidate.material.proposal.text).toBe(
      "我想搵晚坐低傾返搬屋之後點分擔家務，平時我哋收工時間唔同，成日講兩句就要走開。你上次話唔想喺屋企一邊執嘢一邊傾，我諗可以約喺車站附近先。星期四夜晚八點，青杉站北門嗰間報紙檔等。由嗰度行去茶餐廳唔使五分鐘，喺門口等都唔阻人。我只係提議，等你睇完更表先覆。",
    );
    const ordinaryTexts = [
      candidate.material.proposal.text,
      candidate.material.alternative.text,
      ...candidate.material.followups.map(({ text }) => text),
    ];
    expect(ordinaryTexts).toHaveLength(19);
    expect(ordinaryTexts.every((text) => text === text.trim())).toBe(true);
    expect(ordinaryTexts.reduce((total, text) => total + text.length, 0)).toBe(
      2_116,
    );
    expect(candidate.material.followups.map(({ role }) => role)).toEqual([
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
      "daniel",
      "maya",
    ]);
    expect(candidate.material.mention.text).toBe(
      "@Emorapy 我想核對頭先最早嗰個見面提議。請逐字引返講到幾時同喺邊度等嗰一句，講清楚係我定另一位提出，最後話我哋有冇真係定案。",
    );
    expect(candidate.material.mention.text.length).toBe(66);
    expect(candidate.materialDigest).toBe(
      "7e7c0e1353b2fbe4adabe930b83f791dd3475f88311f137d981f1817e088ebf5",
    );
    expect(candidate.materialDigest).toBe(
      sha256(
        Buffer.from(
          JSON.stringify({
            schemaVersion: "ecr001_wp15_shared_long_case_material/1",
            caseId: candidate.caseId,
            proposal: candidate.material.proposal,
            alternative: candidate.material.alternative,
            followups: candidate.material.followups,
            mention: candidate.material.mention,
          }),
          "utf8",
        ),
      ),
    );
    expect(candidate.policyDigest).toBe(
      sha256(Buffer.from(JSON.stringify(candidate.policy), "utf8")),
    );
    expect(candidate.materialDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(candidate.policyDigest).toMatch(/^[a-f0-9]{64}$/);
    const described = describeEcr001Wp15LiveSharedLongBatch({
      repositoryRoot,
      targetIdentity,
      now,
    });
    expect(described.status).toBe("ready");
    if (described.status !== "ready") {
      throw new Error("shared_long_describe_not_ready");
    }
    expect(described.summary).toMatchObject({
      caseId: "shared_compacted_proposal",
      materialDigest: candidate.materialDigest,
      policyDigest: candidate.policyDigest,
      sourceManifestDigest: candidate.sourceManifestDigest,
      projectKeyDigest: candidate.targetDigest,
      credentialProfileLocatorDigest:
        candidate.identityBinding.credentialProfileLocatorDigest,
      priceVersion: candidate.priceVersion,
      priceExpiresAt: candidate.priceExpiresAt,
      model: ecr001Wp15LiveSharedLongAcceptedLimits.model,
      reasoningEffort: ecr001Wp15LiveSharedLongAcceptedLimits.reasoningEffort,
      maxCountCalls: 7,
      maxGenerations: 4,
      maxSpendNanoUsd: 633_600_000,
    });
    const shortCandidate = buildEcr001Wp15LiveShortCandidate({
      repositoryRoot,
      targetIdentity,
      now,
    });
    expect(shortCandidate.status).toBe("ready");
    if (shortCandidate.status !== "ready") {
      throw new Error("short_candidate_not_ready");
    }
    expect(shortCandidate.candidate.schemaVersion).toBe(
      "ecr001_wp15_live_short_candidate/1",
    );
    expect(
      shortCandidate.candidate.caseBindings.map(({ caseId }) => caseId),
    ).toEqual(["personal_assistant_anchor", "shared_speaker_handoff"]);
    expect(shortCandidate.candidate).not.toHaveProperty("material");
    expect(candidate.sourceFileCount).toBe(
      shortCandidate.candidate.sourceFileCount + 7,
    );

    const expected: Ecr001Wp15SharedLongExpectedIdentity = Object.freeze({
      caseId: candidate.caseId,
      sourceManifestDigest: candidate.sourceManifestDigest,
      targetDigest: candidate.targetDigest,
      credentialProfileLocatorDigest:
        candidate.identityBinding.credentialProfileLocatorDigest,
      materialDigest: candidate.materialDigest,
      policyDigest: candidate.policyDigest,
      priceVersion: candidate.priceVersion,
    });
    const matched = matchEcr001Wp15SharedLongExpectedIdentity({
      candidate,
      expected,
    });
    expect(matched).toMatchObject({ status: "matched" });
    if (matched.status !== "matched") {
      throw new Error("shared_long_identity_not_matched");
    }
    expect(matched.expectedScope).toEqual({
      caseId: candidate.caseId,
      materialDigest: candidate.materialDigest,
      policyDigest: candidate.policyDigest,
      sourceManifestDigest: candidate.sourceManifestDigest,
      projectKeyDigest: candidate.identityBinding.projectKeyDigest,
      credentialProfileLocatorDigest:
        candidate.identityBinding.credentialProfileLocatorDigest,
      priceVersion: candidate.priceVersion,
    });
    expect(matched.expectedScope).not.toBe(candidate);
    expect(Object.isFrozen(matched.expectedScope)).toBe(true);

    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({
        candidate,
        expected: { ...expected, sourceManifestDigest: "0".repeat(64) },
      }),
    ).toEqual({ status: "blocked", reason: "source_manifest_mismatch" });
    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({
        candidate,
        expected: { ...expected, targetDigest: "0".repeat(64) },
      }),
    ).toEqual({ status: "blocked", reason: "target_mismatch" });
    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({
        candidate,
        expected: { ...expected, materialDigest: "0".repeat(64) },
      }),
    ).toEqual({ status: "blocked", reason: "material_mismatch" });
    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({
        candidate,
        expected: { ...expected, policyDigest: "0".repeat(64) },
      }),
    ).toEqual({ status: "blocked", reason: "policy_mismatch" });
  });

  it("binds the exact-source proposal and question to a distinct Shared long case identity", () => {
    const result = buildEcr001Wp15SharedLongCandidate({
      repositoryRoot,
      targetIdentity,
      now,
      caseSelection: ecr001Wp15SharedLongExactSourceCaseId,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") {
      throw new Error("shared_long_exact_source_candidate_not_ready");
    }
    const { candidate } = result;
    if (candidate.caseId !== ecr001Wp15SharedLongExactSourceCaseId) {
      throw new Error("shared_long_exact_source_case_mismatch");
    }

    expect(candidate).toMatchObject({
      caseSelection: ecr001Wp15SharedLongExactSourceCaseId,
      caseId: ecr001Wp15SharedLongExactSourceCaseId,
      material: ecr001Wp15SharedLongExactSourceMaterial,
      materialDigest: ecr001Wp15SharedLongExactSourceMaterialDigest,
      policy: ecr001Wp15SharedLongCandidatePolicy,
      policyDigest: ecr001Wp15SharedLongPolicyDigest,
      priceVersion: ecr001Wp15LiveShortPriceVersion,
    });
    expect(candidate.material.proposal).toEqual({
      role: "maya",
      text: "講返搬屋後點分擔家務。星期四夜晚八點，青杉站北門嗰間報紙檔等。你上次話唔想喺屋企一邊執嘢一邊傾，所以我想坐低，聽清楚大家最攰嗰部分。我星期四應該唔會加班，出門前會先睇吓尾班車。間茶餐廳未必有位，嗰日可以喺門口望吓，唔使而家訂。如果落雨，我會帶遮，等你到先一齊行過去。有啲家務每日都做，有啲隔一排先輪到。我想帶張短清單慢慢傾，未必要當晚商量晒。如果你認我唔到，我會着一件深綠色外套，左手拎住個白色布袋。呢個只係我嘅提議，等你查完更表再覆。",
    });
    expect(candidate.material.mention).toEqual({
      role: "daniel",
      text: "@Emorapy 幫我搵返開頭寫「講返搬屋後點分擔家務」嗰一則。請逐字引返同一則入面講幾時、喺邊度等嗰句，同埋講着乜、拎住乜嗰句。係我定另一位提出？我哋而家有冇定案？",
    });
    expect(candidate.material.alternative).toBe(
      ecr001Wp15SharedLongHistoryMaterial.alternative,
    );
    expect(candidate.material.followups).toBe(
      ecr001Wp15SharedLongHistoryMaterial.followups,
    );

    const firstQuote = "星期四夜晚八點，青杉站北門嗰間報紙檔等。";
    const secondQuote =
      "如果你認我唔到，我會着一件深綠色外套，左手拎住個白色布袋。";
    const proposalPoints = Array.from(candidate.material.proposal.text);
    const positionOf = (needle: string) => {
      const needlePoints = Array.from(needle);
      return proposalPoints.findIndex((_, index) =>
        needlePoints.every(
          (point, offset) => proposalPoints[index + offset] === point,
        ),
      );
    };
    expect(proposalPoints).toHaveLength(218);
    expect(positionOf(firstQuote)).toBe(11);
    expect(positionOf(secondQuote)).toBe(171);
    expect(candidate.material.mention.text).not.toContain(firstQuote);
    expect(candidate.material.mention.text).not.toContain(secondQuote);
    expect(candidate.materialDigest).not.toBe(
      ecr001Wp15SharedLongMaterialDigest,
    );
    expect(candidate.materialDigest).toBe(
      sha256(
        Buffer.from(
          JSON.stringify({
            schemaVersion: "ecr001_wp15_shared_long_case_material/1",
            caseId: candidate.caseId,
            proposal: candidate.material.proposal,
            alternative: candidate.material.alternative,
            followups: candidate.material.followups,
            mention: candidate.material.mention,
          }),
          "utf8",
        ),
      ),
    );
    expect(candidate.policyDigest).toBe(ecr001Wp15SharedLongPolicyDigest);

    const expected: Ecr001Wp15SharedLongExpectedIdentity = Object.freeze({
      caseId: candidate.caseId,
      sourceManifestDigest: candidate.sourceManifestDigest,
      targetDigest: candidate.targetDigest,
      credentialProfileLocatorDigest:
        candidate.identityBinding.credentialProfileLocatorDigest,
      materialDigest: candidate.materialDigest,
      policyDigest: candidate.policyDigest,
      priceVersion: candidate.priceVersion,
    });
    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({ candidate, expected }),
    ).toMatchObject({ status: "matched" });
    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({
        candidate,
        expected: {
          ...expected,
          caseId: ecr001Wp15SharedLongCaseId,
          materialDigest: ecr001Wp15SharedLongMaterialDigest,
        },
      }),
    ).toEqual({ status: "blocked", reason: "case_mismatch" });
    expect(
      matchEcr001Wp15SharedLongExpectedIdentity({
        candidate,
        expected: { ...expected, materialDigest: "0".repeat(64) },
      }),
    ).toEqual({ status: "blocked", reason: "material_mismatch" });
    expect(
      buildEcr001Wp15SharedLongCandidate({
        repositoryRoot,
        targetIdentity,
        now,
        caseSelection: "unrecognized_case",
      }),
    ).toEqual({ status: "blocked", reason: "case_selection_invalid" });
  });

  it("builds only the policy-bound Shared long configuration and rejects profile drift", () => {
    const databaseUrl =
      "postgres://synthetic:synthetic@127.0.0.1:5432/emorapy_test";
    const suffix = "cfg20261114";
    const providerProfile = Object.freeze({
      credentialProfileKey: "ecr001_wp15_live",
      apiKey: "synthetic-config-test-key",
      organization: targetIdentity.organizationId,
      project: targetIdentity.projectId,
      timeoutMs: ecr001Wp15SharedLongCandidatePolicy.requestTimeoutMs,
    });
    const longConfiguration = createEcr001Wp15LiveSharedLongConfiguration({
      databaseUrl,
      suffix,
      providerProfile,
    });
    const policy = ecr001Wp15SharedLongCandidatePolicy;

    expect(longConfiguration.fixtureNamespace).toBe(
      `wp15batchsharedlong${suffix}`,
    );
    expect(longConfiguration.runtimeEnvironment).toMatchObject({
      APP_ENV: "test",
      DATABASE_URL: databaseUrl,
      DEMO_FIXTURE_NAMESPACE: `wp15batchsharedlong${suffix}`,
      OPENAI_MODEL_PRIVATE: policy.model,
      OPENAI_MODEL_SHARED: policy.model,
      OPENAI_REASONING_EFFORT: policy.reasoningEffort,
      OPENAI_ATTESTED_ORGANIZATION: targetIdentity.organizationId,
      OPENAI_ATTESTED_PROJECT: targetIdentity.projectId,
      OPENAI_STORE: "false",
      MODEL_TIMEOUT_MS: String(policy.requestTimeoutMs),
      RUNTIME_BUDGET_ENVIRONMENT: `short_batch_${suffix}l`,
    });
    expect(longConfiguration.deploymentPolicy).toMatchObject({
      schemaVersion: "ecr_shared_deployment/1",
      expectedSharedModel: policy.model,
      sharedSpeakerProjection: "room_participant_v1",
      allowedReturnedModels: [policy.model],
      reply: {
        maxOutputTokens: policy.replyOutputTokenLimit,
        capacity: {
          maxInputTokens: policy.generationInputTokenLimit,
          compactionTriggerTokens: policy.compactionSoftTriggerTokens,
        },
      },
      summary: {
        maxOutputTokens: policy.summaryOutputTokenLimit,
        capacity: {
          maxInputTokens: policy.generationInputTokenLimit,
          compactionTriggerTokens: policy.generationInputTokenLimit,
        },
      },
      retention: { reserveTokens: policy.retentionReserveTokens },
      maxCompactionPasses: 1,
      maxProviderAttempts: 4,
      leaseDurationMs: policy.leaseMs,
      tools: { maxToolCalls: 2 },
    });

    const originalSynthetic = createEcr001Wp15ShortBatchSyntheticConfiguration({
      databaseUrl,
      suffix,
    });
    expect(originalSynthetic.sharedLongNative.deploymentPolicy).toMatchObject({
      summary: { maxOutputTokens: 128 },
      retention: { reserveTokens: 160 },
    });

    expect(() =>
      createEcr001Wp15LiveSharedLongConfiguration({
        databaseUrl,
        suffix,
        providerProfile: { ...providerProfile, timeoutMs: 20_000 },
      }),
    ).toThrow("ecr001_wp15_shared_long_provider_timeout_mismatch");
    expect(() =>
      createEcr001Wp15LiveSharedLongConfiguration({
        databaseUrl,
        suffix,
        providerProfile: { ...providerProfile, project: null },
      }),
    ).toThrow("ecr001_wp15_shared_long_provider_scope_required");
    expect(() =>
      createEcr001Wp15LiveSharedLongConfiguration({
        databaseUrl,
        suffix,
        providerProfile: { ...providerProfile, organization: null },
      }),
    ).toThrow("ecr001_wp15_shared_long_provider_scope_required");
  });

  it("blocks a source mismatch before database, credential, or transport access", async () => {
    const valid = preflightInput();
    const dependencies = {
      now: () => now,
      connectDatabase: vi.fn(() => {
        throw new Error("unexpected_database_connection");
      }),
      attestDatabase: vi.fn(async () => {
        throw new Error("unexpected_database_attestation");
      }),
      retrieveCredential: vi.fn(async () => {
        throw new Error("unexpected_credential_read");
      }),
      downstreamFetch: vi.fn(async () => {
        throw new Error("unexpected_transport");
      }),
      evidenceKind: "synthetic" as const,
    };
    const result = await runEcr001Wp15LiveShortBatch(
      {
        ...valid,
        expectedIdentity: Object.freeze({
          ...valid.expectedIdentity,
          sourceManifestDigest: "0".repeat(64),
        }),
      },
      dependencies,
    );
    expect(result).toMatchObject({ status: "blocked", stage: "identity" });
    expect(dependencies.connectDatabase).not.toHaveBeenCalled();
    expect(dependencies.attestDatabase).not.toHaveBeenCalled();
    expect(dependencies.retrieveCredential).not.toHaveBeenCalled();
    expect(dependencies.downstreamFetch).not.toHaveBeenCalled();
  });

  it("blocks receipt opening at the approval and price cutoffs", async () => {
    const atReceiptCutoff = async (
      input: ReturnType<typeof preflightInput>,
      times: readonly Date[],
    ) => {
      let timeIndex = 0;
      const dependencies = {
        now: vi.fn(() => {
          const value = times[timeIndex];
          timeIndex += 1;
          if (value === undefined) throw new Error("unexpected_clock_read");
          return value;
        }),
        connectDatabase: vi.fn(() => {
          throw new Error("unexpected_database_connection");
        }),
        attestDatabase: vi.fn(async () => ({
          databaseUrl: input.environmentSource.DATABASE_URL ?? "",
          databaseMajor: 18,
          systemId: input.expectedDatabaseSystemId,
          journalCount: "154",
        })),
        retrieveCredential: vi.fn(async () => {
          throw new Error("unexpected_credential_read");
        }),
        downstreamFetch: vi.fn(async () => {
          throw new Error("unexpected_transport");
        }),
        evidenceKind: "synthetic" as const,
      };
      const result = await runEcr001Wp15LiveShortBatch(input, dependencies);
      expect(result).toMatchObject({
        status: "blocked",
        stage: "receipt_open",
        reason: "authorization_expired",
        receiptPath: null,
      });
      expect(dependencies.connectDatabase).not.toHaveBeenCalled();
      expect(dependencies.retrieveCredential).not.toHaveBeenCalled();
      expect(dependencies.downstreamFetch).not.toHaveBeenCalled();
    };

    const approvalExpiry = preflightInput();
    const approvalCutoffBefore = new Date("2026-11-14T12:59:59.999Z");
    expect(
      preflightEcr001Wp15LiveShortBatch(approvalExpiry, approvalCutoffBefore)
        .status,
    ).toBe("ready");
    await atReceiptCutoff(approvalExpiry, [
      now,
      approvalCutoffBefore,
      new Date("2026-11-14T13:00:00.000Z"),
    ]);

    const priceExpiryInput = preflightInput();
    const record = JSON.parse(
      Buffer.from(priceExpiryInput.approvalRecordBytes).toString("utf8"),
    ) as Record<string, unknown>;
    const approvalRecordBytes = Buffer.from(
      JSON.stringify({ ...record, expiresAt: "2026-12-01T00:00:00.000Z" }),
      "utf8",
    );
    const extendedApproval = Object.freeze({
      ...priceExpiryInput,
      approvalRecordBytes,
      trustedApprovalDigest: sha256(approvalRecordBytes),
    });
    const priceCutoffBefore = new Date("2026-11-29T23:59:59.999Z");
    expect(
      preflightEcr001Wp15LiveShortBatch(extendedApproval, priceCutoffBefore)
        .status,
    ).toBe("ready");
    await atReceiptCutoff(extendedApproval, [
      now,
      priceCutoffBefore,
      new Date("2026-11-30T00:00:00.000Z"),
    ]);
  });

  it("preserves the exact request while enforcing two model-specific four-call caps", async () => {
    const forwarded: Request[] = [];
    const downstreamFetch: typeof globalThis.fetch = async (request) => {
      if (!(request instanceof Request)) throw new Error("request_expected");
      forwarded.push(request);
      return new Response("{}", { status: 200 });
    };
    const providerProfile = Object.freeze({
      credentialProfileKey: "ecr001_wp15_live",
      apiKey: "synthetic-test-key",
      organization: targetIdentity.organizationId,
      project: targetIdentity.projectId,
      timeoutMs: 25_000,
    });
    const guard = createEcr001Wp15LiveShortDispatchGuard({
      downstreamFetch,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
    });

    for (const [model] of [
      ["gpt-5.6-luna", "high"],
      ["gpt-5.6-sol", "medium"],
    ] as const) {
      for (let index = 0; index < 4; index += 1) {
        const count = requestFor({
          url: "https://api.openai.com/v1/responses/input_tokens",
          model,
          endpoint: "count",
        });
        await guard.fetch(count.request);
        expect(await forwarded.at(-1)?.clone().text()).toBe(
          count.serializedBody,
        );

        const generation = requestFor({
          url: "https://api.openai.com/v1/responses",
          model,
          endpoint: "generation",
        });
        await guard.fetch(generation.request);
        expect(await forwarded.at(-1)?.clone().text()).toBe(
          generation.serializedBody,
        );
        expect(forwarded.at(-1)?.redirect).toBe("manual");
        expect(generation.request.signal).toBe(forwarded.at(-1)?.signal);
      }
      await expect(
        guard.fetch(
          requestFor({
            url: "https://api.openai.com/v1/responses/input_tokens",
            model,
            endpoint: "count",
          }).request,
        ),
      ).rejects.toThrow("ecr001_wp15_live_count_limit_reached");
      await expect(
        guard.fetch(
          requestFor({
            url: "https://api.openai.com/v1/responses",
            model,
            endpoint: "generation",
          }).request,
        ),
      ).rejects.toThrow("ecr001_wp15_live_generation_limit_reached");
    }

    expect(guard.snapshot()).toMatchObject({
      requestCount: 16,
      countCalls: 8,
      generations: 8,
      countByModel: { "gpt-5.6-luna": 4, "gpt-5.6-sol": 4 },
      generationsByModel: { "gpt-5.6-luna": 4, "gpt-5.6-sol": 4 },
    });
    expect(forwarded).toHaveLength(16);
  });

  it("narrows the Personal revision transport to Luna High and four calls per endpoint", async () => {
    const downstreamFetch = vi.fn(async () => new Response("{}"));
    const providerProfile = Object.freeze({
      credentialProfileKey: "ecr001_wp15_live",
      apiKey: "synthetic-test-key",
      organization: targetIdentity.organizationId,
      project: targetIdentity.projectId,
      timeoutMs: 25_000,
    });
    const guard = createEcr001Wp15LiveShortDispatchGuard({
      downstreamFetch,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
      caseSelection: "personal_assistant_revision",
    });

    await expect(
      guard.fetch(
        requestFor({
          url: inputTokensUrl,
          model: "gpt-5.6-sol",
          endpoint: "count",
        }).request,
      ),
    ).rejects.toThrow("ecr001_wp15_live_model_profile_rejected");
    await expect(
      guard.fetch(
        requestFor({
          url: inputTokensUrl,
          model: "gpt-5.6-luna",
          endpoint: "count",
          reasoningEffort: "medium",
        }).request,
      ),
    ).rejects.toThrow("ecr001_wp15_live_model_profile_rejected");

    for (let index = 0; index < 4; index += 1) {
      await guard.fetch(
        requestFor({
          url: inputTokensUrl,
          model: "gpt-5.6-luna",
          endpoint: "count",
        }).request,
      );
      await guard.fetch(
        requestFor({
          url: responsesUrl,
          model: "gpt-5.6-luna",
          endpoint: "generation",
        }).request,
      );
    }
    await expect(
      guard.fetch(
        requestFor({
          url: inputTokensUrl,
          model: "gpt-5.6-luna",
          endpoint: "count",
        }).request,
      ),
    ).rejects.toThrow("ecr001_wp15_live_count_limit_reached");
    await expect(
      guard.fetch(
        requestFor({
          url: responsesUrl,
          model: "gpt-5.6-luna",
          endpoint: "generation",
        }).request,
      ),
    ).rejects.toThrow("ecr001_wp15_live_generation_limit_reached");

    expect(guard.snapshot()).toMatchObject({
      requestCount: 8,
      countCalls: 4,
      generations: 4,
      countByModel: { "gpt-5.6-luna": 4, "gpt-5.6-sol": 0 },
      generationsByModel: { "gpt-5.6-luna": 4, "gpt-5.6-sol": 0 },
    });
    expect(downstreamFetch).toHaveBeenCalledTimes(8);
  });

  it("rejects non-approved destinations and requests after expiry before forwarding", async () => {
    const downstreamFetch = vi.fn(async () => new Response("{}"));
    const providerProfile = Object.freeze({
      credentialProfileKey: "ecr001_wp15_live",
      apiKey: "synthetic-test-key",
      organization: targetIdentity.organizationId,
      project: targetIdentity.projectId,
      timeoutMs: 25_000,
    });
    const liveGuard = createEcr001Wp15LiveShortDispatchGuard({
      downstreamFetch,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
    });
    const foreign = requestFor({
      url: "https://example.invalid/v1/responses",
      model: "gpt-5.6-luna",
      endpoint: "generation",
    });
    await expect(liveGuard.fetch(foreign.request)).rejects.toThrow(
      "ecr001_wp15_live_request_scope_rejected",
    );
    const expiredGuard = createEcr001Wp15LiveShortDispatchGuard({
      downstreamFetch,
      providerProfile,
      now: () => new Date("2026-12-01T00:00:00.000Z"),
      expiresAt: "2026-12-02T00:00:00.000Z",
    });
    const allowedShape = requestFor({
      url: "https://api.openai.com/v1/responses",
      model: "gpt-5.6-luna",
      endpoint: "generation",
    });
    await expect(expiredGuard.fetch(allowedShape.request)).rejects.toThrow(
      "ecr001_wp15_live_authorization_expired",
    );
    expect(downstreamFetch).not.toHaveBeenCalled();
    expect(liveGuard.snapshot().requestCount).toBe(0);
    expect(expiredGuard.snapshot().requestCount).toBe(0);
  });

  it("guards a Shared long-history summary before allowing reply and tool continuation", async () => {
    const summaryOutputTokenCap = 2_400;
    const sharedInput = sharedLongWireInput();
    const sharedProfile = {
      ...sharedInput.profile,
      requestedModel: "gpt-5.6-sol",
      maxOutputTokens: 800,
      serviceTier: "default" as const,
    };
    const summaryProfile = {
      ...sharedProfile,
      maxOutputTokens: summaryOutputTokenCap,
      responseFormat: "plain_text" as const,
    };
    const summaryRequest = buildOpenAISummaryResponseRequest(
      {
        systemPrompt: "Summarize only the supplied shared Room history.",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Maya and Daniel compared two options." },
            ],
            timestamp: 1,
          },
        ],
      },
      summaryProfile,
      summaryOutputTokenCap,
      sharedInput.safetyIdentifier,
    );
    const summaryBody = await sdkSerializedBody(summaryRequest);

    const replyNativeRequest = buildConversationResponseRequest({
      ...sharedInput,
      profile: sharedProfile,
    });
    const replyPreview =
      createInitialConversationRequestPreview(replyNativeRequest);
    const replyBody = await sdkSerializedBody(
      JSON.parse(
        replyPreview.serializedRequest,
      ) as ResponseCreateParamsNonStreaming,
    );

    const toolCallId = "wp15-long-search-call-1";
    const firstHumanMessage = sharedInput.snapshot.messages.find(
      (message) => message.role === "user" && message.sourceRef !== null,
    );
    if (
      firstHumanMessage?.sourceRef === null ||
      firstHumanMessage === undefined
    ) {
      throw new Error("shared_tool_fixture_source_missing");
    }
    const toolResult = {
      callId: toolCallId,
      status: "ok",
      items: [
        {
          ref: firstHumanMessage.sourceRef,
          text: firstHumanMessage.content,
          isExcerpt: false,
          nextCursor: null,
        },
      ],
      nextCursor: null,
      truncated: false,
      reason: null,
    };
    const toolInput = {
      ...sharedInput,
      snapshot: {
        ...sharedInput.snapshot,
        messages: [
          ...sharedInput.snapshot.messages.filter(
            (message) => message.role !== "assistant",
          ),
          {
            id: "wp15-long-tool-call-message",
            role: "assistant" as const,
            sourceRef: null,
            speakerId: null,
            content: "",
            toolCalls: [
              {
                callId: toolCallId,
                operationId: sharedInput.turn.operationId,
                attemptId: "wp15-long-tool-attempt-1",
                name: "search_history" as const,
                arguments: { query: "the earlier comparison", cursor: null },
                scopeDigest: sharedInput.scope.scopeDigest,
              },
            ],
            toolCallId: null,
          },
          {
            id: "wp15-long-tool-result-message",
            role: "tool" as const,
            sourceRef: null,
            speakerId: null,
            content: JSON.stringify(toolResult),
            toolCalls: [],
            toolCallId,
          },
        ],
      },
    };
    const toolNativeRequest = buildConversationResponseRequest({
      ...toolInput,
      profile: sharedProfile,
    });
    const toolPreview =
      createInitialConversationRequestPreview(toolNativeRequest);
    const toolBody = await sdkSerializedBody(
      JSON.parse(
        toolPreview.serializedRequest,
      ) as ResponseCreateParamsNonStreaming,
    );
    expect(nativeLongProjection(toolBody).kind).toBe("native_reply");
    expect(toolBody).toContain('"function_call_output"');

    const countLimitRefused = vi.fn();
    const providerProfile = Object.freeze({
      credentialProfileKey: "ecr001_wp15_live",
      apiKey: "synthetic-test-key",
      organization: targetIdentity.organizationId,
      project: targetIdentity.projectId,
      timeoutMs: 25_000,
    });
    const forwarded: Request[] = [];
    const downstreamFetch: typeof globalThis.fetch = async (request) => {
      if (!(request instanceof Request)) throw new Error("request_expected");
      forwarded.push(request);
      return new Response("{}", { status: 200 });
    };
    const guard = createEcr001Wp15LiveSharedLongDispatchGuard({
      downstreamFetch,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
      summaryOutputTokenCap,
      maxCountCalls: 7,
      onCountLimitReached: countLimitRefused,
    });
    const makeRequest = (url: string, body: string, signal?: AbortSignal) =>
      new Request(url, {
        method: "POST",
        headers: {
          authorization: "Bearer synthetic-test-key",
          "openai-organization": targetIdentity.organizationId,
          "openai-project": targetIdentity.projectId,
        },
        body,
        redirect: "manual",
        ...(signal === undefined ? {} : { signal }),
      });
    const countRequestFor = (serializedGeneration: string) => {
      const projection = nativeLongProjection(serializedGeneration);
      return makeRequest(
        inputTokensUrl,
        JSON.stringify(projection.countRequest),
      );
    };
    const controller = new AbortController();
    const generationRequests: Request[] = [];
    const generationRequest = (body: string) => {
      const request = makeRequest(responsesUrl, body, controller.signal);
      generationRequests.push(request);
      return request;
    };

    await guard.fetch(countRequestFor(summaryBody));
    await guard.fetch(generationRequest(summaryBody));
    await guard.fetch(countRequestFor(replyBody));
    await guard.fetch(generationRequest(replyBody));
    expect(guard.snapshot()).toMatchObject({
      requestCount: 4,
      countCalls: 2,
      generations: 2,
    });
    await guard.fetch(countRequestFor(toolBody));
    await guard.fetch(generationRequest(toolBody));
    await guard.fetch(countRequestFor(replyBody));
    await guard.fetch(generationRequest(replyBody));
    await guard.fetch(countRequestFor(summaryBody));
    await guard.fetch(countRequestFor(toolBody));
    await guard.fetch(countRequestFor(replyBody));

    await expect(guard.fetch(countRequestFor(replyBody))).rejects.toThrow(
      "ecr001_wp15_live_count_limit_reached",
    );
    await expect(guard.fetch(generationRequest(replyBody))).rejects.toThrow(
      "ecr001_wp15_live_generation_limit_reached",
    );
    expect(guard.snapshot()).toMatchObject({
      requestCount: 11,
      countCalls: 7,
      generations: 4,
      countByModel: { "gpt-5.6-luna": 0, "gpt-5.6-sol": 7 },
      generationsByModel: { "gpt-5.6-luna": 0, "gpt-5.6-sol": 4 },
    });
    expect(countLimitRefused).toHaveBeenCalledTimes(1);
    expect(forwarded).toHaveLength(11);
    expect(
      await Promise.all(
        forwarded
          .filter((request) => request.url.endsWith("/responses"))
          .map((request) => request.clone().text()),
      ),
    ).toEqual([summaryBody, replyBody, toolBody, replyBody]);
    expect(forwarded.every((request) => request.redirect === "manual")).toBe(
      true,
    );
    expect(forwarded.filter((request) => request.url === responsesUrl)).toEqual(
      generationRequests.slice(0, 4),
    );

    const negativeDownstream = vi.fn(async () => new Response("{}"));
    const replyFirstGuard = createEcr001Wp15LiveSharedLongDispatchGuard({
      downstreamFetch: negativeDownstream,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
      summaryOutputTokenCap,
      maxCountCalls: 7,
    });
    await expect(
      replyFirstGuard.fetch(
        makeRequest("https://api.openai.com/v1/responses", replyBody),
      ),
    ).rejects.toThrow("ecr001_wp15_live_long_generation_rejected");
    expect(replyFirstGuard.snapshot().requestCount).toBe(0);

    const overCap = summaryOutputTokenCap + 1;
    const mismatchedCapRequest = buildOpenAISummaryResponseRequest(
      {
        systemPrompt: "Summarize only the supplied shared Room history.",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Maya and Daniel compared two options." },
            ],
            timestamp: 1,
          },
        ],
      },
      { ...summaryProfile, maxOutputTokens: overCap },
      overCap,
      sharedInput.safetyIdentifier,
    );
    const mismatchedCapBody = await sdkSerializedBody(mismatchedCapRequest);
    const mismatchedCapGuard = createEcr001Wp15LiveSharedLongDispatchGuard({
      downstreamFetch: negativeDownstream,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
      summaryOutputTokenCap,
      maxCountCalls: 7,
    });
    await expect(
      mismatchedCapGuard.fetch(
        makeRequest("https://api.openai.com/v1/responses", mismatchedCapBody),
      ),
    ).rejects.toThrow("ecr001_wp15_live_long_generation_rejected");
    expect(mismatchedCapGuard.snapshot().requestCount).toBe(0);

    const lunaInput = sharedLongWireInput();
    const lunaNativeRequest = buildConversationResponseRequest({
      ...lunaInput,
      profile: {
        ...lunaInput.profile,
        requestedModel: "gpt-5.6-luna",
        maxOutputTokens: 800,
        reasoningEffort: "high",
        serviceTier: "default",
      },
    });
    const lunaPreview =
      createInitialConversationRequestPreview(lunaNativeRequest);
    const lunaBody = await sdkSerializedBody(
      JSON.parse(
        lunaPreview.serializedRequest,
      ) as ResponseCreateParamsNonStreaming,
    );
    const wrongModelGuard = createEcr001Wp15LiveSharedLongDispatchGuard({
      downstreamFetch: negativeDownstream,
      providerProfile,
      now: () => now,
      expiresAt: "2026-11-14T13:00:00.000Z",
      summaryOutputTokenCap,
      maxCountCalls: 7,
    });
    await expect(
      wrongModelGuard.fetch(
        makeRequest("https://api.openai.com/v1/responses", lunaBody),
      ),
    ).rejects.toThrow("ecr001_wp15_live_model_profile_rejected");
    expect(wrongModelGuard.snapshot().requestCount).toBe(0);
    expect(negativeDownstream).not.toHaveBeenCalled();
  });
});
