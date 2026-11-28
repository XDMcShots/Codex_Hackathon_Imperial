import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  parse: vi.fn(),
  bootstrap: vi.fn(),
  connect: vi.fn(),
  end: vi.fn(),
}));
vi.mock("../../../scripts/database/bootstrap-database", () => ({
  parseBootstrapEnvironment: mocks.parse,
  bootstrapDatabase: mocks.bootstrap,
}));
vi.mock("pg", () => ({
  Client: class {
    connect = mocks.connect;
    end = mocks.end;
    on() {
      return this;
    }
  },
}));
const argv = process.argv;
let exitCode: typeof process.exitCode;
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  exitCode = process.exitCode;
  process.exitCode = undefined;
  process.argv = ["node", "bootstrap-remote.ts", "--create"];
  mocks.parse.mockReturnValue({ target: "development", options: {} });
  mocks.connect.mockResolvedValue(undefined);
  mocks.end.mockResolvedValue(undefined);
  mocks.bootstrap.mockResolvedValue(undefined);
});
afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.restoreAllMocks();
});
it.each(["success", "missing-flag", "config", "connection", "operation"])(
  "bootstrap CLI bounds %s and never prints driver details",
  async (mode) => {
    if (mode === "missing-flag") process.argv = ["node", "bootstrap-remote.ts"];
    if (mode === "config")
      mocks.parse.mockImplementation(() => {
        throw new Error("synthetic-secret");
      });
    if (mode === "connection")
      mocks.connect.mockRejectedValue(new Error("synthetic-secret"));
    if (mode === "operation")
      mocks.bootstrap.mockRejectedValue(new Error("synthetic-secret"));
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await import("../../../scripts/database/bootstrap-remote");
    await vi.waitFor(() =>
      mode === "success"
        ? expect(stdout).toHaveBeenCalled()
        : expect(process.exitCode).toBe(1),
    );
    expect(String(stdout.mock.calls) + String(stderr.mock.calls)).not.toContain(
      "synthetic-secret",
    );
    expect(mocks.end).toHaveBeenCalledTimes(
      ["success", "connection", "operation"].includes(mode) ? 1 : 0,
    );
    if (mode === "success") {
      expect(mocks.bootstrap).toHaveBeenCalledOnce();
      expect(String(stdout.mock.calls)).toContain("database_bootstrap_locked");
    }
  },
);
