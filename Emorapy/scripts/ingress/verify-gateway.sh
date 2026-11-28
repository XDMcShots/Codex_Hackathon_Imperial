#!/usr/bin/env bash

set -euo pipefail

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repository_root="$(cd "$script_directory/../.." && pwd)"
verification_suffix="$$"
verification_network="emorapy-ingress-verification-$verification_suffix"
verification_upstream="emorapy-ingress-upstream-$verification_suffix"
verification_gateway="emorapy-ingress-gateway-$verification_suffix"
verification_image="emorapy-ingress-gateway:local"

cleanup() {
  docker rm -f "$verification_gateway" "$verification_upstream" >/dev/null 2>&1 || true
  docker network rm "$verification_network" >/dev/null 2>&1 || true
}

trap cleanup EXIT

docker info >/dev/null
docker build \
  --tag "$verification_image" \
  "$repository_root/deploy/railway/ingress" >/dev/null
docker network create "$verification_network" >/dev/null
docker run \
  --detach \
  --name "$verification_upstream" \
  --network "$verification_network" \
  node:24.13.1-alpine \
  node -e 'const http=require("node:http");http.createServer((request,response)=>{if(request.url.includes("/events")){response.writeHead(200,{"content-type":"text/event-stream"});response.write("data: first\n\n");setTimeout(()=>response.end("data: second\n\n"),2000);return;}if(request.url==="/headers"){response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify(request.headers));return;}request.resume();request.on("end",()=>{response.writeHead(204);response.end();});}).listen(3000,"0.0.0.0");' >/dev/null
docker run \
  --detach \
  --name "$verification_gateway" \
  --network "$verification_network" \
  --publish 127.0.0.1::8080 \
  --env PORT=8080 \
  --env APP_PRIVATE_HOST="$verification_upstream" \
  --env APP_PRIVATE_PORT=3000 \
  --env PRIVATE_DNS_RESOLVER=127.0.0.11 \
  "$verification_image" >/dev/null

gateway_port="$(docker port "$verification_gateway" 8080/tcp | awk -F: 'NR == 1 { print $NF }')"
test -n "$gateway_port"
gateway_origin="http://127.0.0.1:$gateway_port"

for attempt in $(seq 1 30); do
  if curl --silent --fail "$gateway_origin/gateway-health" >/dev/null; then
    break
  fi
  if [[ "$attempt" -eq 30 ]]; then
    exit 1
  fi
  sleep 1
done

gateway_health="$(curl --silent --output /dev/null --write-out '%{http_code}' "$gateway_origin/gateway-health")"
forward_status=""
for attempt in $(seq 1 30); do
  forward_status="$(curl --silent --output /dev/null --write-out '%{http_code}' "$gateway_origin/")"
  if [[ "$forward_status" == "204" ]]; then
    break
  fi
  if [[ "$attempt" -eq 30 ]]; then
    printf 'upstream_readiness=%s\n' "$forward_status" >&2
    exit 1
  fi
  sleep 1
done
header_body="$(curl --silent --header 'X-Forwarded-Host: emorapy.com' --header 'X-Real-IP: 198.51.100.20' "$gateway_origin/headers")"

operational_admitted=0
for request_number in $(seq 1 20); do
  if ((request_number % 2 == 0)); then
    verification_path="/api/health"
  else
    verification_path="/api/ready"
  fi
  verification_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --header 'X-Real-IP: 198.51.100.10' "$gateway_origin$verification_path")"
  if [[ "$verification_status" == "204" ]]; then
    operational_admitted=$((operational_admitted + 1))
  fi
done

rate_response="$(curl --silent --write-out $'\n%{http_code}' --header 'X-Real-IP: 198.51.100.10' "$gateway_origin/api/health")"
rate_status="${rate_response##*$'\n'}"
rate_body="${rate_response%$'\n'*}"
body_status="$(dd if=/dev/zero bs=1024 count=65 2>/dev/null | curl --silent --output /dev/null --write-out '%{http_code}' --request POST --data-binary @- --header 'X-Real-IP: 198.51.100.30' "$gateway_origin/api/test")"
sse_first="$(curl --silent --include --no-buffer --max-time 1.2 --header 'X-Real-IP: 198.51.100.40' "$gateway_origin/api/cases/example/events" || true)"
gateway_logs="$(docker logs "$verification_gateway" 2>&1)"

