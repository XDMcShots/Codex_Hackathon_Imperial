import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import {
  parseDatabaseEnvironment,
  parseDatabaseMigrationEnvironment,
  parseDatabaseSeedEnvironment,
  parseStandaloneHostedMigrationEnvironment,
  parseTestDatabaseEnvironment,
} from "@/server/config/database-environment";

const validEnvironment = {
  APP_ENV: "test",
  APP_BASE_URL: "http://127.0.0.1:3000",
  LOG_LEVEL: "info",
  DATABASE_URL:
    "postgresql://emorapy:private-value@127.0.0.1:54329/emorapy_test",
  DEMO_FIXTURE_NAMESPACE: "build-week-test",
};

describe("parseDatabaseEnvironment", () => {
  it("keeps local reproduction on its own database", () => {
    const source = {
      ...validEnvironment,
      APP_ENV: "local",
      DATABASE_URL: validEnvironment.DATABASE_URL.replace(
        "emorapy_test",
        "emorapy_local",
      ),
    };
    expect(parseDatabaseEnvironment(source).DATABASE_URL).toBe(
      source.DATABASE_URL,
    );
  });

  it.each([
    { APP_ENV: "local" },
    {
      DATABASE_URL: validEnvironment.DATABASE_URL.replace(
        "emorapy_test",
        "emorapy_local",
      ),
    },
    ...[
      "host=remote.example.com",
      "port=6543",
      "user=postgres",
      "password=other",
      "options=-csearch_path%3Dother",
      "sslrootcert=/tmp/ca",
      "sslmode=invalid",
      "sslmode=require&sslmode=disable",
    ].map((query) => ({
      DATABASE_URL: `${validEnvironment.DATABASE_URL}?${query}`,
    })),
    { DATABASE_URL: `${validEnvironment.DATABASE_URL}#ignored` },
    { DATABASE_URL: "postgresql://127.0.0.1:54329/emorapy_test" },
  ])(
    "rejects crossed roles or ambiguous driver configuration %#",
    (override) => {
      expect(() =>
        parseDatabaseEnvironment({ ...validEnvironment, ...override }),
      ).toThrow(EnvironmentConfigurationError);
    },
  );

  it.each(["disable", "require", "verify-full"])(
    "accepts explicit supported sslmode %s",
    (mode) => {
      const source = {
        ...validEnvironment,
        DATABASE_URL: `${validEnvironment.DATABASE_URL}?sslmode=${mode}`,
      };
      expect(parseDatabaseEnvironment(source).DATABASE_URL).toBe(
        source.DATABASE_URL,
      );
    },
  );
  it("accepts an explicitly named loopback test database", () => {
    expect(parseDatabaseEnvironment(validEnvironment)).toEqual({
      APP_ENV: "test",
      DATABASE_URL: validEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: "build-week-test",
    });
  });

  it("accepts the selected Railway private database only for hosted environments", () => {
    const source = {
      ...validEnvironment,
      APP_ENV: "hosted_demo",
      APP_BASE_URL: "https://emorapy.com",
      DATABASE_URL:
        "postgresql://postgres:private-value@postgres.railway.internal:5432/railway",
      DEMO_FIXTURE_NAMESPACE: "build-week-hosted",
    };

    expect(parseDatabaseEnvironment(source)).toEqual({
      APP_ENV: "hosted_demo",
      DATABASE_URL: source.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: "build-week-hosted",
    });
  });

  it.each([
    [
      "hosted environment using a loopback database",
      { APP_ENV: "hosted_demo" },
    ],
    [
      "remote host",
      { DATABASE_URL: "postgresql://user:value@example.com/emorapy_test" },
    ],
    [
      "unapproved database name",
      {
        DATABASE_URL:
          "postgresql://user:value@127.0.0.1:54329/another_database",
      },
    ],
    [
      "public database host in a hosted environment",
      {
        APP_ENV: "hosted_demo",
        DATABASE_URL:
          "postgresql://user:value@public.proxy.example.com:5432/railway",
      },
    ],
  ])("rejects %s without exposing the connection value", (_, override) => {
    const source = { ...validEnvironment, ...override };

    expect(() => parseDatabaseEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );

    try {
      parseDatabaseEnvironment(source);
    } catch (error) {
      expect((error as Error).message).not.toContain(source.DATABASE_URL);
    }
  });
});

