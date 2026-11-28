import { sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";

import { contentFreeCanonicalDigest } from "../../src/server/ai/provider-control/provider-execution-profile";
import type { FrozenConversationRuntimeProviderProfile } from "../../src/server/ai/conversation-runtime/provider-request-binding";
import type { EmorapyDatabase } from "../../src/server/data/database";
import {
  readSharedAiSourceTimeQualificationUsing,
  type SharedAiSourceTimeQualification,
} from "../../src/server/domain/room/shared-ai-source-time-authority";
import {
  readConversationRuntimeProviderProfileQualificationUsing,
  type ConversationRuntimeProviderProfileQualification,
} from "../../src/server/runtime/conversation-runtime-product-provider-planner";
import type { ProductionRuntimeQualificationSetup } from "./production-runtime-preflight";

const sourceShaSchema = /^[a-f0-9]{40}$/;

type RuntimeDescriptor =
  | NonNullable<ProductionRuntimeQualificationSetup["personal"]["descriptor"]>
  | Extract<
      ProductionRuntimeQualificationSetup["shared"],
      { mode: "ecr_v1" }
    >["descriptor"];

type InventoryLane = "personal" | "shared";
type InventoryPurpose =
  | "reply"
  | "summary"
  | "case_maintenance"
  | "case_maintenance_issue_group";
type SharedNativeSetup = Extract<
  ProductionRuntimeQualificationSetup["shared"],
  { mode: "ecr_v1" }
>;
type SharedMaintenanceQualification = NonNullable<
  SharedNativeSetup["caseMaintenance"]
>;
type PublishedIntakeScope = NonNullable<
  SharedMaintenanceQualification["publishedIntake"]
>[number];

const issueGroupPreparationVersion =
  "ecr_case_maintenance_issue_group_v3" as const;

type ActiveProfile = Readonly<{
  lane: InventoryLane;
  purpose: InventoryPurpose;
  descriptor: RuntimeDescriptor;
  providerProfile: FrozenConversationRuntimeProviderProfile;
}>;

type ProfileQualification = Readonly<{
  lane: InventoryLane;
  purpose: InventoryPurpose;
  runtimeRevision: string;
  policyRevision: string;
  configDigest: string;
  profileDigest: string;
  availabilityScopeDigest: string;
  availability: ConversationRuntimeProviderProfileQualification["availability"];
  semantic: ConversationRuntimeProviderProfileQualification["semantic"];
}>;

type AvailabilityScope = Readonly<
  { scopeDigest: string } & ConversationRuntimeProviderProfileQualification["availability"]
>;

export type ProductionRuntimeQualificationRegistrationPlan = Readonly<{
  availabilityScopes: readonly Readonly<{
    scopeDigest: string;
    credentialProfileKey: string;
    projectKeyDigest: string;
    endpointClass: "responses";
  }>[];
  profiles: readonly Readonly<{
    lane: InventoryLane;
    purpose: InventoryPurpose;
    runtimeRevision: string;
    policyRevision: string;
    configDigest: string;
    profileDigest: string;
    availabilityScopeDigest: string;
    providerProfile: FrozenConversationRuntimeProviderProfile;
  }>[];
}>;

export type ProductionRuntimeQualificationInventory = Readonly<{
  schemaVersion: "ecr_r6_qualification_inventory/1";
  sourceSha: string;
  targetDigest: string;
  fixtureNamespace: string;
  personal: Readonly<{
    mode: "legacy" | "ecr_v1";
  }>;
  shared: Readonly<{
    mode: "legacy" | "drain" | "ecr_v1";
    admissionMode?: "enabled" | "paused";
    scopeDigest?: string;
    sourceTime?: SharedAiSourceTimeQualification;
  }>;
  availabilityScopes: readonly AvailabilityScope[];
  profiles: readonly ProfileQualification[];
  state:
    | "qualified"
    | "registrations_needed"
    | "blocked"
    | "no_native_lanes";
  fingerprint: string;
  observedAt: string;
}>;

export type ProductionRuntimeQualificationSnapshot = Omit<
  ProductionRuntimeQualificationInventory,
  "schemaVersion" | "sourceSha" | "fingerprint"
>;

type DatabaseSnapshotRow = Readonly<{
  milliseconds: string;
  clusterIdentifier: string;
  databaseName: string;
  currentRole: string;
  sessionRole: string;
  serverVersionNumber: string;
  tlsVerified: boolean;
}>;

function activeProfiles(
  setup: ProductionRuntimeQualificationSetup,
): ActiveProfile[] {
  const profiles: ActiveProfile[] = [];
  if (setup.personal.mode === "ecr_v1" && setup.personal.descriptor) {
    profiles.push(
      {
        lane: "personal",
        purpose: "reply",
        descriptor: setup.personal.descriptor,
        providerProfile: setup.personal.descriptor.providerProfiles.reply,
      },
      {
        lane: "personal",
        purpose: "summary",
        descriptor: setup.personal.descriptor,
        providerProfile: setup.personal.descriptor.providerProfiles.summary,
      },
    );
  }
  if (setup.shared.mode === "ecr_v1") {
    for (const allocation of setup.shared.runtimeAllocations ?? [setup.shared]) {
      profiles.push(
        {
          lane: "shared",
          purpose: "reply",
          descriptor: allocation.descriptor,
          providerProfile: allocation.descriptor.providerProfiles.reply,
        },
        {
          lane: "shared",
          purpose: "summary",
          descriptor: allocation.descriptor,
          providerProfile: allocation.descriptor.providerProfiles.summary,
        },
      );
      if (allocation.caseMaintenance) {
        profiles.push({
          lane: "shared",
          purpose: "case_maintenance",
          descriptor: allocation.descriptor,
          providerProfile: allocation.caseMaintenance.profile,
        });
        if (
          allocation.caseMaintenance.issueGroupProfile &&
          issueGroupIntakeScopes(allocation.caseMaintenance).length > 0
        ) {
          profiles.push({
            lane: "shared",
            purpose: "case_maintenance_issue_group",
            descriptor: allocation.descriptor,
            providerProfile: allocation.caseMaintenance.issueGroupProfile,
          });
        }
      }
    }
  }
  return profiles;
}

function issueGroupIntakeScopes(
  maintenance: SharedMaintenanceQualification | undefined,
) {
  return (maintenance?.publishedIntake ?? [])
    .filter(
      ({ preparationVersion }) =>
        preparationVersion === issueGroupPreparationVersion,
    )
    .map(({ roomId, caseId, epoch, afterOutputSeq }) => ({
      roomId,
      caseId,
      epoch,
      afterOutputSeq,
      preparationVersion: issueGroupPreparationVersion,
    }))
    .sort(comparePublishedIntakeScopes);
}

function comparePublishedIntakeScopes(
  left: PublishedIntakeScope,
  right: PublishedIntakeScope,
) {
  if (left.roomId !== right.roomId) return left.roomId < right.roomId ? -1 : 1;
  if (left.caseId !== right.caseId) return left.caseId < right.caseId ? -1 : 1;
  const epoch = BigInt(left.epoch) - BigInt(right.epoch);
  if (epoch !== 0n) return epoch < 0n ? -1 : 1;
  const sequence = BigInt(left.afterOutputSeq) - BigInt(right.afterOutputSeq);
  if (sequence !== 0n) return sequence < 0n ? -1 : 1;
  const leftVersion = left.preparationVersion ?? "";
  const rightVersion = right.preparationVersion ?? "";
  return leftVersion < rightVersion ? -1 : leftVersion > rightVersion ? 1 : 0;
}

function normalizePublishedIntakeScopes(
  scopes: readonly PublishedIntakeScope[] | undefined,
) {
  return [...(scopes ?? [])].sort(comparePublishedIntakeScopes);
}

function normalizeAuthorWithdrawalRebuildIntakeScopes(
  maintenance: SharedMaintenanceQualification | undefined,
) {
  return (maintenance?.publishedIntake ?? [])
    .filter(({ rebuildAfterAuthorWithdrawal }) =>
      rebuildAfterAuthorWithdrawal === true,
    )
    .map(
      ({ roomId, caseId, epoch, afterOutputSeq, preparationVersion }) => ({
        roomId: roomId.toLowerCase(),
        caseId: caseId.toLowerCase(),
        epoch,
        afterOutputSeq,
        ...(preparationVersion === undefined ? {} : { preparationVersion }),
      }),
    )
    .sort(comparePublishedIntakeScopes)
    .map((scope) => ({
      ...scope,
      preparationVersion: scope.preparationVersion ?? null,
    }));
}

function normalizeRoomScopes(
  roomScopes: readonly Readonly<{ roomId: string; caseId: string }>[],
) {
  return [...roomScopes]
    .map(({ roomId, caseId }) => ({
      roomId: roomId.toLowerCase(),
      caseId: caseId.toLowerCase(),
    }))
    .sort((left, right) =>
      left.roomId < right.roomId
        ? -1
        : left.roomId > right.roomId
          ? 1
          : left.caseId < right.caseId
            ? -1
            : left.caseId > right.caseId
              ? 1
              : 0,
    );
}

function availabilityScopeDigest(profile: ActiveProfile) {
  const provider = profile.providerProfile.profile;
  return contentFreeCanonicalDigest(
    "emorapy.r6_provider_availability_scope.v1",
    {
      credentialProfileKey: provider.credentialProfileKey,
      projectKeyDigest: provider.projectKeyDigest,
      endpointClass: "responses",
    },
  );
}

/** Derives the write targets from the same descriptors used by the inventory. */
export function deriveProductionRuntimeQualificationRegistrationPlan(
  setup: ProductionRuntimeQualificationSetup,
): ProductionRuntimeQualificationRegistrationPlan {
  const profiles = activeProfiles(setup).map((active) => {
    const { providerProfile } = active;
    return {
      lane: active.lane,
      purpose: active.purpose,
      runtimeRevision: active.descriptor.runtimeRevision,
      policyRevision: active.descriptor.policyRevision,
      configDigest: active.descriptor.configDigest,
      profileDigest: providerProfile.digest,
      availabilityScopeDigest: availabilityScopeDigest(active),
      providerProfile,
    };
  });
  const scopes = new Map<
    string,
    ProductionRuntimeQualificationRegistrationPlan["availabilityScopes"][number]
  >();
  for (const profile of profiles) {
    const provider = profile.providerProfile.profile;
    scopes.set(profile.availabilityScopeDigest, {
      scopeDigest: profile.availabilityScopeDigest,
      credentialProfileKey: provider.credentialProfileKey,
      projectKeyDigest: provider.projectKeyDigest,
      endpointClass: "responses",
    });
  }
  return {
    availabilityScopes: [...scopes.values()].sort((left, right) =>
      left.scopeDigest < right.scopeDigest
        ? -1
        : left.scopeDigest > right.scopeDigest
          ? 1
          : 0,
    ),
    profiles,
  };
}

function sharedScopeDigest(setup: ProductionRuntimeQualificationSetup) {
  if (setup.shared.mode !== "ecr_v1") return undefined;
  const selection = setup.shared.roomSelection;
  const normalizedSelection =
    selection === "namespace"
      ? { mode: "namespace" as const }
      : selection
          .map(({ roomId, caseId }) => ({
            roomId: roomId.toLowerCase(),
            caseId: caseId.toLowerCase(),
          }))
          .sort((left, right) =>
            left.roomId < right.roomId ? -1 : left.roomId > right.roomId ? 1 : 0,
          );
  if (setup.shared.runtimeAllocations) {
    const hasIssueGroupOptIn = setup.shared.runtimeAllocations.some(
      (allocation) =>
        allocation.caseMaintenance?.issueGroupProfile !== undefined &&
        issueGroupIntakeScopes(allocation.caseMaintenance).length > 0,
    );
    return contentFreeCanonicalDigest("emorapy.r6_shared_scope.v1", {
      fixtureNamespace: setup.fixtureNamespace,
      selection: normalizedSelection,
      allocations: setup.shared.runtimeAllocations.map((allocation) => ({
        name: allocation.name,
        roomScopes:
          allocation.roomScopes === "namespace"
            ? { mode: "namespace" as const }
            : normalizeRoomScopes(allocation.roomScopes),
        runtimeRevision: allocation.descriptor.runtimeRevision,
        policyRevision: allocation.descriptor.policyRevision,
        configDigest: allocation.descriptor.configDigest,
        providerProfileDigests: {
          reply: allocation.descriptor.providerProfiles.reply.digest,
          summary: allocation.descriptor.providerProfiles.summary.digest,
          caseMaintenance:
            allocation.caseMaintenance?.profile.digest ?? null,
        },
        caseMaintenance: allocation.caseMaintenance
          ? {
              roomScopes: normalizeRoomScopes(
                allocation.caseMaintenance.roomScopes,
              ),
              maxInputTokens: allocation.caseMaintenance.maxInputTokens,
              operationDurationMs:
                allocation.caseMaintenance.operationDurationMs,
              publishedIntake: hasIssueGroupOptIn
                ? normalizePublishedIntakeScopes(
                    allocation.caseMaintenance.publishedIntake,
                  )
                : allocation.caseMaintenance.publishedIntake ?? null,
            }
          : null,
        ...(allocation.caseMaintenance?.issueGroupProfile &&
        issueGroupIntakeScopes(allocation.caseMaintenance).length > 0
          ? {
              caseMaintenanceIssueGroup: {
                profileDigest:
                  allocation.caseMaintenance.issueGroupProfile.digest,
                optInScopes: issueGroupIntakeScopes(
                  allocation.caseMaintenance,
                ),
                maxInputTokens:
                  allocation.caseMaintenance.maxInputTokens,
                operationDurationMs:
                  allocation.caseMaintenance.operationDurationMs,
              },
            }
          : {}),
      })),
    });
  }
  const rebuildIntakeOptInScopes =
    normalizeAuthorWithdrawalRebuildIntakeScopes(
      setup.shared.caseMaintenance,
    );
  return contentFreeCanonicalDigest("emorapy.r6_shared_scope.v1", {
    fixtureNamespace: setup.fixtureNamespace,
    selection: normalizedSelection,
    ...(setup.shared.caseMaintenance
      ? {
          caseMaintenanceRooms: [...setup.shared.caseMaintenance.roomScopes].sort(
            (left, right) =>
              left.roomId < right.roomId ? -1 : left.roomId > right.roomId ? 1 : 0,
          ),
        }
      : {}),
    ...(setup.shared.caseMaintenance && rebuildIntakeOptInScopes.length > 0
      ? {
          caseMaintenanceRebuildIntake: {
            optInScopes: rebuildIntakeOptInScopes,
            maxInputTokens: setup.shared.caseMaintenance.maxInputTokens,
            operationDurationMs:
              setup.shared.caseMaintenance.operationDurationMs,
          },
        }
      : {}),
    ...(setup.shared.caseMaintenance?.issueGroupProfile &&
    issueGroupIntakeScopes(setup.shared.caseMaintenance).length > 0
      ? {
          caseMaintenanceIssueGroup: {
            runtimeRevision: setup.shared.descriptor.runtimeRevision,
            policyRevision: setup.shared.descriptor.policyRevision,
            configDigest: setup.shared.descriptor.configDigest,
            profileDigest:
              setup.shared.caseMaintenance.issueGroupProfile.digest,
            optInScopes: issueGroupIntakeScopes(
              setup.shared.caseMaintenance,
            ),
            maxInputTokens: setup.shared.caseMaintenance.maxInputTokens,
            operationDurationMs:
              setup.shared.caseMaintenance.operationDurationMs,
          },
        }
      : {}),
  });
}

function databaseSnapshotRow(value: unknown): DatabaseSnapshotRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("qualification_snapshot_invalid");
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.milliseconds !== "string" ||
    !/^(0|[1-9]\d{0,15})$/.test(row.milliseconds) ||
    typeof row.cluster_identifier !== "string" ||
    !/^\d{1,32}$/.test(row.cluster_identifier) ||
    typeof row.database_name !== "string" ||
    typeof row.current_role !== "string" ||
    typeof row.session_role !== "string" ||
    typeof row.server_version_number !== "string" ||
    !/^\d{5,6}$/.test(row.server_version_number) ||
    row.tls_verified !== true
  ) {
    throw new Error("qualification_snapshot_invalid");
  }
  return {
    milliseconds: row.milliseconds,
    clusterIdentifier: row.cluster_identifier,
    databaseName: row.database_name,
    currentRole: row.current_role,
    sessionRole: row.session_role,
    serverVersionNumber: row.server_version_number,
    tlsVerified: row.tls_verified,
  };
}

