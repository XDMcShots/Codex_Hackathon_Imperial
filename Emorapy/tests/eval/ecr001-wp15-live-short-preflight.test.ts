import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  openEcr001Wp15LiveShortReceipt,
  validateEcr001Wp15LiveShortApproval,
  type Ecr001Wp15LiveShortApprovalInput,
  type Ecr001Wp15LiveShortExpectedScope,
} from "../../scripts/evaluation/ecr001-wp15-live-short-preflight";
import {
  openEcr001Wp15LiveSharedLongReceipt,
  validateEcr001Wp15LiveSharedLongApproval,
  type Ecr001Wp15LiveSharedLongApprovalInput,
} from "../../scripts/evaluation/ecr001-wp15-live-shared-long-preflight";
import { ecr001Wp15LiveShortPriceVersion } from "../../scripts/evaluation/ecr001-wp15-live-short-candidate";
import {
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongExactSourceCaseId,
  ecr001Wp15SharedLongExactSourceMaterialDigest,
  ecr001Wp15SharedLongMaterialDigest,
  ecr001Wp15SharedLongPolicyDigest,
} from "../../scripts/evaluation/ecr001-wp15-shared-long-case-material";

const sourceManifestDigest = "a".repeat(64);
const personalMaterialDigest = "b".repeat(64);
const personalRevisionMaterialDigest = "9".repeat(64);
const sharedMaterialDigest = "c".repeat(64);
const projectKeyDigest = "d".repeat(64);
const credentialProfileLocatorDigest = "e".repeat(64);
const trustedPriceVersion = "ecr001-wp15-d4-price-2026-11-13";
const observedAt = "2026-11-13T12:00:00.000Z";

const expectedScope = Object.freeze({
  sourceManifestDigest,
  caseBindings: Object.freeze([
    Object.freeze({
      caseId: "personal_assistant_anchor" as const,
      materialDigest: personalMaterialDigest,
    }),
    Object.freeze({
      caseId: "shared_speaker_handoff" as const,
      materialDigest: sharedMaterialDigest,
    }),
  ]) as Ecr001Wp15LiveShortApprovalInput["expectedScope"]["caseBindings"],
  projectKeyDigest,
  credentialProfileLocatorDigest,
  priceVersion: trustedPriceVersion,
});
const personalRevisionExpectedScope: Ecr001Wp15LiveShortExpectedScope =
  Object.freeze({
    sourceManifestDigest,
    caseBindings: Object.freeze([
      Object.freeze({
        caseId: "personal_assistant_revision" as const,
        materialDigest: personalRevisionMaterialDigest,
      }),
    ] as const),
    projectKeyDigest,
    credentialProfileLocatorDigest,
    priceVersion: trustedPriceVersion,
  });

const sharedLongBatchId = "wp15-live-shared-long-001";
const sharedLongExpectedScope = Object.freeze({
  caseId: ecr001Wp15SharedLongCaseId,
  materialDigest: ecr001Wp15SharedLongMaterialDigest,
  policyDigest: ecr001Wp15SharedLongPolicyDigest,
  sourceManifestDigest: "f".repeat(64),
  projectKeyDigest,
  credentialProfileLocatorDigest,
  priceVersion: ecr001Wp15LiveShortPriceVersion,
});
const sharedLongExactSourceExpectedScope = Object.freeze({
  ...sharedLongExpectedScope,
  caseId: ecr001Wp15SharedLongExactSourceCaseId,
  materialDigest: ecr001Wp15SharedLongExactSourceMaterialDigest,
});

function approvalRecord(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "ecr001_wp15_live_short_approval/1",
    batchId: "wp15-live-short-001",
    approvedAt: "2026-11-13T11:00:00.000Z",
    expiresAt: "2026-11-13T13:00:00.000Z",
    approvalRef: "review-2026-11-13-owner-1",
    sourceManifestDigest,
    caseBindings: [
      {
        caseId: "personal_assistant_anchor",
        materialDigest: personalMaterialDigest,
      },
      {
        caseId: "shared_speaker_handoff",
        materialDigest: sharedMaterialDigest,
      },
    ],
    projectKeyDigest,
    credentialProfileLocatorDigest,
    priceVersion: trustedPriceVersion,
    maxSpendNanoUsd: 629_024_000,
    maxCountCalls: 8,
    maxGenerations: 8,
    ...overrides,
  };
}

