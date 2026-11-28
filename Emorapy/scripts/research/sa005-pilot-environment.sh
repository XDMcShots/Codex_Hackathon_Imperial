#!/usr/bin/env bash

set -euo pipefail

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repository_root="$(cd "$script_directory/../.." && pwd)"

container_name="emorapy-sa005-pilot-postgres-18"
scope_label="com.emorapy.scope"
scope_value="sa005-pilot"
manager_label="com.emorapy.managed-by"
manager_value="sa005-pilot-environment"
database_port="54331"
application_port="3115"
database_url="postgresql://emorapy@127.0.0.1:${database_port}/emorapy_test"
application_url="http://127.0.0.1:${application_port}"
candidate_application_source="9c239857b1de4887674378dd6164e28d8f511864"
application_paths=(
  src
  drizzle
  public
  package.json
  pnpm-lock.yaml
  next.config.ts
  postcss.config.mjs
  tsconfig.json
)

usage() {
  printf '%s\n' \
    "Usage: scripts/research/sa005-pilot-environment.sh <command>" \
    "" \
    "Commands:" \
    "  prepare  Create a new disposable PostgreSQL 18 target, migrate, seed, and build" \
    "  serve    Start the prepared production build on ${application_url}" \
    "  status   Report only the task-owned database state" \
    "  cleanup  Stop and remove only the exact task-owned disposable database"
}

require_docker() {
  command -v docker >/dev/null 2>&1 || {
    printf '%s\n' "Docker is required for the SA-005 pilot environment." >&2
    exit 1
  }
  docker info >/dev/null
}

require_node_24() {
  command -v node >/dev/null 2>&1 || {
    printf '%s\n' "Node.js 24 is required for the SA-005 pilot environment." >&2
    exit 1
  }

  local node_major
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if [[ "$node_major" != "24" ]]; then
    printf '%s\n' \
      "Refusing to prepare or serve the pilot outside the repository's Node.js 24 runtime." >&2
    exit 1
  fi
}

assert_frozen_application_source() {
  command -v git >/dev/null 2>&1 || {
    printf '%s\n' "Git is required to verify the frozen SA-005 application source." >&2
    exit 1
  }

  if [[ "$(git -C "$repository_root" branch --show-current)" != "Emorapy2.0" ]]; then
    printf '%s\n' "Refusing to run the SA-005 pilot outside Emorapy2.0." >&2
    exit 1
  fi

  git -C "$repository_root" cat-file -e "${candidate_application_source}^{commit}"
  if ! git -C "$repository_root" diff --quiet \
    "${candidate_application_source}..HEAD" -- "${application_paths[@]}"; then
    printf '%s\n' \
      "Refusing to run: application-bearing files differ from the frozen SA-005 candidate." >&2
    exit 1
  fi

  if [[ -n "$(git -C "$repository_root" status --porcelain -- "${application_paths[@]}")" ]]; then
    printf '%s\n' \
      "Refusing to run: application-bearing files contain staged, modified, or untracked changes." >&2
    exit 1
  fi
}

container_exists() {
  docker container inspect "$container_name" >/dev/null 2>&1
}

container_label() {
  local label_name="$1"
  docker container inspect \
    --format "{{ index .Config.Labels \"${label_name}\" }}" \
    "$container_name"
}

assert_owned_container() {
  local actual_scope
  local actual_manager

  container_exists || {
    printf '%s\n' "The SA-005 pilot database is not present." >&2
    exit 1
  }

  actual_scope="$(container_label "$scope_label")"
  actual_manager="$(container_label "$manager_label")"
  if [[ "$actual_scope" != "$scope_value" || "$actual_manager" != "$manager_value" ]]; then
    printf '%s\n' \
      "Refusing to manage a container without the exact SA-005 ownership labels." >&2
    exit 1
  fi
}

cleanup_owned_container() {
  assert_owned_container
  docker rm --force "$container_name" >/dev/null
  if container_exists; then
    printf '%s\n' "SA-005 pilot database cleanup did not remove the container." >&2
    exit 1
  fi
}

