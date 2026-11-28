ALTER TABLE "relationship_room_preferences" DROP CONSTRAINT "relationship_room_preferences_user_id_users_id_fk";
--> statement-breakpoint
CREATE UNIQUE INDEX "users_namespace_id_unique" ON "users" USING btree ("fixture_namespace","id");--> statement-breakpoint
ALTER TABLE "relationship_room_preferences" ADD CONSTRAINT "relationship_room_preferences_user_scope_fk" FOREIGN KEY ("fixture_namespace","user_id") REFERENCES "public"."users"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
