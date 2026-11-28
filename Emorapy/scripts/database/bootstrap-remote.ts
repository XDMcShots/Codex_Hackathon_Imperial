import { Client } from "pg";
import {
  bootstrapDatabase,
  parseBootstrapEnvironment,
} from "./bootstrap-database";

async function main() {
  if (process.argv.slice(2).join(" ") !== "--create")
    throw new Error("Explicit create mode required");
  const { target, options } = parseBootstrapEnvironment(process.env);
  const admin = new Client(options);
  admin.on("error", () => {}); // Later queries fail; never emit raw driver details.
  try {
    await admin.connect();
    await bootstrapDatabase(admin, target, async (database) => {
      const client = new Client({ ...options, database });
      client.on("error", () => {});
      try {
        await client.connect();
        return client;
      } catch (error) {
        await client.end().catch(() => {});
        throw error;
      }
    });
    process.stdout.write(
      JSON.stringify({ event: "database_bootstrap_locked", target }) + "\n",
    );
  } finally {
    await admin.end();
  }
}

main().catch(() => {
  process.stderr.write(
    '{"event":"database_bootstrap_failed_review_required"}\n',
  );
  process.exitCode = 1;
});