docker rm -f "$verification_upstream" >/dev/null
docker run \
  --detach \
  --name "$verification_upstream" \
  --network "$verification_network" \
  node:24.13.1-alpine \
  node -e 'require("node:http").createServer((request,response)=>{request.resume();request.on("end",()=>{response.writeHead(202);response.end();});}).listen(3000,"0.0.0.0");' >/dev/null

dynamic_dns_status=""
for attempt in $(seq 1 20); do
  dynamic_dns_status="$(curl --silent --output /dev/null --write-out '%{http_code}' "$gateway_origin/")"
  if [[ "$dynamic_dns_status" == "202" ]]; then
    break
  fi
  sleep 1
done

rate_body_contract="no"
if grep -F '"code":"rate_limited"' <<<"$rate_body" >/dev/null; then
  rate_body_contract="yes"
fi
forwarded_host_contract="no"
if grep -F '"host":"emorapy.com"' <<<"$header_body" >/dev/null; then
  forwarded_host_contract="yes"
fi
forwarded_proto_contract="no"
if grep -F '"x-forwarded-proto":"https"' <<<"$header_body" >/dev/null; then
  forwarded_proto_contract="yes"
fi
real_ip_contract="no"
if grep -F '"x-real-ip":"198.51.100.20"' <<<"$header_body" >/dev/null; then
  real_ip_contract="yes"
fi
sse_first_contract="no"
if grep -F 'data: first' <<<"$sse_first" >/dev/null; then
  sse_first_contract="yes"
fi
sse_buffering_contract="no"
if tr -d '\r' <<<"$sse_first" | grep -i -Fx 'X-Accel-Buffering: no' >/dev/null; then
  sse_buffering_contract="yes"
fi
sse_second_absent="yes"
if grep -F 'data: second' <<<"$sse_first" >/dev/null; then
  sse_second_absent="no"
fi
client_ip_absent_from_logs="yes"
if grep -F '198.51.100.10' <<<"$gateway_logs" >/dev/null; then
  client_ip_absent_from_logs="no"
fi

printf '%s\n' \
  "gateway_health=$gateway_health" \
  "forward_status=$forward_status" \
  "operational_admitted=$operational_admitted" \
  "operational_overflow=$rate_status" \
  "rate_body_contract=$rate_body_contract" \
  "body_overflow=$body_status" \
  "forwarded_host_contract=$forwarded_host_contract" \
  "forwarded_proto_contract=$forwarded_proto_contract" \
  "real_ip_contract=$real_ip_contract" \
  "sse_first_contract=$sse_first_contract" \
  "sse_buffering_contract=$sse_buffering_contract" \
  "sse_second_absent=$sse_second_absent" \
  "dynamic_dns_status=$dynamic_dns_status" \
  "client_ip_absent_from_logs=$client_ip_absent_from_logs"

[[ "$gateway_health" == "200" ]]
[[ "$forward_status" == "204" ]]
[[ "$operational_admitted" -eq 20 ]]
[[ "$rate_status" == "429" ]]
[[ "$rate_body_contract" == "yes" ]]
[[ "$body_status" == "413" ]]
[[ "$forwarded_host_contract" == "yes" ]]
[[ "$forwarded_proto_contract" == "yes" ]]
[[ "$real_ip_contract" == "yes" ]]
[[ "$sse_first_contract" == "yes" ]]
[[ "$sse_buffering_contract" == "yes" ]]
[[ "$sse_second_absent" == "yes" ]]
[[ "$client_ip_absent_from_logs" == "yes" ]]
[[ "$dynamic_dns_status" == "202" ]]