run_with_pilot_environment() {
  env \
    APP_ENV=test \
    APP_BASE_URL="$application_url" \
    LOG_LEVEL=warn \
    AUTH_PROVIDER=demo \
    SESSION_SIGNING_SECRET=synthetic-sa005-pilot-session-secret-2026 \
    JUDGE_ACCESS_USERNAME= \
    JUDGE_ACCESS_PASSWORD= \
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY= \
    CLERK_SECRET_KEY= \
    CLERK_JUDGE_MAYA_USER_ID= \
    CLERK_JUDGE_DANIEL_USER_ID= \
    DATABASE_URL="$database_url" \
    DEMO_FIXTURE_NAMESPACE=sa005-pilot-001 \
    MODEL_PROVIDER=fake \
    OPENAI_API_KEY= \
    RUNTIME_BUDGET_PROFILE=disabled \
    RUNTIME_BUDGET_ENVIRONMENT= \
    RUNTIME_BUDGET_HASH_SECRET= \
    "$@"
}

prepare() {
  require_docker
  require_node_24
  assert_frozen_application_source
  if container_exists; then
    printf '%s\n' \
      "Refusing to reuse an existing SA-005 pilot database; run cleanup after checking ownership." >&2
    exit 1
  fi

  docker run \
    --detach \
    --name "$container_name" \
    --label "${scope_label}=${scope_value}" \
    --label "${manager_label}=${manager_value}" \
    --publish "127.0.0.1:${database_port}:5432" \
    --tmpfs /var/lib/postgresql:rw,noexec,nosuid,size=1g \
    --env POSTGRES_DB=emorapy_test \
    --env POSTGRES_USER=emorapy \
    --env POSTGRES_HOST_AUTH_METHOD=trust \
    postgres:18-alpine >/dev/null

  local ready="no"
  for attempt in $(seq 1 60); do
    if docker exec "$container_name" \
      pg_isready --username emorapy --dbname emorapy_test >/dev/null 2>&1; then
      ready="yes"
      break
    fi
    sleep 1
  done

  if [[ "$ready" != "yes" ]]; then
    docker logs --tail 20 "$container_name" >&2 || true
    cleanup_owned_container
    printf '%s\n' "The disposable PostgreSQL 18 target did not become ready." >&2
    exit 1
  fi

  if ! (
    cd "$repository_root"
    run_with_pilot_environment pnpm assert:test-db
    run_with_pilot_environment pnpm db:migrate
    run_with_pilot_environment pnpm db:seed
    run_with_pilot_environment pnpm build
    run_with_pilot_environment pnpm inspect:bundle
  ); then
    cleanup_owned_container
    printf '%s\n' "Pilot preparation failed and its disposable database was removed." >&2
    exit 1
  fi

  printf '%s\n' \
    "pilot_database=ready" \
    "application_build=ready" \
    "application_source=${candidate_application_source}" \
    "model_provider=fake" \
    "application_url=${application_url}" \
    "next_action=scripts/research/sa005-pilot-environment.sh serve"
}

serve() {
  require_docker
  require_node_24
  assert_frozen_application_source
  assert_owned_container
  if [[ ! -f "$repository_root/.next/BUILD_ID" ]]; then
    printf '%s\n' "No prepared production build exists; run prepare first." >&2
    exit 1
  fi

  cd "$repository_root"
  run_with_pilot_environment \
    pnpm exec next start --hostname 127.0.0.1 --port "$application_port"
}

status() {
  require_docker
  if ! container_exists; then
    printf '%s\n' "pilot_database=absent"
    return
  fi

  assert_owned_container
  printf '%s\n' \
    "pilot_database=$(docker container inspect --format '{{.State.Status}}' "$container_name")" \
    "ownership=verified" \
    "persistent_volume=none"
}

cleanup() {
  require_docker
  if ! container_exists; then
    printf '%s\n' "pilot_database=already_absent"
    return
  fi

  cleanup_owned_container
  printf '%s\n' \
    "pilot_database=removed" \
    "persistent_volume=none" \
    "database_readback=unavailable"
}

case "${1:-}" in
  prepare)
    prepare
    ;;
  serve)
    serve
    ;;
  status)
    status
    ;;
  cleanup)
    cleanup
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
