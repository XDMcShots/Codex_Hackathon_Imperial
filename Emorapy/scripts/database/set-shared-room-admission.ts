import { drizzle } from "drizzle-orm/node-postgres";
import { z } from "zod";

import { parseDatabaseEnvironment } from "../../src/server/config/database-environment";
import { parseSharedConversationRuntimeEnvironment } from "../../src/server/config/shared-conversation-runtime-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import * as schema from "../../src/server/data/schema";
import { setSharedRuntimeRoomAdmissionPausedUsing } from "../../src/server/domain/room/shared-runtime-room-admission";
import { assertProductionRuntimeDatabase } from "./production-runtime-preflight";

const uuidSchema = z.uuid();

type Command = Readonly<{
  roomId: string;
  caseId: string;
  paused: boolean;
}>;

function parseCommand(argv: readonly string[]): Command {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (
      !flag ||
      !value ||
      !["--room-id", "--case-id", "--state"].includes(flag) ||
      values.has(flag)
    ) {
      throw new Error("invalid command");
    }
    values.set(flag, value);
  }
  if (values.size !== 3) throw new Error("invalid command");

  const roomId = uuidSchema.safeParse(values.get("--room-id"));
  const caseId = uuidSchema.safeParse(values.get("--case-id"));
  const state = values.get("--state");
  if (
    !roomId.success ||
    !caseId.success ||
    !["pause", "resume"].includes(state ?? "")
  ) {
    throw new Error("invalid command");
  }
  return Object.freeze({
    roomId: roomId.data.toLowerCase(),
    caseId: caseId.data.toLowerCase(),
    paused: state === "pause",
  });
}

function assertSelectedRoom(
  configuration: ReturnType<typeof parseSharedConversationRuntimeEnvironment>,
  command: Command,
) {
  if (configuration.mode !== "ecr_v1") throw new Error("invalid selection");
  if (configuration.roomScopes === "namespace") return;
  if (
    !configuration.roomScopes.some(
      (scope) =>
        scope.roomId === command.roomId && scope.caseId === command.caseId,
    )
  ) {
    throw new Error("invalid selection");
  }
}

async function main() {
  const command = parseCommand(process.argv.slice(2));
  const databaseEnvironment = parseDatabaseEnvironment(process.env);
  if (
    databaseEnvironment.APP_ENV !== "production" ||
    databaseEnvironment.DATABASE_TARGET !== "production"
  ) {
    throw new Error("invalid database target");
  }
  const sharedConfiguration = parseSharedConversationRuntimeEnvironment(
    process.env,
  );
  assertSelectedRoom(sharedConfiguration, command);

  const connection = createDatabaseConnection(databaseEnvironment);
  try {
    const client = await connection.pool.connect();
    try {
      await assertProductionRuntimeDatabase(client);
      const database = drizzle(client, { schema });
      const result = await setSharedRuntimeRoomAdmissionPausedUsing(database, {
        fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
        roomId: command.roomId,
        caseId: command.caseId,
        paused: command.paused,
      });
      process.stdout.write(
        `${JSON.stringify({
          event: "shared_runtime_room_admission_updated",
          roomId: result.roomId,
          caseId: result.caseId,
          paused: result.paused,
          changed: result.changed,
        })}\n`,
      );
    } finally {
      client.release();
    }
  } finally {
    await connection.close();
  }
}

main().catch(() => {
  process.stderr.write(
    '{"event":"shared_runtime_room_admission_update_failed"}\n',
  );
  process.exitCode = 1;
});
