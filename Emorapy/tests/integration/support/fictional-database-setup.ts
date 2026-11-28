import type { TestProject } from "vitest/node";

import { attestFictionalTestDatabase } from "../../../scripts/database/fictional-test-database-attestation";

declare module "vitest" {
  export interface ProvidedContext {
    fictionalDatabase: { systemId: string; journalCount: string };
  }
}

export default async function setup(project: TestProject) {
  const attestation = await attestFictionalTestDatabase(
    process.env,
    process.cwd(),
  );
  project.provide("fictionalDatabase", {
    systemId: attestation.systemId,
    journalCount: attestation.journalCount,
  });
}
