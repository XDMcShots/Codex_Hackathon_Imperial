import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { repairCases } from "./case";
import { agreements, agreementUnresolvedRecords } from "./agreement";
import { activityRounds, repairPlans } from "./activity";
import { repairPlanDesignSessions } from "./repair-plan-design";
import { protocolModules } from "./module";
import { operationReceipts } from "./relationship";
import { relationshipRooms } from "./relationship-room";
import { roomCharterVersions, roomMessages } from "./room";
import { sharedFrames } from "./shared-ai";

export const roomDomainEvents = pgTable(
  "room_domain_events",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => repairCases.id, { onDelete: "restrict" }),
    roomId: uuid("room_id"),
    messageId: uuid("message_id").references(() => roomMessages.id, {
      onDelete: "restrict",
    }),
    charterVersionId: uuid("charter_version_id").references(
      () => roomCharterVersions.id,
      { onDelete: "restrict" },
    ),
    sharedFrameId: uuid("shared_frame_id").references(() => sharedFrames.id, {
      onDelete: "restrict",
    }),
    invalidationOperationId: uuid("invalidation_operation_id").references(
      () => operationReceipts.id,
      { onDelete: "restrict" },
    ),
    protocolModuleId: uuid("protocol_module_id").references(
      () => protocolModules.id,
      { onDelete: "restrict" },
    ),
    agreementId: uuid("agreement_id").references(() => agreements.id, {
      onDelete: "restrict",
    }),
    agreementUnresolvedId: uuid("agreement_unresolved_id").references(
      () => agreementUnresolvedRecords.id,
      { onDelete: "restrict" },
    ),
    activityRoundId: uuid("activity_round_id").references(
      () => activityRounds.id,
      { onDelete: "restrict" },
    ),
    repairPlanId: uuid("repair_plan_id").references(() => repairPlans.id, {
      onDelete: "restrict",
    }),
    repairPlanDesignSessionId: uuid("repair_plan_design_session_id").references(
      () => repairPlanDesignSessions.id,
      {
        onDelete: "restrict",
      },
    ),
    eventType: text("event_type").notNull(),
    eventSequence: bigint("event_sequence", { mode: "number" }),
    roomVersion: bigint("room_version", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("room_domain_events_message_type_unique").on(
      table.fixtureNamespace,
      table.messageId,
      table.eventType,
    ),
    index("room_domain_events_case_created_idx").on(
      table.fixtureNamespace,
      table.caseId,
      table.createdAt,
      table.id,
    ),
    uniqueIndex("room_domain_events_room_sequence_unique").on(
      table.fixtureNamespace,
      table.roomId,
      table.eventSequence,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.caseId,
        relationshipRooms.id,
      ],
      name: "room_domain_events_room_scope_fk",
    }).onDelete("restrict"),
    check(
      "room_domain_events_type_check",
      sql`${table.eventType} in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated', 'room_shared_memory.changed', 'room_module.changed', 'room_agreement.changed', 'room_activity.changed', 'room_repair_plan.changed')`,
    ),
    check(
      "room_domain_events_subject_check",
      sql`(
        ${table.eventType} = 'room_message.saved'
        and ${table.messageId} is not null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_charter.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is not null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_shared_frame.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is not null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_shared_source.invalidated'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is not null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_shared_memory.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is not null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_module.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is not null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_agreement.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is null
        and ((${table.agreementId} is not null and ${table.agreementUnresolvedId} is null)
          or (${table.agreementId} is null and ${table.agreementUnresolvedId} is not null))
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_activity.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is not null
        and ${table.repairPlanDesignSessionId} is null
      ) or (
        ${table.eventType} = 'room_repair_plan.changed'
        and ${table.messageId} is null
        and ${table.charterVersionId} is null
        and ${table.sharedFrameId} is null
        and ${table.invalidationOperationId} is null
        and ${table.protocolModuleId} is null
        and ${table.agreementId} is null
        and ${table.agreementUnresolvedId} is null
        and ${table.activityRoundId} is null
        and ${table.repairPlanId} is null
        and ${table.repairPlanDesignSessionId} is not null
      )`,
    ),
    check(
      "room_domain_events_version_positive",
      sql`${table.roomVersion} > 0
        and ((${table.roomId} is null and ${table.eventSequence} is null)
          or (${table.roomId} is not null and ${table.eventSequence} > 0))`,
    ),
  ],
);