function dateFromSnapshot(row: DatabaseSnapshotRow) {
  const milliseconds = Number(row.milliseconds);
  const date = new Date(milliseconds);
  if (
    !Number.isSafeInteger(milliseconds) ||
    date.getTime() !== milliseconds ||
    !Number.isFinite(date.getTime())
  ) {
    throw new Error("qualification_snapshot_invalid");
  }
  return date;
}

function targetDigestUsing(
  setup: ProductionRuntimeQualificationSetup,
  row: DatabaseSnapshotRow,
) {
  const url = new URL(setup.databaseEnvironment.DATABASE_URL);
  const port = Number(url.port);
  const majorVersion = Math.floor(Number(row.serverVersionNumber) / 10_000);
  if (
    !url.hostname ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    row.databaseName !== "emorapy_production" ||
    row.currentRole !== "emorapy_production_runtime" ||
    row.sessionRole !== "emorapy_production_runtime" ||
    majorVersion !== 18
  ) {
    throw new Error("qualification_target_mismatch");
  }
  return contentFreeCanonicalDigest("emorapy.r6_database_target.v1", {
    tlsEndpoint: {
      hostname: url.hostname.toLowerCase(),
      port,
      verified: row.tlsVerified,
    },
    clusterIdentifier: row.clusterIdentifier,
    databaseName: row.databaseName,
    runtimeRole: row.currentRole,
    serverMajorVersion: majorVersion,
  });
}

