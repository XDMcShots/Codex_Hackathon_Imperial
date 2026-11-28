import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import {
  parseSharedExactLongHistoryEnvironment,
  sharedExactLongHistoryIntegrationRevision,
} from "@/server/config/shared-exact-long-history-environment";

describe("[EMO-CTX-SHR-HISTORY-029] Shared exact long-history environment", () => {
  it("defaults to disabled and accepts only exact boolean strings", () => {
    expect(parseSharedExactLongHistoryEnvironment({})).toEqual({
      enabled: false,
      integrationRevision: sharedExactLongHistoryIntegrationRevision,
    });
    expect(
      parseSharedExactLongHistoryEnvironment({
        CTX_SHARED_EXACT_LONG_HISTORY_ENABLED: "true",
      }),
    ).toEqual({
      enabled: true,
      integrationRevision: sharedExactLongHistoryIntegrationRevision,
    });
  });

  it.each(["", "TRUE", "1", "enabled"])(
    "fails closed for %j without echoing the invalid value",
    (invalidValue) => {
      expect(() =>
        parseSharedExactLongHistoryEnvironment({
          CTX_SHARED_EXACT_LONG_HISTORY_ENABLED: invalidValue,
        }),
      ).toThrow(EnvironmentConfigurationError);
      try {
        parseSharedExactLongHistoryEnvironment({
          CTX_SHARED_EXACT_LONG_HISTORY_ENABLED: invalidValue,
        });
      } catch (error) {
        expect((error as Error).message).toContain(
          "CTX_SHARED_EXACT_LONG_HISTORY_ENABLED",
        );
        if (invalidValue.length > 0) {
          expect((error as Error).message).not.toContain(invalidValue);
        }
      }
    },
  );
});