function personalRevisionApprovalRecord(
  overrides: Record<string, unknown> = {},
) {
  return approvalRecord({
    batchId: "wp15-live-personal-revision-001",
    caseBindings: [
      {
        caseId: "personal_assistant_revision",
        materialDigest: personalRevisionMaterialDigest,
      },
    ],
    maxSpendNanoUsd: 30_624_000,
    maxCountCalls: 4,
    maxGenerations: 4,
    ...overrides,
  });
}

function sharedLongApprovalRecord(
  overrides: Record<string, unknown> = {},
  scope: Ecr001Wp15LiveSharedLongApprovalInput["expectedScope"] = sharedLongExpectedScope,
) {
  return {
    schemaVersion: "ecr001_wp15_live_shared_long_approval/1",
    batchId: sharedLongBatchId,
    approvedAt: "2026-11-13T11:00:00.000Z",
    expiresAt: "2026-11-13T13:00:00.000Z",
    approvalRef: "review-2026-11-13-owner-long-1",
    ...scope,
    maxSpendNanoUsd: 633_600_000,
    maxCountCalls: 7,
    maxGenerations: 4,
    ...overrides,
  };
}

function encodeApproval(record: unknown): Buffer {
  return Buffer.from(JSON.stringify(record), "utf8");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function approvalInput(
  overrides: Partial<Ecr001Wp15LiveShortApprovalInput> = {},
) {
  const approvalRecordBytes = encodeApproval(approvalRecord());
  return {
    approvalRecordBytes,
    trustedApprovalDigest: sha256(approvalRecordBytes),
    observedAt,
    expectedScope,
    ...overrides,
  } satisfies Ecr001Wp15LiveShortApprovalInput;
}

function personalRevisionApprovalInput(
  record: unknown = personalRevisionApprovalRecord(),
  overrides: Partial<Ecr001Wp15LiveShortApprovalInput> = {},
) {
  const approvalRecordBytes = encodeApproval(record);
  return {
    approvalRecordBytes,
    trustedApprovalDigest: sha256(approvalRecordBytes),
    observedAt,
    expectedScope: personalRevisionExpectedScope,
    ...overrides,
  } satisfies Ecr001Wp15LiveShortApprovalInput;
}

function sharedLongApprovalInput(
  record: unknown = sharedLongApprovalRecord(),
  overrides: Partial<Ecr001Wp15LiveSharedLongApprovalInput> = {},
  expectedScope: Ecr001Wp15LiveSharedLongApprovalInput["expectedScope"] = sharedLongExpectedScope,
) {
  const approvalRecordBytes = encodeApproval(record);
  return {
    approvalRecordBytes,
    trustedApprovalDigest: sha256(approvalRecordBytes),
    observedAt,
    expectedScope,
    ...overrides,
  } satisfies Ecr001Wp15LiveSharedLongApprovalInput;
}

function temporaryRepositoryRoot(batchId = "wp15-live-short-001") {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "ecr001-wp15-live-preflight-")),
  );
  const receiptDirectory = join(
    root,
    "output",
    "model-evals",
    "ecr001-d4",
    "live-receipts",
  );
  return Object.freeze({
    root,
    receiptDirectory,
    receiptPath: join(receiptDirectory, `${batchId}.jsonl`),
    cleanup: () => {
      if (existsSync(join(receiptDirectory, `${batchId}.jsonl`))) {
        unlinkSync(join(receiptDirectory, `${batchId}.jsonl`));
      }
      for (const path of [
        receiptDirectory,
        join(root, "output", "model-evals", "ecr001-d4"),
        join(root, "output", "model-evals"),
        join(root, "output"),
        root,
      ]) {
        if (existsSync(path)) rmdirSync(path);
      }
    },
  });
}

function readReceiptHeader(path: string): Record<string, unknown> {
  const firstLine = readFileSync(path, "utf8").split("\n", 1)[0];
  return JSON.parse(firstLine ?? "null") as Record<string, unknown>;
}

