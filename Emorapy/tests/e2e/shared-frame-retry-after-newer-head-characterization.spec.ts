import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const first of ["queued"] as const) {
  test(`[ACTIVE-067] Shared Frame retry after ${first} request and a newer human message`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("fictional fake profile required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    let releaseMemory = () => {};
    const memoryGate = new Promise<void>((resolve) => {
      releaseMemory = resolve;
    });
    let memoryHeld = false;
    let accepted = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrived = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    let forwarded = false;
    let originalStatus = 0;
    let originalError = "";
    let originalBody = "";
    let originalKey = "";
    let originalActor = "";
    const relayServer = createServer(async (req, res) => {
      try {
        if (req.method !== "POST") throw new Error("Expected Frame POST");
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        originalBody = body.toString("utf8");
        originalKey = String(req.headers["idempotency-key"] ?? "");
        originalActor = String(
          req.headers["x-emorapy-expected-principal"] ?? "",
        );
        accepted();
        await gate;
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (
            value === undefined ||
            [
              "host",
              "connection",
              "content-length",
              "transfer-encoding",
            ].includes(key.toLowerCase())
          )
            continue;
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        forwarded = true;
        const response = await fetch(new URL(req.url ?? "/", baseURL), {
          method: "POST",
          headers,
          body,
        });
        originalStatus = response.status;
        const result = await response.json();
        originalError = result.error?.code ?? "";
        res.writeHead(response.status, { "content-type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (error) {
        console.error("FRAME_RELAY_ERROR", error);
        res.writeHead(500);
        res.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      relayServer.once("error", reject);
      relayServer.listen(0, "127.0.0.1", resolve);
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `frame_retry_${first.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      await page.addInitScript(() => {
        class QuietEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
              (
                window as unknown as { quietStreamOpen: boolean }
              ).quietStreamOpen = true;
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: QuietEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { quietStreamOpen?: boolean })
                .quietStreamOpen,
          ),
        )
        .toBe(true);
      const draft = "Fictional human draft during an exact Frame retry.";
      const composer = page.getByLabel("Message the room");
      await composer.fill(draft);
      const initial = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(initial.sharedFrame).toBeNull();
      const requests: Array<{ key: string; actor: string; body: string }> = [];
      let secondStatus = 0;
      let secondError = "";
      let relay: Promise<unknown> | undefined;
      await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const headers = route.request().headers();
        requests.push({
          key: headers["idempotency-key"] ?? "",
          actor: headers["x-emorapy-expected-principal"] ?? "",
          body: route.request().postData() ?? "",
        });
        if (requests.length === 1) {
          relay = route
            .fetch({
              url: `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}/api/cases/${caseId}/frames/runs`,
            })
            .catch(() => null);
          await arrived;
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional gateway error.",
              },
            },
          });
        }
        const response = await route.fetch();
        const body = await response.json();
        secondStatus = response.status();
        secondError = body.error?.code ?? "";
        return route.fulfill({ response, json: body });
      });
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What a shared summary uses",
      );
      const prepare = page.getByRole("button", {
        name: "Prepare a shared summary",
        exact: true,
      });
      await prepare.click();
      await expect(
        page.getByText(
          "The shared summary could not be confirmed. It may have been added or may still be processing.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Retrying may run AI for the first time if the earlier request did not reach the server.",
        ),
      ).toBeVisible();
      expect(requests).toHaveLength(1);
      await expect(composer).toHaveValue(draft);
      const partner = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const head = (
        await (await daniel.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(head.sharedFrame).toBeNull();
      expect(forwarded).toBe(false);
      expect(originalBody).toBe(requests[0]?.body);
      expect(originalKey).toBe(requests[0]?.key);
      expect(originalActor).toBe(actor);
      const message = await daniel.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_human`,
            "X-Emorapy-Expected-Principal": partner,
          },
          data: {
            text: "Fictional newer partner message.",
            clientMessageId: crypto.randomUUID(),
            facilitatorRequested: false,
            replyTo: null,
          },
        },
      );
      expect(message.status()).toBe(200);
      const afterMessage = (await message.json()).data as RoomReadModel;
      expect(afterMessage.roomVersion).toBeGreaterThan(head.roomVersion);
      await page.route(
        `**/api/cases/${caseId}/shared-memory`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          memoryHeld = true;
          await memoryGate;
          await route.continue();
        },
      );
      await openDetailsPath(page, "Room settings");
      const refresh = page.waitForResponse(
        (r) =>
          r.request().method() === "GET" &&
          new URL(r.url()).pathname === `/api/rooms/${roomId}`,
      );
      await page.getByRole("button", { name: "Refresh messages" }).click();
      expect((await refresh).status()).toBe(200);
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What a shared summary uses",
      );
      const retry = page.getByRole("button", {
        name: "Retry same summary request",
        exact: true,
      });
      await expect.poll(() => memoryHeld).toBe(true);
      await expect(retry).toBeDisabled();
      await retry.evaluate((button: HTMLButtonElement) => button.click());
      expect(requests).toHaveLength(1);
      await expect(composer).toHaveValue(draft);
      expect(requests[0]?.key).toBeTruthy();
      expect(requests[0]?.actor).toBe(actor);
      const oldBody = JSON.parse(requests[0]!.body) as {
        expectedRoomVersion: number;
        expectedCharterVersion: number;
      };
      expect(afterMessage.roomVersion).toBeGreaterThan(
        oldBody.expectedRoomVersion,
      );
      releaseMemory();
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect.poll(() => secondStatus).toBe(409);
      expect(secondError).toBe("stale_version");
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
      release();
      await expect.poll(() => originalStatus).toBe(409);
      expect(originalError).toBe("stale_version");
      await relay;
      const runs = await db.query<{
        id: string;
        actor_user_id: string;
        status: string;
        frame_id: string;
      }>(
        `select r.id,r.actor_user_id,r.status,f.id as frame_id from shared_frame_runs r join shared_frames f on f.run_id=r.id and f.fixture_namespace=r.fixture_namespace where r.fixture_namespace=$1 and r.case_id=$2`,
        [env.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      const attempts = await db.query<{
        provider: string;
        attempt_number: number;
        result_class: string;
      }>(
        `select e.provider,e.attempt_number,e.result_class from model_execution_receipts e join shared_frame_runs r on r.id=e.operation_id and r.fixture_namespace=e.fixture_namespace where r.fixture_namespace=$1 and r.case_id=$2 and e.attempt_number is not null`,
        [env.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(runs.rows).toEqual([]);
      expect(attempts.rows).toEqual([]);
      expect(
        (
          (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
            .data as RoomReadModel
        ).sharedFrame,
      ).toBeNull();
      await expect(composer).toHaveValue(draft);
      await expect(
        page.getByText(/shared summary.*could not be confirmed/i),
      ).toBeVisible();
      expect(requests).toHaveLength(2);
    } finally {
      releaseMemory();
      release();
      await Promise.all([
        maya.close(),
        daniel.close(),
        db.end(),
        new Promise<void>((resolve) => relayServer.close(() => resolve())),
      ]);
    }
  });
}
