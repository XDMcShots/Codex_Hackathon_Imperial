import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { generateCtx006b1aAuthorizationReport } from "../../scripts/evaluation/ctx006b1a-solo-founder-review-authorization-package";
import {
  appendCtx006b1ProviderAction,
  createCtx006b1ActionLedger,
  ctx006b1AdmitDecision,
  ctx006b1ApprovalEnvelopeVersion,
  ctx006b1ExpectedDependentOperations,
  ctx006b1GateContract,
  ctx006b1GateApprovalStatement,
  ctx006b1GateContractDigest,
  ctx006b1GateVersion,
  ctx006b1HoldDecision,
  ctx006b1LedgerVersion,
  ctx006b1OfficialRevalidationVersion,
  ctx006b1PackageExactSourceCommitSha,
  evaluateCtx006b1Preflight,
  generateCtx006b1GateReport,
  reconcileCtx006b1ActionLedger,
  renderCtx006b1GateReport,
  runCtx006b1ExecutionPreflight,
  type Ctx006b1ActionLedger,
  type Ctx006b1ApprovalEnvelope,
  type Ctx006b1PreflightAdapter,
  type Ctx006b1PreflightContext,
} from "../../scripts/evaluation/ctx006b1-private-paid-wave-execution-gate";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b1-private-paid-wave-execution-gate-report.json",
);
const gateSourceCommitSha = "b".repeat(40);
const binding =
  generateCtx006b1aAuthorizationReport().authorizationPackage
    .requiredApprovalRecord.identityBinding;

function approvalEnvelope(
  overrides: Partial<Ctx006b1ApprovalEnvelope["approval"]> = {},
): Ctx006b1ApprovalEnvelope {
  return {
    version: ctx006b1ApprovalEnvelopeVersion,
    gateContractDigest: ctx006b1GateContractDigest,
    gateSourceCommitSha,
    gateApprovalStatement: ctx006b1GateApprovalStatement,
    gateApprovedByProductOwnerId: "alex_wong",
    gateApprovedBySecurityProviderApproverId: "alex_wong",
    gateApprovedAt: "2026-08-05T12:00:00.000Z",
    approval: {
      authorizationPackageDigest:
        "0b9d856d55da4ec04c0ce51348eda22f036751b4745f22cccc8c766ac5f3d89e",
      exactSourceCommitSha: ctx006b1PackageExactSourceCommitSha,
      productOwnerId: "alex_wong",
      securityProviderApproverId: "alex_wong",
      operatorId: "alex_wong",
      singleReviewerId: "alex_wong",
      organizationIdDigest: binding.organizationIdDigest,
      projectKeyDigest: binding.projectKeyDigest,
      credentialProfileLocatorDigest: binding.credentialProfileLocatorDigest,
      exactMaximumSpendNanoUsd: 99_072_000_000,
      approvedAt: "2026-08-05T12:00:00.000Z",
      executionNotAfter: "2026-08-12T23:59:59.000Z",
      authorizationStatement:
        "authorize_ctx006b_private_paid_fictional_wave_v3_solo_founder_provisional_exactly_as_frozen",
      fictionalOnlyAccepted: true,
      providerDataLifecycleAccepted: true,
      executionTimeOfficialRevalidationAccepted: true,
      singleReviewerProvisionalEvidenceAccepted: true,
      interRaterReliabilityNotClaimedAccepted: true,
      independentReviewBeforeProductionAccepted: true,
      ...overrides,
    },
  };
}

function preflightContext(): Ctx006b1PreflightContext {
  return {
    evaluatedAt: "2026-08-05T12:01:00.000Z",
    currentGateSourceCommitSha: gateSourceCommitSha,
    officialRevalidation: {
      version: ctx006b1OfficialRevalidationVersion,
      checkedAt: "2026-08-05T12:00:30.000Z",
      checkedBy: "alex_wong",
      requestedModel: "gpt-5.6-sol",
      modelAvailableToProject: true,
      responsesEndpoint: "/v1/responses",
      responsesStore: false,
      batchEndpoint: "/v1/responses",
      batchCompletionWindow: "24h",
      batchSingleModelInput: true,
      batchResultJoin: "custom_id_not_file_order",
      batchOutputAutomaticDeletionMaximumDays: 30,
      apiAbuseLogMaximumDaysWithoutApprovedDataControls: 30,
      batchAndFilesZeroDataRetentionEligible: false,
      pricing: {
        currency: "USD",
        contextClass: "standard_at_or_below_272000_input_tokens",
        synchronousInputNanoUsdPerToken: 5_000,
        synchronousOutputNanoUsdPerToken: 30_000,
        batchInputNanoUsdPerToken: 2_500,
        batchOutputNanoUsdPerToken: 15_000,
      },
      sourceUrls: [
        "https://developers.openai.com/api/docs/guides/batch",
        "https://developers.openai.com/api/docs/guides/your-data",
        "https://developers.openai.com/api/docs/pricing",
      ],
    },
  };
}

