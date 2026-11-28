import { pgEnum } from "drizzle-orm/pg-core";

export const sharedMemoryAuthority = pgEnum("shared_memory_authority", [
  "shared_perspective",
  "shared_dispute",
  "shared_fact",
  "shared_agreement",
]);
