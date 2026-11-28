#!/bin/bash
# ENV-001 operator-only TLS lifecycle. No SQL, data reset or key export.
set -euo pipefail
umask 077

die() { printf 'development-tls: %s\n' "$1" >&2; exit 1; }
[[ $# -ge 2 && $# -le 3 ]] || die 'expected ACTION CA_SHA256 [generation]'
action=$1
ca_pin=$2
[[ "$ca_pin" =~ ^[a-f0-9]{64}$ ]] || die 'invalid CA fingerprint'
case "$action" in check|ensure|renew|launch|activate) ;; *) die 'unknown action';; esac
[[ "$action" == activate || $# == 2 ]] || die 'unexpected argument'
[[ $(id -u) == 0 ]] || die 'requires the scoped container operator'
[[ ${RAILWAY_PROJECT_ID:-} == c16febcf-8284-4d25-9dbb-db62cdd1fe37 &&
   ${RAILWAY_ENVIRONMENT_ID:-} == 4fbf8308-fdf1-4f6f-ae46-72efa9e31f17 &&
   ${RAILWAY_SERVICE_ID:-} == 4352a989-c620-4698-bd6e-bd80c4c0681e ]] || die 'wrong Railway target'
[[ ${PGDATA:-} == /var/lib/postgresql/data/pgdata ]] || die 'unexpected PGDATA'
[[ $(< "$PGDATA/PG_VERSION") == 18 ]] || die 'requires an existing PostgreSQL 18 cluster'
public_host=${RAILWAY_TCP_PROXY_DOMAIN:-}
private_host=${RAILWAY_PRIVATE_DOMAIN:-}
[[ "$public_host" =~ ^[a-z0-9][a-z0-9-]*\.proxy\.rlwy\.net$ ]] || die 'invalid public hostname'
[[ "$private_host" == emorapy-v2-staging-postgres.railway.internal ]] || die 'wrong private hostname'
root=/var/lib/postgresql/data/emorapy-tls
original=/var/lib/postgresql/data/certs
fingerprint() { openssl x509 -in "$1" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f'; }
key_matches() {
  [[ $(openssl pkey -in "$1" -pubout 2>/dev/null | sha256sum) == \
     $(openssl x509 -in "$2" -pubkey -noout | sha256sum) ]]
}

# A stable sibling lock also protects first installation. No lock-file deletion.
exec 7>> /var/lib/postgresql/data/.emorapy-tls.lock
flock -w 15 7 || die 'another certificate operation is active'
if [[ ! -e "$root" ]]; then
  [[ "$action" == ensure || "$action" == launch ]] || die 'TLS store is not initialized'
  [[ $(fingerprint "$original/root.crt") == "$ca_pin" ]] || die 'original CA identity changed'
  key_matches "$original/root.key" "$original/root.crt" || die 'original CA key mismatch'
  openssl x509 -in "$original/root.crt" -checkend 18144000 -noout >/dev/null || die 'CA rotation required before installation'
  stage=$(mktemp -d /var/lib/postgresql/data/emorapy-tls-init.XXXXXXXXXX)
  install -m 600 "$original/root.key" "$stage/root.key"
  install -m 644 "$original/root.crt" "$stage/root.crt"
  chown root:postgres "$stage"
  chmod 750 "$stage"
  sync "$stage/root.key" "$stage/root.crt" "$stage"
  mv -T "$stage" "$root"
fi
[[ -d "$root" && ! -L "$root" ]] || die 'unexpected TLS store'
[[ $(fingerprint "$root/root.crt") == "$ca_pin" ]] || die 'stored CA identity changed'
[[ $(stat -c '%u:%a' "$root/root.key") == 0:600 ]] || die 'CA key permissions changed'
key_matches "$root/root.key" "$root/root.crt" || die 'stored CA key mismatch'
openssl verify -CAfile "$root/root.crt" "$root/root.crt" >/dev/null || die 'CA is not valid'

valid_generation() {
  local generation=$1 horizon=$2
  [[ "$generation" =~ ^generation\.[a-zA-Z0-9]{10}$ ]] || return 1
  local dir="$root/$generation"
  [[ -d "$dir" && ! -L "$dir" && ! -L "$dir/server.key" && ! -L "$dir/server.crt" ]] || return 1
  [[ $(stat -c '%u:%a' "$dir/server.key") == "$(id -u postgres):600" ]] || return 1
  key_matches "$dir/server.key" "$dir/server.crt" || return 1
  openssl x509 -in "$dir/server.crt" -checkend "$horizon" -noout >/dev/null || return 1
  for host in "$public_host" "$private_host" localhost; do
    openssl verify -purpose sslserver -CAfile "$root/root.crt" -verify_hostname "$host" "$dir/server.crt" >/dev/null 2>&1 || return 1
  done
}

activate() {
  valid_generation "$1" 0 || die 'generation validation failed; current unchanged'
  [[ ! -e "$root/current" || -L "$root/current" ]] || die 'current is not an owned symlink'
  # The new generation is complete before one atomic pointer replacement.
  local link="$root/activation.$(openssl rand -hex 12)"
  ln -s "$1" "$link"
  mv -Tf "$link" "$root/current"
  sync "$root"
  printf 'development-tls: activated %s\n' "$1"
}

current=$(readlink "$root/current" || true)
if [[ "$action" == activate ]]; then
  [[ $# == 3 ]] || die 'activation requires an exact retained generation'
  activate "$3"
elif [[ "$action" == check ]]; then
  valid_generation "$current" 2592000 || die 'renewal or repair required within 30 days'
elif [[ "$action" == renew ]] || ! valid_generation "$current" 2592000; then
  # 180-day leaf, 30-day renewal window. Never silently replace the CA.
  openssl x509 -in "$root/root.crt" -checkend 18144000 -noout >/dev/null || die 'CA rotation required; current unchanged'
  dir=$(mktemp -d "$root/generation.XXXXXXXXXX")
  chown root:postgres "$dir"
  chmod 750 "$dir"
  openssl req -new -newkey rsa:2048 -nodes -keyout "$dir/server.key" -out "$dir/server.csr" -subj /CN=emorapy-development >/dev/null 2>&1
  printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' "subjectAltName=DNS:$public_host,DNS:$private_host,DNS:localhost" > "$dir/extensions.cnf"
  openssl x509 -req -in "$dir/server.csr" -CA "$root/root.crt" -CAkey "$root/root.key" -set_serial "0x$(openssl rand -hex 16)" -days 180 -sha256 -extfile "$dir/extensions.cnf" -out "$dir/server.crt" >/dev/null 2>&1
  chown postgres:postgres "$dir/server.key"
  chmod 600 "$dir/server.key"
  chmod 644 "$dir/server.crt"
  sync "$dir/server.key" "$dir/server.crt" "$dir"
  activate "${dir##*/}"
fi

openssl x509 -in "$root/current/server.crt" -noout -dates -fingerprint -sha256 -ext subjectAltName
if ! openssl x509 -in "$root/root.crt" -checkend 18144000 -noout >/dev/null; then
  printf 'development-tls: CA rotation planning required before next issuance\n' >&2
fi
# Do not leave the certificate lock held for the database lifetime.
flock -u 7
exec 7>&-
if [[ "$action" == launch ]]; then
  exec /usr/local/bin/wrapper.sh postgres -p 5432 -c 'listen_addresses=*' \
    -c ssl=on -c "ssl_cert_file=$root/current/server.crt" \
    -c "ssl_key_file=$root/current/server.key" -c "ssl_ca_file=$root/root.crt"
fi
