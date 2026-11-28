import { getDatabaseEnvironment } from "@/server/config/database-environment";
import { getDatabaseConnection } from "@/server/data/database";

import {
  readCurrentPersonalReplyUsing,
  type PersonalReplySelection,
} from "./private-current-personal-reply";

export async function hasCurrentPersonalSimulationReply(
  input: PersonalReplySelection & { principalId: string },
) {
  const { DEMO_FIXTURE_NAMESPACE: namespace } = getDatabaseEnvironment();
  const { database } = getDatabaseConnection();
  return (
    (await readCurrentPersonalReplyUsing(
      database,
      namespace,
      input,
      "avatar",
    )) !== undefined
  );
}
