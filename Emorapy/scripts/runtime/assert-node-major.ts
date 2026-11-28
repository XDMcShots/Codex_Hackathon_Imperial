import {
  assertProductNodeMajor,
  requiredProductNodeMajor,
} from "./node-major";

try {
  const actualMajor = assertProductNodeMajor(process.versions.node);
  process.stdout.write(
    `${JSON.stringify({
      event: "product_node_runtime_verified",
      nodeMajor: actualMajor,
    })}\n`,
  );
} catch (error: unknown) {
  process.stderr.write(
    `${JSON.stringify({
      event: "product_node_runtime_rejected",
      requiredNodeMajor: requiredProductNodeMajor,
      errorName: error instanceof Error ? error.name : "UnknownError",
    })}\n`,
  );
  process.exitCode = 1;
}
