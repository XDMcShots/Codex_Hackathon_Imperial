/** Reviewed operator SQL for freshly provisioned ENV-002 databases. No connection or credentials. */
export function remoteRolePolicy(
  target: "development" | "production",
  state: "active" | "locked" = "active",
): string {
  if (target !== "development" && target !== "production") {
    throw new Error("Unknown database target");
  }
  if (state !== "active" && state !== "locked")
    throw new Error("Unknown role state");
  const database = `emorapy_${target}`;
  const runtime = `${database}_runtime`;
  const migrator = `${database}_migrator`;
  return `BEGIN;
DO $guard$
BEGIN
  IF current_database() <> '${database}' THEN
    RAISE EXCEPTION 'Unexpected database target';
  END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('${runtime}', '${migrator}')) <> 2
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('${runtime}', '${migrator}')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR ${state === "active" ? "NOT rolcanlogin" : "rolcanlogin"}))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member IN
      (SELECT oid FROM pg_roles WHERE rolname IN ('${runtime}', '${migrator}')))
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> '${migrator}'
    OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) <> '${migrator}')
  THEN RAISE EXCEPTION 'Database roles require clean isolated ownership'; END IF;
END
$guard$;
REVOKE ALL ON DATABASE "${database}" FROM PUBLIC;
REVOKE ALL ON DATABASE "${database}" FROM "${runtime}";
GRANT CONNECT ON DATABASE "${database}" TO "${runtime}";
ALTER SCHEMA public OWNER TO "${migrator}";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM "${runtime}";
GRANT USAGE ON SCHEMA public TO "${runtime}";
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, "${runtime}";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${runtime}";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, "${runtime}";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${runtime}";
ALTER DEFAULT PRIVILEGES FOR ROLE "${migrator}" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${runtime}";
ALTER DEFAULT PRIVILEGES FOR ROLE "${migrator}" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO "${runtime}";
COMMIT;`;
}
