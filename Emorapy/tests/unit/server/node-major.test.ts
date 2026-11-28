import { describe, expect, it } from "vitest";

import {
  assertProductNodeMajor,
  parseNodeMajor,
  UnsupportedNodeMajorError,
} from "../../../scripts/runtime/node-major";

describe("Product verification Node major", () => {
  it.each(["24", "24.13.1", "v24.14.0"])(
    "accepts the repository-pinned major from %s",
    (version) => {
      expect(assertProductNodeMajor(version)).toBe(24);
    },
  );

  it.each(["23.11.1", "25.0.0", "v26.5.0"])(
    "rejects unsupported major %s",
    (version) => {
      expect(() => assertProductNodeMajor(version)).toThrow(
        UnsupportedNodeMajorError,
      );
    },
  );

  it.each(["", "latest", "v", ".24"])(
    "rejects malformed version input %s",
    (version) => {
      expect(parseNodeMajor(version)).toBeNull();
      expect(() => assertProductNodeMajor(version)).toThrow(
        UnsupportedNodeMajorError,
      );
    },
  );
});