function adapter(
  options: { files?: number; batches?: number; bindingOk?: boolean } = {},
) {
  const calls: string[] = [];
  const value: Ctx006b1PreflightAdapter = {
    async probeIdentity() {
      calls.push("identity_probe");
      return options.bindingOk === false
        ? {
            ...binding,
            projectKeyDigest: "0".repeat(64),
            returnedModel: "gpt-5.6-sol",
          }
        : { ...binding, returnedModel: "gpt-5.6-sol" };
    },
    async listBatchFiles() {
      calls.push("files_list");
      return { count: options.files ?? 0, exhaustive: true };
    },
    async listBatches() {
      calls.push("batches_list");
      return { count: options.batches ?? 0, exhaustive: true };
    },
  };
  return { calls, adapter: value };
}

async function readyLedger() {
  const fake = adapter();
  const preflight = await runCtx006b1ExecutionPreflight(
    approvalEnvelope(),
    preflightContext(),
    fake.adapter,
  );
  return createCtx006b1ActionLedger(preflight, gateSourceCommitSha);
}

function appendSetup(ledger: Ctx006b1ActionLedger, deleteOwned = true) {
  const owned = ["1".repeat(64), "2".repeat(64)] as const;
  const batchDigest = "3".repeat(64);
  let next = appendCtx006b1ProviderAction(
    ledger,
    {
      actionClass: "files_create",
      operationId: "create_input_file",
      resourceIdDigest: owned[0],
      controlDigest: ctx006b1GateContract.batchInputArtifactDigest,
    },
    "succeeded",
  );
  next = appendCtx006b1ProviderAction(
    next,
    {
      actionClass: "batches_create",
      operationId: "create_root_batch",
      resourceIdDigest: batchDigest,
      controlDigest: ctx006b1GateContract.batchManifestDigest,
    },
    "succeeded",
  );
  next = appendCtx006b1ProviderAction(
    next,
    {
      actionClass: "batches_retrieve",
      operationId: "poll_root_batch_01",
      resourceIdDigest: batchDigest,
      producedResourceDigests: [owned[1]],
      batchCompletedRootCount: 96,
      batchFailedRootCount: 0,
    },
    "succeeded",
  );
  next = appendCtx006b1ProviderAction(
    next,
    {
      actionClass: "files_content",
      operationId: "ingest_batch_output",
      resourceIdDigest: owned[1],
    },
    "succeeded",
    { inputTokens: 1, outputTokens: 1, nanoUsd: 17_500 },
  );
  if (!deleteOwned) return { ledger: next, owned };
  for (const [index, digest] of owned.entries()) {
    next = appendCtx006b1ProviderAction(
      next,
      {
        actionClass: "files_delete",
        operationId: `delete_owned_file_${index + 1}`,
        resourceIdDigest: digest,
      },
      "succeeded",
    );
  }
  return { ledger: next, owned };
}

