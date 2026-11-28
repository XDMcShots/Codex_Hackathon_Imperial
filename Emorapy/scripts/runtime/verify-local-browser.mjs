import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const nextManifest = ".next/required-server-files.json";
const input = process.argv.slice(2);
const { values } = parseArgs({
  args: input[0] === "--" ? input.slice(1) : input,
  options: {
    "build-root": { type: "string" },
    "build-id": { type: "string" },
    case: { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
  },
});

const usage =
  'pnpm verify:browser:local --build-root <exact-app-root> --build-id <id> --case "tests/e2e/example.spec.ts::unique test title"';

function readBuild(root, expectedId) {
  const packageName = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ).name;
  if (packageName !== "emorapy-build-week") {
    throw new Error("The build root must contain the EMORAPY app.");
  }
  const id = readFileSync(join(root, ".next/BUILD_ID"), "utf8").trim();
  if (id !== expectedId) {
    throw new Error(
      "The existing build does not match the requested build ID.",
    );
  }
  return createHash("sha256")
    .update(readFileSync(join(root, nextManifest)))
    .digest("hex");
}

function parseCase(root, value) {
  const separator = value.indexOf("::");
  const spec = value.slice(0, separator);
  const title = value.slice(separator + 2).trim();
  if (
    separator < 0 ||
    !/^tests\/e2e\/(?:[\w-]+\/)*[\w-]+\.spec\.ts$/.test(spec) ||
    !title ||
    !existsSync(join(root, spec)) ||
    realpathSync(join(root, spec)) !== join(root, spec)
  ) {
    throw new Error(
      "Specify an existing spec and a unique test title as spec::title.",
    );
  }
  const grep = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { spec, title, grep };
}