describe("database operation entry points", () => {
  const hosted = {
    ...validEnvironment,
    APP_ENV: "hosted_demo",
    DATABASE_URL:
      "postgresql://postgres:private-value@emorapy-v2-postgres.railway.internal:5432/railway",
  };

  it("allows explicit local/test seed and migration", () => {
    for (const source of [
      validEnvironment,
      {
        ...validEnvironment,
        APP_ENV: "local",
        DATABASE_URL: validEnvironment.DATABASE_URL.replace(
          "emorapy_test",
          "emorapy_local",
        ),
      },
    ]) {
      expect(parseDatabaseMigrationEnvironment(source)).toEqual(
        parseDatabaseEnvironment(source),
      );
      expect(parseDatabaseSeedEnvironment(source)).toEqual(
        parseDatabaseEnvironment(source),
      );
    }
  });

  it("applies the existing exact hosted guard inside the migration parser", () => {
    expect(parseDatabaseMigrationEnvironment(hosted)).toEqual(
      parseStandaloneHostedMigrationEnvironment(hosted),
    );
    for (const source of [
      { ...hosted, APP_ENV: "preview" },
      {
        ...hosted,
        DATABASE_URL: hosted.DATABASE_URL.replace(
          "emorapy-v2-postgres",
          "other",
        ),
      },
    ]) {
      expect(() => parseDatabaseMigrationEnvironment(source)).toThrow(
        EnvironmentConfigurationError,
      );
    }
  });

  it.each(["preview", "hosted_demo", "production"])(
    "rejects ordinary seed in %s",
    (APP_ENV) => {
      expect(() =>
        parseDatabaseSeedEnvironment({ ...hosted, APP_ENV }),
      ).toThrow(EnvironmentConfigurationError);
    },
  );
});

describe("parseStandaloneHostedMigrationEnvironment", () => {
  const standaloneEnvironment = {
    ...validEnvironment,
    APP_ENV: "hosted_demo",
    APP_BASE_URL: "https://candidate.example.com",
    DATABASE_URL:
      "postgresql://postgres:private-value@emorapy-v2-postgres.railway.internal:5432/railway",
    DEMO_FIXTURE_NAMESPACE: "standalone-alpha-v1",
  };

  it("accepts only the dedicated standalone hosted migration target", () => {
    expect(
      parseStandaloneHostedMigrationEnvironment(standaloneEnvironment),
    ).toEqual({
      APP_ENV: "hosted_demo",
      DATABASE_URL: standaloneEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: "standalone-alpha-v1",
    });
  });

  it.each([
    [
      "historical hosted database",
      {
        DATABASE_URL:
          "postgresql://postgres:private-value@postgres.railway.internal:5432/railway",
      },
    ],
    ["preview profile", { APP_ENV: "preview" }],
    [
      "local target",
      {
        APP_ENV: "local",
        APP_BASE_URL: "http://127.0.0.1:3000",
        DATABASE_URL:
          "postgresql://emorapy:private-value@127.0.0.1:54329/emorapy_local",
      },
    ],
  ])(
    "rejects the %s before migration without exposing its connection value",
    (_, override) => {
      const source = { ...standaloneEnvironment, ...override };

      expect(() => parseStandaloneHostedMigrationEnvironment(source)).toThrow(
        EnvironmentConfigurationError,
      );

      try {
        parseStandaloneHostedMigrationEnvironment(source);
      } catch (error) {
        expect((error as Error).message).not.toContain(source.DATABASE_URL);
      }
    },
  );
});

describe("parseTestDatabaseEnvironment", () => {
  it("accepts only the explicit loopback test target", () => {
    expect(parseTestDatabaseEnvironment(validEnvironment)).toEqual({
      APP_ENV: "test",
      DATABASE_URL: validEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: "build-week-test",
    });
  });

  it.each([
    ["local profile", { APP_ENV: "local" }],
    [
      "local development database",
      {
        APP_ENV: "local",
        DATABASE_URL:
          "postgresql://emorapy:private-value@127.0.0.1:54329/emorapy_local",
      },
    ],
    [
      "hosted Railway database",
      {
        APP_ENV: "hosted_demo",
        APP_BASE_URL: "https://emorapy.com",
        DATABASE_URL:
          "postgresql://postgres:private-value@postgres.railway.internal:5432/railway",
      },
    ],
  ])("rejects the %s without exposing its connection value", (_, override) => {
    const source = { ...validEnvironment, ...override };

    expect(() => parseTestDatabaseEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );

    try {
      parseTestDatabaseEnvironment(source);
    } catch (error) {
      expect((error as Error).message).not.toContain(source.DATABASE_URL);
    }
  });
});