describe("WP15 D4 one-shot live short preflight", () => {
  it("accepts the exact trusted approval bytes and the fixed eight-slot scope", () => {
    const input = approvalInput();

    expect(validateEcr001Wp15LiveShortApproval(input)).toEqual({
      status: "ready",
      scope: {
        batchId: "wp15-live-short-001",
        approvalRef: "review-2026-11-13-owner-1",
        approvalDigest: input.trustedApprovalDigest,
        sourceManifestDigest,
        caseBindings: [
          {
            caseId: "personal_assistant_anchor",
            materialDigest: personalMaterialDigest,
          },
          {
            caseId: "shared_speaker_handoff",
            materialDigest: sharedMaterialDigest,
          },
        ],
        projectKeyDigest,
        credentialProfileLocatorDigest,
        priceVersion: trustedPriceVersion,
        approvedAt: "2026-11-13T11:00:00.000Z",
        expiresAt: "2026-11-13T13:00:00.000Z",
        maxSpendNanoUsd: 629_024_000,
        maxCountCalls: 8,
        maxGenerations: 8,
      },
    });
  });

  it("accepts a single Personal revision binding with its exact four-slot reserve", () => {
    const input = personalRevisionApprovalInput();
    expect(validateEcr001Wp15LiveShortApproval(input)).toEqual({
      status: "ready",
      scope: {
        batchId: "wp15-live-personal-revision-001",
        approvalRef: "review-2026-11-13-owner-1",
        approvalDigest: input.trustedApprovalDigest,
        sourceManifestDigest,
        caseBindings: [
          {
            caseId: "personal_assistant_revision",
            materialDigest: personalRevisionMaterialDigest,
          },
        ],
        projectKeyDigest,
        credentialProfileLocatorDigest,
        priceVersion: trustedPriceVersion,
        approvedAt: "2026-11-13T11:00:00.000Z",
        expiresAt: "2026-11-13T13:00:00.000Z",
        maxSpendNanoUsd: 30_624_000,
        maxCountCalls: 4,
        maxGenerations: 4,
      },
    });
  });

  it.each([
    [
      "mixed approval under revision scope",
      approvalRecord(),
      personalRevisionExpectedScope,
    ],
    [
      "revision approval under mixed scope",
      personalRevisionApprovalRecord(),
      expectedScope,
    ],
    [
      "revision material digest changed",
      personalRevisionApprovalRecord({
        caseBindings: [
          {
            caseId: "personal_assistant_revision",
            materialDigest: "8".repeat(64),
          },
        ],
      }),
      personalRevisionExpectedScope,
    ],
  ] as const)(
    "rejects %s as an approval scope mismatch",
    (_label, record, scope) => {
      const bytes = encodeApproval(record);
      expect(
        validateEcr001Wp15LiveShortApproval(
          approvalInput({
            approvalRecordBytes: bytes,
            trustedApprovalDigest: sha256(bytes),
            expectedScope: scope,
          }),
        ),
      ).toEqual({ status: "blocked", reason: "approval_scope_mismatch" });
    },
  );

  it.each([
    [
      "unsupported case",
      personalRevisionApprovalRecord({
        caseBindings: [
          {
            caseId: "personal_assistant_anchor",
            materialDigest: personalMaterialDigest,
          },
        ],
      }),
    ],
    [
      "extra case binding",
      personalRevisionApprovalRecord({
        caseBindings: [
          {
            caseId: "personal_assistant_revision",
            materialDigest: personalRevisionMaterialDigest,
          },
          {
            caseId: "shared_speaker_handoff",
            materialDigest: sharedMaterialDigest,
          },
        ],
      }),
    ],
  ] as const)("rejects a revision approval with %s", (_label, record) => {
    const bytes = encodeApproval(record);
    expect(
      validateEcr001Wp15LiveShortApproval(
        personalRevisionApprovalInput(record, {
          approvalRecordBytes: bytes,
          trustedApprovalDigest: sha256(bytes),
        }),
      ),
    ).toMatchObject({ status: "blocked", reason: "approval_record_invalid" });
  });

  it.each([
    ["count limit", { maxCountCalls: 5 }],
    ["generation limit", { maxGenerations: 5 }],
    ["spend limit", { maxSpendNanoUsd: 30_623_999 }],
    ["mixed-batch spend limit", { maxSpendNanoUsd: 629_024_000 }],
  ] as const)(
    "rejects a revision approval with the wrong %s",
    (_label, changes) => {
      const input = personalRevisionApprovalInput(
        personalRevisionApprovalRecord(changes),
      );
      expect(validateEcr001Wp15LiveShortApproval(input)).toEqual({
        status: "blocked",
        reason: "approval_limits_invalid",
      });
    },
  );

  it.each([
    ["source manifest", { sourceManifestDigest: "f".repeat(64) }],
    [
      "Personal material",
      {
        caseBindings: [
          {
            caseId: "personal_assistant_anchor",
            materialDigest: "f".repeat(64),
          },
          {
            caseId: "shared_speaker_handoff",
            materialDigest: sharedMaterialDigest,
          },
        ],
      },
    ],
    [
      "Shared material",
      {
        caseBindings: [
          {
            caseId: "personal_assistant_anchor",
            materialDigest: personalMaterialDigest,
          },
          { caseId: "shared_speaker_handoff", materialDigest: "f".repeat(64) },
        ],
      },
    ],
    ["project", { projectKeyDigest: "f".repeat(64) }],
    ["credential locator", { credentialProfileLocatorDigest: "f".repeat(64) }],
    ["price version", { priceVersion: "other-price-version" }],
  ] as const)(
    "rejects changed %s before creating the receipt directory",
    (_label, scopeChanges) => {
      const temporary = temporaryRepositoryRoot();
      try {
        const result = openEcr001Wp15LiveShortReceipt({
          ...approvalInput(),
          repositoryRoot: temporary.root,
          expectedScope: { ...expectedScope, ...scopeChanges },
        });
        expect(result).toEqual({
          status: "blocked",
          reason: "approval_scope_mismatch",
        });
        expect(existsSync(temporary.receiptDirectory)).toBe(false);
        expect(existsSync(temporary.receiptPath)).toBe(false);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it.each([
    [
      "approval has not started",
      "2026-11-13T10:59:59.999Z",
      "approval_not_yet_valid",
    ],
    ["approval has expired", "2026-11-13T13:00:00.000Z", "approval_expired"],
  ] as const)(
    "rejects when %s before creating a receipt",
    (_label, at, reason) => {
      const temporary = temporaryRepositoryRoot();
      try {
        const result = openEcr001Wp15LiveShortReceipt({
          ...approvalInput({ observedAt: at }),
          repositoryRoot: temporary.root,
        });
        expect(result).toEqual({ status: "blocked", reason });
        expect(existsSync(temporary.receiptDirectory)).toBe(false);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it.each([
    [
      "trusted digest does not match approval bytes",
      approvalRecord(),
      { trustedApprovalDigest: "a".repeat(64) },
    ],
    ["count limit changed", approvalRecord({ maxCountCalls: 9 }), undefined],
    [
      "generation limit changed",
      approvalRecord({ maxGenerations: 9 }),
      undefined,
    ],
    [
      "spend below the required reservation",
      approvalRecord({ maxSpendNanoUsd: 629_023_999 }),
      undefined,
    ],
    [
      "spend exceeds the approved short capacity",
      approvalRecord({ maxSpendNanoUsd: 629_024_001 }),
      undefined,
    ],
    [
      "record contains an unknown field",
      approvalRecord({ operatorNote: "not approved" }),
      undefined,
    ],
    [
      "case bindings are reordered",
      approvalRecord({
        caseBindings: [
          {
            caseId: "shared_speaker_handoff",
            materialDigest: sharedMaterialDigest,
          },
          {
            caseId: "personal_assistant_anchor",
            materialDigest: personalMaterialDigest,
          },
        ],
      }),
      undefined,
    ],
  ] as const)(
    "blocks %s without a receipt path",
    (_label, record, inputOverrides) => {
      const temporary = temporaryRepositoryRoot();
      try {
        const bytes = encodeApproval(record);
        const input = approvalInput({
          approvalRecordBytes: bytes,
          trustedApprovalDigest: sha256(bytes),
          ...(inputOverrides ?? {}),
        });
        const result = openEcr001Wp15LiveShortReceipt({
          ...input,
          repositoryRoot: temporary.root,
        });
        expect(result.status).toBe("blocked");
        expect(existsSync(temporary.receiptDirectory)).toBe(false);
        expect(existsSync(temporary.receiptPath)).toBe(false);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it("rechecks raw approval bytes before opening the fixed derived receipt", () => {
    const temporary = temporaryRepositoryRoot();
    const input = approvalInput();
    const validation = validateEcr001Wp15LiveShortApproval(input);
    expect(validation.status).toBe("ready");

    const mutableApprovalBytes = Buffer.from(input.approvalRecordBytes);
    const changedInput = {
      ...input,
      approvalRecordBytes: mutableApprovalBytes,
    };
    mutableApprovalBytes[0] = mutableApprovalBytes[0]! ^ 1;

    try {
      expect(
        openEcr001Wp15LiveShortReceipt({
          ...changedInput,
          repositoryRoot: temporary.root,
        }),
      ).toEqual({ status: "blocked", reason: "approval_digest_mismatch" });
      expect(existsSync(temporary.receiptDirectory)).toBe(false);
    } finally {
      temporary.cleanup();
    }
  });

  it("rejects a symlink in the fixed receipt ancestry before reaching its target", () => {
    const temporary = temporaryRepositoryRoot();
    const redirected = join(temporary.root, "redirected-output");
    const outputLink = join(temporary.root, "output");
    mkdirSync(redirected, { mode: 0o700 });
    symlinkSync(redirected, outputLink, "dir");
    try {
      expect(
        openEcr001Wp15LiveShortReceipt({
          ...approvalInput(),
          repositoryRoot: temporary.root,
        }),
      ).toEqual({
        status: "blocked",
        reason: "receipt_directory_unavailable",
      });
      expect(existsSync(join(redirected, "model-evals"))).toBe(false);
    } finally {
      unlinkSync(outputLink);
      rmdirSync(redirected);
      temporary.cleanup();
    }
  });

  it("opens one 0600 receipt at the fixed batch path and refuses reuse", () => {
    const temporary = temporaryRepositoryRoot();
    let receipt: ReturnType<typeof openEcr001Wp15LiveShortReceipt> | undefined;
    try {
      const input = approvalInput();
      receipt = openEcr001Wp15LiveShortReceipt({
        ...input,
        repositoryRoot: temporary.root,
      });
      expect(receipt.status, JSON.stringify(receipt)).toBe("opened");
      if (receipt.status !== "opened") throw new Error("receipt_not_opened");
      expect(receipt.receiptPath).toBe(temporary.receiptPath);
      expect(statSync(receipt.receiptPath).mode & 0o777).toBe(0o600);
      expect(readReceiptHeader(receipt.receiptPath)).toEqual({
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId: "wp15-live-short-001",
        sourceDigest: input.trustedApprovalDigest,
      });

      receipt.receipt.close();
      receipt = undefined;
      expect(() =>
        openEcr001Wp15LiveShortReceipt({
          ...input,
          repositoryRoot: temporary.root,
        }),
      ).toThrow("batch_receipt_create_failed");
      expect(
        readFileSync(temporary.receiptPath, "utf8").trim().split("\n"),
      ).toHaveLength(1);
    } finally {
      if (receipt?.status === "opened") receipt.receipt.close();
      temporary.cleanup();
    }
  });

  it("opens the Personal revision approval at the same fixed 0600 receipt path", () => {
    const batchId = "wp15-live-personal-revision-001";
    const temporary = temporaryRepositoryRoot(batchId);
    let receipt: ReturnType<typeof openEcr001Wp15LiveShortReceipt> | undefined;
    try {
      const input = personalRevisionApprovalInput();
      receipt = openEcr001Wp15LiveShortReceipt({
        ...input,
        repositoryRoot: temporary.root,
      });
      expect(receipt.status, JSON.stringify(receipt)).toBe("opened");
      if (receipt.status !== "opened") {
        throw new Error("personal_revision_receipt_not_opened");
      }
      expect(receipt.receiptPath).toBe(temporary.receiptPath);
      expect(statSync(receipt.receiptPath).mode & 0o777).toBe(0o600);
      expect(readReceiptHeader(receipt.receiptPath)).toEqual({
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId,
        sourceDigest: input.trustedApprovalDigest,
      });
      receipt.receipt.close();
      receipt = undefined;
      expect(() =>
        openEcr001Wp15LiveShortReceipt({
          ...input,
          repositoryRoot: temporary.root,
        }),
      ).toThrow("batch_receipt_create_failed");
      expect(
        readFileSync(temporary.receiptPath, "utf8").trim().split("\n"),
      ).toHaveLength(1);
    } finally {
      if (receipt?.status === "opened") receipt.receipt.close();
      temporary.cleanup();
    }
  });
});

describe("WP15 D4 one-shot Shared long preflight", () => {
  it("accepts the candidate's exact seven-field scope and derived four-slot reserve", () => {
    const input = sharedLongApprovalInput();
    expect(validateEcr001Wp15LiveSharedLongApproval(input)).toEqual({
      status: "ready",
      scope: {
        batchId: sharedLongBatchId,
        approvalRef: "review-2026-11-13-owner-long-1",
        approvalDigest: input.trustedApprovalDigest,
        ...sharedLongExpectedScope,
        approvedAt: "2026-11-13T11:00:00.000Z",
        expiresAt: "2026-11-13T13:00:00.000Z",
        maxSpendNanoUsd: 633_600_000,
        maxCountCalls: 7,
        maxGenerations: 4,
      },
    });
  });

  it("accepts the exact-source scope with the original policy and spend ceiling", () => {
    const record = sharedLongApprovalRecord(
      {},
      sharedLongExactSourceExpectedScope,
    );
    const input = sharedLongApprovalInput(
      record,
      {},
      sharedLongExactSourceExpectedScope,
    );

    expect(validateEcr001Wp15LiveSharedLongApproval(input)).toEqual({
      status: "ready",
      scope: {
        batchId: sharedLongBatchId,
        approvalRef: "review-2026-11-13-owner-long-1",
        approvalDigest: input.trustedApprovalDigest,
        ...sharedLongExactSourceExpectedScope,
        approvedAt: "2026-11-13T11:00:00.000Z",
        expiresAt: "2026-11-13T13:00:00.000Z",
        maxSpendNanoUsd: 633_600_000,
        maxCountCalls: 7,
        maxGenerations: 4,
      },
    });
  });

  it.each([
    [
      "proposal approval with exact-source expectation",
      sharedLongApprovalRecord(),
      sharedLongExactSourceExpectedScope,
    ],
    [
      "exact-source approval with proposal expectation",
      sharedLongApprovalRecord({}, sharedLongExactSourceExpectedScope),
      sharedLongExpectedScope,
    ],
    [
      "exact-source approval with a changed material digest",
      sharedLongApprovalRecord(
        { materialDigest: "0".repeat(64) },
        sharedLongExactSourceExpectedScope,
      ),
      sharedLongExactSourceExpectedScope,
    ],
  ] as const)(
    "rejects a cross-case %s before creating a receipt",
    (_label, record, expectedScope) => {
      const temporary = temporaryRepositoryRoot(sharedLongBatchId);
      try {
        const result = openEcr001Wp15LiveSharedLongReceipt({
          ...sharedLongApprovalInput(record, {}, expectedScope),
          repositoryRoot: temporary.root,
        });
        expect(result).toEqual({
          status: "blocked",
          reason: "approval_scope_mismatch",
        });
        expect(existsSync(temporary.receiptDirectory)).toBe(false);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it.each([
    ["case material", { materialDigest: "0".repeat(64) }],
    ["policy", { policyDigest: "0".repeat(64) }],
    ["source manifest", { sourceManifestDigest: "0".repeat(64) }],
    ["project", { projectKeyDigest: "0".repeat(64) }],
    ["credential locator", { credentialProfileLocatorDigest: "0".repeat(64) }],
    ["price version", { priceVersion: "other-price-version" }],
  ] as const)(
    "rejects changed Shared long %s before creating a receipt directory",
    (_label, changes) => {
      const temporary = temporaryRepositoryRoot(sharedLongBatchId);
      try {
        const record = sharedLongApprovalRecord(changes);
        const result = openEcr001Wp15LiveSharedLongReceipt({
          ...sharedLongApprovalInput(record),
          repositoryRoot: temporary.root,
        });
        expect(result).toEqual({
          status: "blocked",
          reason: "approval_scope_mismatch",
        });
        expect(existsSync(temporary.receiptDirectory)).toBe(false);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it.each([
    [
      "unknown approval field",
      sharedLongApprovalRecord({ operatorNote: "not approved" }),
      undefined,
      "approval_record_invalid",
    ],
    [
      "unexpected expected-scope field",
      sharedLongApprovalRecord(),
      {
        expectedScope: {
          ...sharedLongExpectedScope,
          operatorNote: "not approved",
        } as Ecr001Wp15LiveSharedLongApprovalInput["expectedScope"],
      },
      "expected_scope_invalid",
    ],
    [
      "old five-count limit",
      sharedLongApprovalRecord({ maxCountCalls: 5 }),
      undefined,
      "approval_limits_invalid",
    ],
    [
      "count limit above the candidate window",
      sharedLongApprovalRecord({ maxCountCalls: 8 }),
      undefined,
      "approval_limits_invalid",
    ],
    [
      "generation limit",
      sharedLongApprovalRecord({ maxGenerations: 3 }),
      undefined,
      "approval_limits_invalid",
    ],
    [
      "reserved spend",
      sharedLongApprovalRecord({ maxSpendNanoUsd: 633_599_999 }),
      undefined,
      "approval_limits_invalid",
    ],
    [
      "previous four-slot reserve",
      sharedLongApprovalRecord({ maxSpendNanoUsd: 598_400_000 }),
      undefined,
      "approval_limits_invalid",
    ],
    [
      "approval before its start",
      sharedLongApprovalRecord({ approvedAt: "2026-11-13T12:00:00.001Z" }),
      undefined,
      "approval_not_yet_valid",
    ],
    [
      "expired approval",
      sharedLongApprovalRecord({ expiresAt: "2026-11-13T12:00:00.000Z" }),
      undefined,
      "approval_expired",
    ],
  ] as const)(
    "blocks a Shared long %s before creating a receipt",
    (_label, record, inputOverrides, reason) => {
      const temporary = temporaryRepositoryRoot(sharedLongBatchId);
      try {
        const input = sharedLongApprovalInput(
          record,
          inputOverrides ?? undefined,
        );
        expect(
          openEcr001Wp15LiveSharedLongReceipt({
            ...input,
            repositoryRoot: temporary.root,
          }),
        ).toEqual({ status: "blocked", reason });
        expect(existsSync(temporary.receiptDirectory)).toBe(false);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it("opens its own 0600 receipt and preserves a short receipt on cross-kind reuse", () => {
    const longTemporary = temporaryRepositoryRoot(sharedLongBatchId);
    let longReceipt:
      ReturnType<typeof openEcr001Wp15LiveSharedLongReceipt> | undefined;
    try {
      longReceipt = openEcr001Wp15LiveSharedLongReceipt({
        ...sharedLongApprovalInput(),
        repositoryRoot: longTemporary.root,
      });
      expect(longReceipt.status, JSON.stringify(longReceipt)).toBe("opened");
      if (longReceipt.status !== "opened") {
        throw new Error("shared_long_receipt_not_opened");
      }
      expect(longReceipt.receiptPath).toBe(longTemporary.receiptPath);
      expect(statSync(longReceipt.receiptPath).mode & 0o777).toBe(0o600);
      expect(readReceiptHeader(longReceipt.receiptPath)).toEqual({
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId: sharedLongBatchId,
        sourceDigest: longReceipt.scope.approvalDigest,
      });
      longReceipt.receipt.close();
      longReceipt = undefined;
    } finally {
      if (longReceipt?.status === "opened") longReceipt.receipt.close();
      longTemporary.cleanup();
    }

    const batchId = "wp15-live-cross-kind-001";
    const temporary = temporaryRepositoryRoot(batchId);
    let shortReceipt:
      ReturnType<typeof openEcr001Wp15LiveShortReceipt> | undefined;
    try {
      const shortBytes = encodeApproval(approvalRecord({ batchId }));
      const shortInput = approvalInput({
        approvalRecordBytes: shortBytes,
        trustedApprovalDigest: sha256(shortBytes),
      });
      shortReceipt = openEcr001Wp15LiveShortReceipt({
        ...shortInput,
        repositoryRoot: temporary.root,
      });
      expect(shortReceipt.status, JSON.stringify(shortReceipt)).toBe("opened");
      if (shortReceipt.status !== "opened") {
        throw new Error("short_receipt_not_opened");
      }
      shortReceipt.receipt.close();
      shortReceipt = undefined;
      const originalHeader = readFileSync(temporary.receiptPath, "utf8");

      const longBytes = encodeApproval(sharedLongApprovalRecord({ batchId }));
      expect(() =>
        openEcr001Wp15LiveSharedLongReceipt({
          ...sharedLongApprovalInput(sharedLongApprovalRecord({ batchId })),
          repositoryRoot: temporary.root,
        }),
      ).toThrow("batch_receipt_create_failed");
      expect(readFileSync(temporary.receiptPath, "utf8")).toBe(originalHeader);
      expect(readReceiptHeader(temporary.receiptPath)).toEqual({
        schemaVersion: "ecr001_wp15_batch_receipt/1",
        event: "batch_opened",
        batchId,
        sourceDigest: sha256(shortBytes),
      });
      expect(sha256(longBytes)).not.toBe(sha256(shortBytes));
    } finally {
      if (shortReceipt?.status === "opened") shortReceipt.receipt.close();
      temporary.cleanup();
    }
  });
});
