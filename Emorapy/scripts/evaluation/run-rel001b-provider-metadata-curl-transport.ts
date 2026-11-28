import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { executeMetadataCurlProbe } from "./rel001b-provider-metadata-curl-transport";

const executeFile = promisify(execFile);

async function main() {
  if (process.argv.filter((value) => value === "--execute").length !== 1) {
    throw new Error("REL-001B metadata transport requires exactly one --execute.");
  }
  if (process.env.OPENAI_API_KEY !== undefined) {
    throw new Error("REL-001B metadata transport rejects ambient API keys.");
  }
  const organizationId = process.env.OPENAI_ATTESTED_ORGANIZATION;
  const projectId = process.env.OPENAI_ATTESTED_PROJECT;
  if (!organizationId || !projectId) {
    throw new Error("REL-001B metadata transport requires attested identity.");
  }
  const { stdout } = await executeFile(
    "/usr/bin/security",
    [
      "find-generic-password",
      "-s",
      "emorapy.openai.private_fictional_evaluation.v1",
      "-a",
      "openai_emorapy_project",
      "-w",
    ],
    { encoding: "utf8", maxBuffer: 4_096, timeout: 30_000 },
  );
  const apiKey = stdout.trim();
  const result = await executeMetadataCurlProbe({
    endpoint: "https://api.openai.com/v1/models/gpt-5.6-luna",
    apiKey,
    organizationId,
    projectId,
    timeoutSeconds: 15,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.outcome !== "completed") process.exitCode = 1;
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.name : "UnknownError"}\n`,
  );
  process.exitCode = 1;
});
