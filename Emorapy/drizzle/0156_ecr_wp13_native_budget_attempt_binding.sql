CREATE TABLE "runtime_model_budget_attempt_bindings" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"decision_id" uuid NOT NULL,
	"spend_scope_hash" text NOT NULL,
	CONSTRAINT "runtime_model_budget_attempt_bindings_spend_scope_hash_check" CHECK ("runtime_model_budget_attempt_bindings"."spend_scope_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "runtime_model_budget_attempt_bindings" ADD CONSTRAINT "runtime_budget_attempt_binding_attempt_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_model_budget_attempt_bindings" ADD CONSTRAINT "runtime_budget_attempt_binding_decision_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."runtime_model_budget_decisions"("decision_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_model_budget_attempt_bindings_decision_uniq" ON "runtime_model_budget_attempt_bindings" USING btree ("decision_id");
