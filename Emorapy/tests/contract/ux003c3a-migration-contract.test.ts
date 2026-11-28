import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const migrationPath = fileURLToPath(
  new URL("../../drizzle/0101_busy_jocasta.sql", import.meta.url),
);

describe("UX-003C3A constraint-only migration", () => {
  const sql = readFileSync(migrationPath, "utf8");

  it("changes only the existing intervention authority constraint", () => {
    expect(sql.match(/ALTER TABLE "ai_interventions"/g)).toHaveLength(2);
    expect(sql).toContain('DROP CONSTRAINT "ai_interventions_authority_shape"');
    expect(sql).toContain(
      'ADD CONSTRAINT "ai_interventions_authority_shape" CHECK',
    );
    expect(sql).not.toMatch(
      /\b(?:ADD COLUMN|DROP COLUMN|CREATE TABLE|DROP TABLE|UPDATE|DELETE FROM|INSERT INTO)\b/i,
    );
  });

  it("admits combined participant Guide rows without weakening direct or server-policy shapes", () => {
    const participantGuideBranch = sql.slice(
      sql.lastIndexOf(
        `or ("ai_interventions"."trigger_type"::text = 'clarify_fact_perspective_boundary'`,
      ),
    );
    expect(participantGuideBranch).toContain(
      `"ai_interventions"."initiator_type" = 'participant'`,
    );
    expect(participantGuideBranch).toContain(
      `"ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'`,
    );
    expect(participantGuideBranch).not.toContain(
      `"ai_interventions"."direct_mention_message_id" is null`,
    );
    expect(sql).toContain(
      `"ai_interventions"."trigger_type"::text = 'direct_mention'`,
    );
    expect(sql).toContain(
      `"ai_interventions"."initiator_type" = 'server_policy'`,
    );
  });
});