describe("CTX-006B1B solo-founder package-v3 execution-gate rebind", () => {
  it("[EMO-CTX-EVAL-036] binds only package v3, exact source, spend, and official contracts", () => {
    const report = generateCtx006b1GateReport();
    expect(report.gateContract).toMatchObject({
      version: ctx006b1GateVersion,
      packageVersion: "ctx006b.private_paid_authorization_package.v3",
      packageExactSourceCommitSha: ctx006b1PackageExactSourceCommitSha,
      maximumSpendNanoUsd: 99_072_000_000,
      maximumProviderCalls: 397,
      maximumDependentResponses: 240,
      batchRootAttempts: 96,
      retries: 0,
      replacementBatchJobs: 0,
      realUserDataAllowed: false,
      productionChangeAllowed: false,
    });
    expect(ctx006b1OfficialRevalidationVersion).toBe(
      "ctx006b1.official_contract_revalidation.v1",
    );
    expect(ctx006b1LedgerVersion).toBe(
      "ctx006b1.private_paid_wave_action_ledger.v1",
    );
    expect(report.currentState.decision).toBe(ctx006b1HoldDecision);
    expect(report.nextAdmissibleState.decision).toBe(ctx006b1AdmitDecision);
  });

  it("[EMO-CTX-EVAL-037] performs zero adapter calls without a positive envelope", async () => {
    const fake = adapter();
    const result = await runCtx006b1ExecutionPreflight(
      null,
      preflightContext(),
      fake.adapter,
    );
    expect(result).toMatchObject({
      decision: "blocked_before_provider_preflight",
      providerCallsPerformed: 0,
      providerResourcesCreated: 0,
    });
    expect(fake.calls).toEqual([]);
  });

  it("[EMO-CTX-EVAL-037] accepts truthful role reuse and rejects missing claim limits, source drift, and stale official evidence", () => {
    expect(
      evaluateCtx006b1Preflight(approvalEnvelope(), preflightContext()),
    ).toMatchObject({ authorized: true, reasons: [] });
    const missingClaimLimit = {
      ...approvalEnvelope(),
      approval: {
        ...approvalEnvelope().approval,
        singleReviewerProvisionalEvidenceAccepted: false,
      },
    };
    expect(
      evaluateCtx006b1Preflight(missingClaimLimit, preflightContext()).reasons,
    ).toContain("positive_approval_envelope_invalid");
    expect(
      evaluateCtx006b1Preflight(approvalEnvelope(), {
        ...preflightContext(),
        currentGateSourceCommitSha: "c".repeat(40),
      }).reasons,
    ).toContain("gate_source_commit_mismatch");
    const stale = preflightContext();
    expect(
      evaluateCtx006b1Preflight(approvalEnvelope(), {
        ...stale,
        evaluatedAt: "2026-08-05T19:00:31.000Z",
      }).reasons,
    ).toContain("official_contract_revalidation_stale_or_unowned");
  });

  it("[EMO-CTX-EVAL-038] rejects historical envelopes and admits only matching identity with empty exhaustive inventory", async () => {
    const historicalEnvelope = {
      ...approvalEnvelope(),
      version: "ctx006b1.private_paid_wave_approval_envelope.v1",
      approval: {
        ...approvalEnvelope().approval,
        authorizationPackageDigest:
          "7886fe2bb26aa0da93e03c9b358e96f098a9c1e4a8b045323416500c05b3e1f5",
        authorizationStatement:
          "authorize_ctx006b0_private_paid_fictional_wave_v2_exactly_as_frozen",
      },
    };
    const historicalAdapter = adapter();
    const denied = await runCtx006b1ExecutionPreflight(
      historicalEnvelope,
      preflightContext(),
      historicalAdapter.adapter,
    );
    expect(denied).toMatchObject({
      decision: "blocked_before_provider_preflight",
      providerCallsPerformed: 0,
    });
    expect(historicalAdapter.calls).toEqual([]);
    const fake = adapter();
    const result = await runCtx006b1ExecutionPreflight(
      approvalEnvelope(),
      preflightContext(),
      fake.adapter,
    );
    expect(result).toMatchObject({
      decision: "ready_to_create_first_provider_resource",
      reasons: [],
      providerCallsPerformed: 3,
      providerResourcesCreated: 0,
    });
    expect(fake.calls).toEqual([
      "identity_probe",
      "files_list",
      "batches_list",
    ]);
  });

  it("[EMO-CTX-EVAL-038] preserves fail-closed provider identity and inventory semantics", async () => {
    const fake = adapter({ files: 1, bindingOk: false });
    const result = await runCtx006b1ExecutionPreflight(
      approvalEnvelope(),
      preflightContext(),
      fake.adapter,
    );
    expect(result.decision).toBe("blocked_on_provider_identity_or_inventory");
    expect(result.reasons).toEqual([
      "dedicated_project_file_inventory_not_empty_or_incomplete",
      "provider_identity_probe_mismatch",
    ]);
    expect(result.providerResourcesCreated).toBe(0);
  });

  it("[EMO-CTX-EVAL-039] preserves action order, unique operations, and owned deletion", async () => {
    const ledger = await readyLedger();
    expect(ledger.version).toBe(ctx006b1LedgerVersion);
    expect(() =>
      appendCtx006b1ProviderAction(
        ledger,
        { actionClass: "batches_create", operationId: "too_early" },
        "succeeded",
      ),
    ).toThrow(/action_order_invalid/);
    const created = appendCtx006b1ProviderAction(
      ledger,
      {
        actionClass: "files_create",
        operationId: "create_input_file",
        resourceIdDigest: "1".repeat(64),
        controlDigest: ctx006b1GateContract.batchInputArtifactDigest,
      },
      "succeeded",
    );
    expect(() =>
      appendCtx006b1ProviderAction(
        created,
        {
          actionClass: "files_create",
          operationId: "another_file",
          resourceIdDigest: "4".repeat(64),
          controlDigest: ctx006b1GateContract.batchInputArtifactDigest,
        },
        "succeeded",
      ),
    ).toThrow(/action_class_limit_exceeded/);
    expect(() =>
      appendCtx006b1ProviderAction(
        created,
        {
          actionClass: "batches_create",
          operationId: "create_input_file",
          controlDigest: ctx006b1GateContract.batchManifestDigest,
        },
        "succeeded",
      ),
    ).toThrow(/duplicate_operation_forbidden/);
    const beforeDeletion = appendSetup(await readyLedger(), false);
    expect(() =>
      appendCtx006b1ProviderAction(
        beforeDeletion.ledger,
        {
          actionClass: "files_delete",
          operationId: "delete_arbitrary_file",
          resourceIdDigest: "9".repeat(64),
        },
        "succeeded",
      ),
    ).toThrow(/unowned_file_action_forbidden/);
  });

  it("[EMO-CTX-EVAL-039] preserves terminal delivery-unknown semantics with no replay", async () => {
    const ledger = await readyLedger();
    const terminal = appendCtx006b1ProviderAction(
      ledger,
      {
        actionClass: "files_create",
        operationId: "create_input_file",
        controlDigest: ctx006b1GateContract.batchInputArtifactDigest,
      },
      "delivery_unknown",
    );
    expect(terminal.terminal).toBe(true);
    expect(() =>
      appendCtx006b1ProviderAction(
        terminal,
        { actionClass: "batches_create", operationId: "create_root_batch" },
        "succeeded",
      ),
    ).toThrow(/ledger_terminal/);
    const created = appendCtx006b1ProviderAction(
      await readyLedger(),
      {
        actionClass: "files_create",
        operationId: "create_input_file",
        resourceIdDigest: "1".repeat(64),
        controlDigest: ctx006b1GateContract.batchInputArtifactDigest,
      },
      "succeeded",
    );
    const unknownBatch = appendCtx006b1ProviderAction(
      created,
      {
        actionClass: "batches_create",
        operationId: "create_root_batch",
        controlDigest: ctx006b1GateContract.batchManifestDigest,
      },
      "delivery_unknown",
    );
    expect(unknownBatch).toMatchObject({
      terminal: true,
      totals: {
        batchRootAttempts: 96,
        inputTokens: 6_144_000,
        outputTokens: 76_800,
        nanoUsd: 16_512_000_000,
      },
    });
  });

  it("[EMO-CTX-EVAL-039] preserves reconciliation for exactly 48 parents by five generations", async () => {
    const setup = appendSetup(await readyLedger());
    let ledger = setup.ledger;
    for (const operation of ctx006b1ExpectedDependentOperations) {
      ledger = appendCtx006b1ProviderAction(
        ledger,
        {
          actionClass: "responses_create",
          operationId: operation.operationId,
          parentCustomId: operation.parentCustomId,
          generation: operation.generation,
        },
        "succeeded",
        { inputTokens: 1, outputTokens: 1, nanoUsd: 35_000 },
      );
    }
    ledger = appendCtx006b1ProviderAction(
      ledger,
      {
        actionClass: "files_list",
        operationId: "verify_final_file_inventory",
        observedCount: 0,
      },
      "succeeded",
    );
    const result = reconcileCtx006b1ActionLedger(ledger, {
      expectedDependentResponses: 240,
    });
    expect(result).toMatchObject({
      reconciled: true,
      reasons: [],
      dependentResponses: 240,
      batchRootAttempts: 96,
      nanoUsd: 8_417_500,
    });
  });

  it("[EMO-CTX-EVAL-039] preserves incomplete-deletion and dependent-matrix denial", async () => {
    const setup = appendSetup(await readyLedger(), false);
    const result = reconcileCtx006b1ActionLedger(setup.ledger, {
      expectedDependentResponses: 240,
    });
    expect(result.reconciled).toBe(false);
    expect(result.reasons).toEqual([
      "dependent_parent_generation_matrix_incomplete",
      "dependent_response_count_incomplete",
      "owned_resource_deletion_incomplete_or_untrusted",
      "provider_inventory_not_empty",
    ]);
    const forged = {
      ...setup.ledger,
      totals: { ...setup.ledger.totals, providerCalls: 1 },
    } as Ctx006b1ActionLedger;
    expect(
      reconcileCtx006b1ActionLedger(forged, {
        expectedDependentResponses: 240,
      }),
    ).toMatchObject({
      reconciled: false,
      reasons: ["action_ledger_integrity_invalid"],
      providerCalls: 0,
      approvalEnvelopeDigest: null,
    });
  });

  it("[EMO-CTX-EVAL-040] reproduces a deterministic content-safe zero-network golden", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("Network access is forbidden.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const rendered = await renderCtx006b1GateReport();
    expect(rendered).toBe(readFileSync(reportPath, "utf8"));
    expect(rendered).not.toMatch(
      /sk-[A-Za-z0-9]|org-[A-Za-z0-9]|proj_[A-Za-z0-9]/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