function localProcessEnvironment() {
  const env = {
    PATH: [dirname(process.execPath), process.env.PATH]
      .filter(Boolean)
      .join(":"),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  for (const name of [
    "HOME",
    "LANG",
    "XDG_CACHE_HOME",
    "COREPACK_HOME",
    "PLAYWRIGHT_BROWSERS_PATH",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

async function selectPort() {
  const server = createServer();
  await new Promise((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  const { port } = server.address();
  await new Promise((done, reject) => {
    server.close((error) => (error ? reject(error) : done()));
  });
  return port;
}

function docker(args, env = process.env) {
  return execFileSync("docker", args, {
    env,
    encoding: "utf8",
    timeout: 15_000,
  }).trim();
}

function localPostgresImage() {
  const contextEndpoint = docker([
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]);
  const endpoints = [contextEndpoint, process.env.DOCKER_HOST].filter(Boolean);
  if (!endpoints.every((endpoint) => endpoint.startsWith("unix:///"))) {
    throw new Error("Use a local Docker Unix socket for the test database.");
  }
  const imageId = docker([
    "image",
    "inspect",
    "postgres:18-alpine",
    "--format",
    "{{.Id}}",
  ]);
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) {
    throw new Error(
      "Could not identify the locally installed PostgreSQL 18 image.",
    );
  }
  return imageId;
}

async function waitForPostgres(containerId) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const result = spawnSync(
      "docker",
      [
        "exec",
        containerId,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "emorapy",
        "-d",
        "emorapy_test",
      ],
      { stdio: "ignore", timeout: 2_000 },
    );
    if (result.status === 0) return;
    await delay(250);
  }
  throw new Error("The new loopback PostgreSQL did not become ready.");
}

function countSelectedTests(suites) {
  return suites.reduce(
    (count, suite) =>
      count +
      (suite.specs ?? []).reduce((sum, spec) => sum + spec.tests.length, 0) +
      countSelectedTests(suite.suites ?? []),
    0,
  );
}

async function verifyCase(
  root,
  selection,
  outputRoot,
  verifyBuild,
  postgresImage,
) {
  const namespace = `local-browser-${randomUUID()}`;
  const output = join(outputRoot, namespace);
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const password = randomBytes(24).toString("hex");
  let containerId;
  let status = "failed";
  let stopped = false;
  try {
    verifyBuild();
    containerId = docker(
      [
        "run",
        "--detach",
        "--rm",
        "--pull=never",
        "--name",
        namespace,
        "--label",
        `emorapy.task=${namespace}`,
        "--tmpfs",
        "/var/lib/postgresql",
        "--publish",
        "127.0.0.1::5432",
        "--env",
        "POSTGRES_PASSWORD",
        "--env",
        "POSTGRES_DB=emorapy_test",
        "--env",
        "POSTGRES_USER=emorapy",
        postgresImage,
      ],
      { ...process.env, POSTGRES_PASSWORD: password },
    );
    if (!/^[a-f0-9]{64}$/.test(containerId)) {
      throw new Error("Docker did not return the new test container identity.");
    }
    const port = docker(["port", containerId, "5432/tcp"]).match(
      /^127\.0\.0\.1:(\d+)$/,
    )?.[1];
    if (!port)
      throw new Error("The new PostgreSQL must bind only to loopback.");
    const env = {
      ...localProcessEnvironment(),
      APP_ENV: "test",
      LOG_LEVEL: "warn",
      APP_BASE_URL: `http://127.0.0.1:${await selectPort()}`,
      AUTH_PROVIDER: "demo",
      MODEL_PROVIDER: "fake",
      DATABASE_URL: `postgresql://emorapy:${password}@127.0.0.1:${port}/emorapy_test`,
      DEMO_FIXTURE_NAMESPACE: namespace,
      SESSION_SIGNING_SECRET: randomBytes(36).toString("hex"),
      PLAYWRIGHT_OUTPUT_DIR: join(output, "artifacts"),
    };
    process.stdout.write(
      `\n${selection.spec} › ${selection.title} (${namespace})\n`,
    );
    const args = [
      "test:e2e",
      selection.spec,
      "--grep",
      selection.grep,
      "--project=chromium",
    ];
    const listed = JSON.parse(
      execFileSync("pnpm", ["--silent", ...args, "--list", "--reporter=json"], {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: 30_000,
      }),
    );
    if (countSelectedTests(listed.suites) !== 1) {
      throw new Error("The selector must match exactly one test.");
    }
    await waitForPostgres(containerId);
    execFileSync("pnpm", ["prepare:test-db"], {
      cwd: root,
      env,
      stdio: "inherit",
      timeout: 90_000,
    });
    const browser = spawnSync("pnpm", args, {
      cwd: root,
      env,
      stdio: "inherit",
      timeout: 120_000,
    });
    if (browser.error) throw browser.error;
    if (browser.status !== 0)
      throw new Error("The selected browser test failed.");
    verifyBuild();
    status = "passed";
  } catch (error) {
    console.error(error.message.replaceAll(password, "[fixture password]"));
  } finally {
    if (containerId && /^[a-f0-9]{64}$/.test(containerId)) {
      try {
        const label = docker([
          "inspect",
          "--format",
          '{{index .Config.Labels "emorapy.task"}}',
          containerId,
        ]);
        if (label !== namespace)
          throw new Error("The test database owner changed.");
        docker(["stop", "--time", "5", containerId]);
        stopped = true;
      } catch (error) {
        status = "failed";
        console.error(
          `Check this run's test container ${namespace}: ${error.message}`,
        );
      }
    }
    writeFileSync(
      join(output, "result.json"),
      JSON.stringify(
        {
          buildId: values["build-id"],
          selection,
          namespace,
          containerId,
          stopped,
          status,
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  }
  return status === "passed";
}

async function main() {
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values["build-root"] || !values["build-id"] || !values.case?.length) {
    throw new Error(usage);
  }
  if (process.versions.node.split(".")[0] !== "24") {
    throw new Error("Use the project's Node 24 version.");
  }
  const root = realpathSync(resolve(values["build-root"]));
  for (const name of [
    ".env",
    ".env.local",
    ".env.production",
    ".env.production.local",
  ]) {
    if (existsSync(join(root, name))) {
      throw new Error(`Use a fixture-only build root without ${name}.`);
    }
  }
  const manifest = readBuild(root, values["build-id"]);
  const selections = values.case.map((value) => parseCase(root, value));
  const verifyBuild = () => {
    if (readBuild(root, values["build-id"]) !== manifest) {
      throw new Error("The compiled artifact changed while verifying it.");
    }
  };
  const postgresImage = localPostgresImage();
  const output = join(
    projectRoot,
    "output",
    "playwright",
    "local",
    randomUUID(),
  );
  mkdirSync(output, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(output, "build.json"),
    JSON.stringify(
      {
        root,
        buildId: values["build-id"],
        manifestSha256: manifest,
        postgresImage,
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  console.log(
    `Reusing build ${values["build-id"]} (${manifest})\nEvidence: ${output}`,
  );
  for (const selection of selections) {
    if (
      !(await verifyCase(root, selection, output, verifyBuild, postgresImage))
    )
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