function statusFor(
  profiles: readonly ProfileQualification[],
  sharedSourceTime: SharedAiSourceTimeQualification | undefined,
): ProductionRuntimeQualificationInventory["state"] {
  if (profiles.length === 0) return "no_native_lanes";

  const blocked = profiles.some(
    (profile) =>
      !["available", "absent"].includes(profile.availability.status) ||
      !["closed", "absent"].includes(profile.semantic.status),
  );
  if (
    blocked ||
    (sharedSourceTime !== undefined && sharedSourceTime.status !== "enforced")
  ) {
    return "blocked";
  }
  if (
    profiles.some(
      (profile) =>
        profile.availability.status === "absent" ||
        profile.semantic.status === "absent",
    )
  ) {
    return "registrations_needed";
  }
  return "qualified";
}

export function parseProductionRuntimeQualificationSourceSha(
  value: string,
) {
  if (!sourceShaSchema.test(value)) {
    throw new Error("qualification_source_reference_invalid");
  }
  return value;
}

/** Reads one source-independent qualification snapshot after the caller's DB preflight. */
export async function readProductionRuntimeQualificationSnapshotUsing(input: {
  database: EmorapyDatabase;
  setup: ProductionRuntimeQualificationSetup;
}): Promise<ProductionRuntimeQualificationSnapshot> {
  const setup = input.setup;

  return input.database.transaction(
    async (transaction) => {
      const snapshot = await transaction.execute<Record<string, unknown>>(sql`
        select
          floor(extract(epoch from date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint::text as milliseconds,
          (select system_identifier::text from pg_control_system()) as cluster_identifier,
          current_database() as database_name,
          current_user as current_role,
          session_user as session_role,
          current_setting('server_version_num') as server_version_number,
          exists (
            select 1 from pg_stat_ssl
            where pid = pg_backend_pid() and ssl
              and version in ('TLSv1.2', 'TLSv1.3')
          ) as tls_verified
      `);
      if (snapshot.rows.length !== 1) {
        throw new Error("qualification_snapshot_invalid");
      }
      const snapshotRow = databaseSnapshotRow(snapshot.rows[0]);
      const snapshotTime = dateFromSnapshot(snapshotRow);
      const observedAt = snapshotTime.toISOString();
      const targetDigest = targetDigestUsing(setup, snapshotRow);
      const registrationPlan =
        deriveProductionRuntimeQualificationRegistrationPlan(setup);
      const profileResults: ProfileQualification[] = [];
      const availabilityByScope = new Map<string, AvailabilityScope>();

      for (const profile of registrationPlan.profiles) {
        const qualification =
          await readConversationRuntimeProviderProfileQualificationUsing({
            database: transaction,
            fixtureNamespace: setup.fixtureNamespace,
            profile: profile.providerProfile,
            snapshotTime,
          });
        const scopeDigest = profile.availabilityScopeDigest;
        const result: ProfileQualification = {
          lane: profile.lane,
          purpose: profile.purpose,
          runtimeRevision: profile.runtimeRevision,
          policyRevision: profile.policyRevision,
          configDigest: profile.configDigest,
          profileDigest: profile.profileDigest,
          availabilityScopeDigest: scopeDigest,
          availability: qualification.availability,
          semantic: qualification.semantic,
        };
        profileResults.push(result);

        const scopedAvailability: AvailabilityScope = {
          scopeDigest,
          ...qualification.availability,
        };
        const previous = availabilityByScope.get(scopeDigest);
        if (previous) {
          if (!isDeepStrictEqual(scopedAvailability, previous)) {
            throw new Error("qualification_scope_read_conflict");
          }
        } else {
          availabilityByScope.set(scopeDigest, scopedAvailability);
        }
      }

      let sharedSourceTime: SharedAiSourceTimeQualification | undefined;
      if (setup.shared.mode === "ecr_v1") {
        sharedSourceTime = await readSharedAiSourceTimeQualificationUsing(
          transaction,
          {
            fixtureNamespace: setup.fixtureNamespace,
            runtime: setup.shared.sourceTime,
          },
        );
      }

      const state = statusFor(profileResults, sharedSourceTime);
      const shared = {
        mode: setup.shared.mode,
        ...(setup.shared.mode === "ecr_v1"
          ? {
              admissionMode: setup.shared.admissionMode,
              scopeDigest: sharedScopeDigest(setup),
              sourceTime: sharedSourceTime,
            }
          : {}),
      } as ProductionRuntimeQualificationInventory["shared"];
      const snapshotWithoutSource = {
        targetDigest,
        fixtureNamespace: setup.fixtureNamespace,
        personal: { mode: setup.personal.mode },
        shared,
        availabilityScopes: [...availabilityByScope.values()].sort((a, b) =>
          a.scopeDigest.localeCompare(b.scopeDigest),
        ),
        profiles: profileResults,
        state,
      };
      return {
        ...snapshotWithoutSource,
        observedAt,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** Native pre-deploy paths require a qualified snapshot; legacy and drain do not read gates. */
export async function assertProductionRuntimeQualificationReadyUsing(input: {
  database: EmorapyDatabase;
  setup: ProductionRuntimeQualificationSetup;
}): Promise<void> {
  if (
    input.setup.personal.mode !== "ecr_v1" &&
    input.setup.shared.mode !== "ecr_v1"
  ) {
    return;
  }
  const snapshot = await readProductionRuntimeQualificationSnapshotUsing(input);
  if (snapshot.state !== "qualified") {
    throw new Error("production_runtime_qualification_not_ready");
  }
}

/** Adds the operator's source reference and original content-bound fingerprint to a snapshot. */
export async function readProductionRuntimeQualificationInventoryUsing(input: {
  database: EmorapyDatabase;
  setup: ProductionRuntimeQualificationSetup;
  sourceSha: string;
}): Promise<ProductionRuntimeQualificationInventory> {
  const sourceSha = parseProductionRuntimeQualificationSourceSha(
    input.sourceSha,
  );
  const snapshot = await readProductionRuntimeQualificationSnapshotUsing(input);
  const inventoryWithoutFingerprint = {
    schemaVersion: "ecr_r6_qualification_inventory/1" as const,
    sourceSha,
    targetDigest: snapshot.targetDigest,
    fixtureNamespace: snapshot.fixtureNamespace,
    personal: snapshot.personal,
    shared: snapshot.shared,
    availabilityScopes: snapshot.availabilityScopes,
    profiles: snapshot.profiles,
    state: snapshot.state,
  };
  const fingerprint = contentFreeCanonicalDigest(
    "emorapy.r6_qualification_inventory.v1",
    inventoryWithoutFingerprint,
  );
  return {
    ...inventoryWithoutFingerprint,
    fingerprint,
    observedAt: snapshot.observedAt,
  };
}
