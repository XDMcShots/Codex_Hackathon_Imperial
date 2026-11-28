"use strict";

const diagnosticsChannel = process.getBuiltinModule("node:diagnostics_channel");
const fs = process.getBuiltinModule("node:fs");
const path = process.getBuiltinModule("node:path");

const diagnosticFile = process.env.ECR_SHARED_MEMORY_HTTP_DIAGNOSTIC_FILE;
const correlationHeader = "x-ecr-ci-correlation-id";
const correlationPattern = /^[a-f0-9]{24}$/;
const sharedMemoryPathPattern =
  /^\/api\/cases\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/shared-memory(?:\?.*)?$/i;
const trackedRequests = new WeakMap();

function writeEvent(tracking, stage, response, responseFinished) {
  const event = {
    correlationId: tracking.correlationId,
    stage,
    atMs: Date.now(),
  };
  if (Number.isInteger(response?.statusCode)) {
    event.status = response.statusCode;
  }
  if (typeof responseFinished === "boolean") {
    event.responseFinished = responseFinished;
  }

  try {
    fs.mkdirSync(path.dirname(diagnosticFile), { recursive: true });
    const descriptor = fs.openSync(diagnosticFile, "a", 0o600);
    try {
      fs.writeSync(descriptor, `${JSON.stringify(event)}\n`);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    // Diagnostics must not affect request handling.
  }
}

function trackRequest(request) {
  if (
    !request ||
    request.method !== "GET" ||
    typeof request.url !== "string" ||
    !sharedMemoryPathPattern.test(request.url)
  ) {
    return null;
  }
  const correlationId = request.headers?.[correlationHeader];
  if (
    typeof correlationId !== "string" ||
    !correlationPattern.test(correlationId)
  ) {
    return null;
  }
  return { correlationId };
}

function onRequestStart(message) {
  const request = message?.request;
  const tracking = trackRequest(request);
  if (!tracking) return;

  trackedRequests.set(request, tracking);
  writeEvent(tracking, "server_request_received");
  const response = message?.response;
  if (response && typeof response.once === "function") {
    response.once("close", () => {
      if (response.writableFinished) return;
      const responseWithStatus = response.headersSent ? response : undefined;
      writeEvent(
        tracking,
        "server_response_closed_early",
        responseWithStatus,
        false,
      );
      trackedRequests.delete(request);
    });
  }
}

function onResponseFinish(message) {
  const request = message?.request;
  const tracking = request && trackedRequests.get(request);
  if (!tracking) return;

  writeEvent(tracking, "server_response_finished", message?.response, true);
}

if (
  diagnosticFile &&
  process.env.APP_ENV === "test" &&
  process.env.AUTH_PROVIDER === "demo" &&
  process.env.MODEL_PROVIDER === "fake"
) {
  diagnosticsChannel
    .channel("http.server.request.start")
    .subscribe(onRequestStart);
  diagnosticsChannel
    .channel("http.server.response.finish")
    .subscribe(onResponseFinish);
}
