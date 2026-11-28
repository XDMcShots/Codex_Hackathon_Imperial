import { spawn } from "node:child_process";

const outputMarker = "__EMORAPY_REL001B_METADATA__";

export type MetadataCurlProbeResult = Readonly<{
  outcome: "completed" | "failed" | "delivery_unknown";
  status: number | null;
  modelValid: boolean;
  objectValid: boolean;
  requestIdPresent: boolean;
  latencyMs: number;
  reasonCode: string | null;
}>;

type ProbeInput = Readonly<{
  endpoint: string;
  apiKey: string;
  organizationId: string;
  projectId: string;
  timeoutSeconds?: number;
  allowLoopbackHttp?: boolean;
}>;

function quoted(value: string) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function endpointProtocol(input: ProbeInput) {
  const url = new URL(input.endpoint);
  if (
    input.allowLoopbackHttp === true &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    return "=http";
  }
  if (
    input.endpoint === "https://api.openai.com/v1/models/gpt-5.6-luna"
  ) {
    return "=https";
  }
  throw new Error("metadata_endpoint_not_allowed");
}

function curlConfiguration(input: ProbeInput) {
  const timeoutSeconds = input.timeoutSeconds ?? 15;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 30) {
    throw new Error("metadata_timeout_invalid");
  }
  if (!input.apiKey || input.apiKey.includes("\n") || input.apiKey.includes("\r")) {
    throw new Error("metadata_key_invalid");
  }
  if (!/^org-[A-Za-z0-9]+$/.test(input.organizationId)) {
    throw new Error("metadata_organization_invalid");
  }
  if (!/^proj_[A-Za-z0-9]+$/.test(input.projectId)) {
    throw new Error("metadata_project_invalid");
  }

  return [
    "silent",
    "show-error",
    "request = \"GET\"",
    `url = ${quoted(input.endpoint)}`,
    `proto = ${quoted(endpointProtocol(input))}`,
    `connect-timeout = ${timeoutSeconds}`,
    `max-time = ${timeoutSeconds}`,
    "max-filesize = 65536",
    `header = ${quoted(`Authorization: Bearer ${input.apiKey}`)}`,
    `header = ${quoted(`OpenAI-Organization: ${input.organizationId}`)}`,
    `header = ${quoted(`OpenAI-Project: ${input.projectId}`)}`,
    `write-out = ${quoted(`\\n${outputMarker}%{http_code}|%{time_total}|%header{x-request-id}\\n`)}`,
    "",
  ].join("\n");
}

function parseOutput(stdout: string, elapsedMs: number): MetadataCurlProbeResult {
  const markerIndex = stdout.lastIndexOf(outputMarker);
  if (markerIndex < 0) {
    return {
      outcome: "delivery_unknown",
      status: null,
      modelValid: false,
      objectValid: false,
      requestIdPresent: false,
      latencyMs: elapsedMs,
      reasonCode: "metadata_receipt_missing",
    };
  }
  const bodyText = stdout.slice(0, markerIndex).trim();
  const receipt = stdout.slice(markerIndex + outputMarker.length).trim();
  const [statusText, timeText, requestId = ""] = receipt.split("|");
  const status = Number.parseInt(statusText ?? "", 10);
  const reportedSeconds = Number.parseFloat(timeText ?? "");
  let body: unknown = null;
  try {
    body = JSON.parse(bodyText);
  } catch {
    body = null;
  }
  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const modelValid = record?.id === "gpt-5.6-luna";
  const objectValid = record?.object === "model";
  const completed = status === 200 && modelValid && objectValid;
  return {
    outcome: completed ? "completed" : "failed",
    status: Number.isInteger(status) ? status : null,
    modelValid,
    objectValid,
    requestIdPresent: requestId.length > 0,
    latencyMs: Number.isFinite(reportedSeconds)
      ? Math.max(0, Math.round(reportedSeconds * 1_000))
      : elapsedMs,
    reasonCode: completed ? null : "metadata_contract_invalid",
  };
}

export async function executeMetadataCurlProbe(
  input: ProbeInput,
): Promise<MetadataCurlProbeResult> {
  const configuration = curlConfiguration(input);
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/curl", ["--config", "-"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 131_072) stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 8_192) stderr += chunk;
    });
    child.on("error", () => {
      resolve({
        outcome: "delivery_unknown",
        status: null,
        modelValid: false,
        objectValid: false,
        requestIdPresent: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        reasonCode: "metadata_transport_error",
      });
    });
    child.on("close", (code) => {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      if (code !== 0) {
        resolve({
          outcome: "delivery_unknown",
          status: null,
          modelValid: false,
          objectValid: false,
          requestIdPresent: false,
          latencyMs: elapsedMs,
          reasonCode: stderr.includes("timed out")
            ? "metadata_timeout"
            : "metadata_transport_nonzero",
        });
        return;
      }
      resolve(parseOutput(stdout, elapsedMs));
    });
    child.stdin.end(configuration);
  });
}
