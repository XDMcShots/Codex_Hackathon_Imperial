ALTER TABLE "users" ADD COLUMN "auth_provider" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "auth_subject" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "connection_code" text;--> statement-breakpoint
CREATE UNIQUE INDEX "users_namespace_auth_subject_unique" ON "users" USING btree ("fixture_namespace","auth_provider","auth_subject");--> statement-breakpoint
CREATE UNIQUE INDEX "users_namespace_connection_code_unique" ON "users" USING btree ("fixture_namespace","connection_code");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_auth_identity_pair_check" CHECK (("users"."auth_provider" is null and "users"."auth_subject" is null) or ("users"."auth_provider" = 'clerk' and "users"."auth_subject" is not null));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_connection_code_format_check" CHECK ("users"."connection_code" is null or "users"."connection_code" ~ '^[A-HJ-NP-Z2-9]{12}$');