#!/usr/bin/env python3
"""Bounded loopback HTTPS fixtures for ACTIVE-054 synthetic HTTP qualification.

Run only within the registered synthetic verification budget. Retain every
fixture, reservation and result artifact. It never reads a Railway auth file or prints
request bodies, Authorization values, curl output, or private-key bytes.
"""

import base64
import fcntl
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import socket
import ssl
import stat
import subprocess
import sys
import threading
import time
import uuid


PUBLIC_AUTH = "ACTIVE054_PUBLIC_AUTH"
PUBLIC_LEGACY = "PUBLIC_LEGACY_UNUSED"
PUBLIC_REFRESH = "PUBLIC_REFRESH_UNUSED"
VALUE_PREFIX = "ACTIVE054_NON_SECRET_INPUT_"
PROJECT_ID = "c16febcf-8284-4d25-9dbb-db62cdd1fe37"
ENVIRONMENT_ID = "31279dae-117a-4875-ac3a-579a5dfc65d6"
SERVICE_ID = "9a320755-a799-4ca4-b543-6d411fec75b8"
NATIVE_TEST_HASH = "a" * 40
MAXIMUMS = {"curl": 96, "http": 128, "listener": 12}


class FixtureFailure(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise FixtureFailure(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")


def current_environment(extra=None):
    """Construct a small environment; HOME and TMPDIR are passed through unchanged."""
    environment = {"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"}
    for name in ("HOME", "TMPDIR", "ACTIVE054_HTTP_BUDGET_DIR"):
        value = os.environ.get(name)
        if value is not None:
            environment[name] = value
    if extra:
        environment.update(extra)
    return environment


def validate_private_directory(path):
    path = Path(path)
    require(path.is_absolute(), "directory must be absolute")
    require(path == path.resolve(strict=True), "directory path must not traverse a symlink")
    metadata = os.lstat(str(path))
    require(stat.S_ISDIR(metadata.st_mode), "expected a real directory")
    require(metadata.st_uid == os.getuid(), "directory must belong to current user")
    require(stat.S_IMODE(metadata.st_mode) == 0o700, "directory mode must be 0700")
    return path


def create_private_directory(path):
    path = Path(path)
    require(path.is_absolute(), "new directory must be absolute")
    require(path.parent.is_dir() and path.parent == path.parent.resolve(strict=True), "parent must exist without symlinks")
    old_umask = os.umask(0o077)
    try:
        os.mkdir(str(path), 0o700)
    finally:
        os.umask(old_umask)
    return validate_private_directory(path)


def write_exclusive(path, data, mode=0o600):
    """Create a retained regular file once, with no symlink or overwrite path."""
    path = Path(path)
    require(path.parent.is_dir() and path.parent == path.parent.resolve(strict=True), "file parent must be a real directory")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    descriptor = os.open(str(path), flags, mode)
    try:
        view = memoryview(data)
        offset = 0
        while offset < len(view):
            written = os.write(descriptor, view[offset:])
            require(written > 0, "short fixture write")
            offset += written
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    metadata = os.lstat(str(path))
    require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.getuid(), "fixture must be an owned regular file")
    require(stat.S_IMODE(metadata.st_mode) == mode, "fixture mode mismatch")
    return path


class ReservationLedger:
    """Persistent file-per-reservation counts with an exclusive cross-process lock."""

    def __init__(self, output_directory):
        self.local_counts = {kind: 0 for kind in MAXIMUMS}
        configured = os.environ.get("ACTIVE054_HTTP_BUDGET_DIR")
        if configured is None:
            self.directory = create_private_directory(Path(output_directory) / "http-budget")
        else:
            configured_path = Path(configured)
            require(configured_path.is_absolute(), "shared budget directory must be absolute")
            self.directory = validate_private_directory(configured_path)
        self.lock_path = self.directory / ".reservation.lock"

    def _open_lock(self):
        flags = os.O_RDWR | os.O_CREAT
        flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
        descriptor = os.open(str(self.lock_path), flags, 0o600)
        metadata = os.fstat(descriptor)
        require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.getuid(), "unsafe budget lock")
        require(stat.S_IMODE(metadata.st_mode) == 0o600, "budget lock mode must be 0600")
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        return descriptor

    def _count_locked(self, kind):
        prefix = kind + "-"
        count = 0
        with os.scandir(str(self.directory)) as entries:
            for entry in entries:
                if not entry.name.startswith(prefix):
                    continue
                require(entry.name.endswith(".reserve"), "unknown ledger entry for budget category")
                metadata = entry.stat(follow_symlinks=False)
                require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.getuid(), "unsafe reservation entry")
                require(stat.S_IMODE(metadata.st_mode) == 0o600, "reservation mode must be 0600")
                count += 1
        return count

    def reserve(self, kind, tag):
        require(kind in MAXIMUMS, "unknown reservation category")
        descriptor = self._open_lock()
        try:
            count = self._count_locked(kind)
            require(count < MAXIMUMS[kind], "cumulative ACTIVE-054 fixture budget exhausted")
            reservation_id = uuid.uuid4().hex
            record = json_bytes({"kind": kind, "reservationID": reservation_id, "tag": tag, "time": int(time.time())})
            path = write_exclusive(self.directory / (kind + "-" + reservation_id + ".reserve"), record)
            self.local_counts[kind] += 1
            return path
        finally:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
            os.close(descriptor)

    def counts(self):
        descriptor = self._open_lock()
        try:
            return {kind: self._count_locked(kind) for kind in MAXIMUMS}
        finally:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
            os.close(descriptor)


class RunIDPool:
    """Allocate each HTTP operation directory from the fixture's fixed scope list."""

    def __init__(self, run_ids):
        require(len(run_ids) >= 2, "scope must reserve one capture and one HTTP run ID")
        self.run_ids = tuple(run_ids)
        self.next_index = 1  # Index zero is the fixed capture directory.

    def allocate(self):
        require(self.next_index < len(self.run_ids), "preallocated HTTP run IDs exhausted")
        run_id = self.run_ids[self.next_index]
        self.next_index += 1
        return run_id

    @property
    def allocated_count(self):
        return self.next_index - 1


def create_tls_pair(directory, name, serial):
    """Generate a retained self-signed localhost certificate and key with LibreSSL."""
    openssl_working_directory = create_private_directory(Path(directory) / (name + "-openssl-work"))
    config_path = Path(directory) / (name + ".cnf")
    key_path = Path(directory) / (name + ".key")
    certificate_path = Path(directory) / (name + ".pem")
    config = (
        "RANDFILE=./fixture-random-seed\n"
        "[req]\n"
        "distinguished_name=dn\n"
        "x509_extensions=v3_req\n"
        "prompt=no\n"
        "[dn]\n"
        "CN=ACTIVE054 loopback-only fixture\n"
        "[v3_req]\n"
        "basicConstraints=critical,CA:TRUE\n"
        "keyUsage=critical,digitalSignature,keyCertSign,cRLSign\n"
        "extendedKeyUsage=serverAuth\n"
        "subjectAltName=IP:127.0.0.1\n"
    ).encode("ascii")
    write_exclusive(config_path, config)
    require(not key_path.exists() and not certificate_path.exists(), "TLS output path already exists")
    version = subprocess.run(
        ["/usr/bin/openssl", "version"],
        env=current_environment(), stdin=subprocess.DEVNULL, capture_output=True, timeout=5, check=False
    )
    require(version.returncode == 0 and b"LibreSSL" in version.stdout, "expected the system LibreSSL generator")
    command = [
        "/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", str(key_path), "-out", str(certificate_path), "-days", "2",
        "-set_serial", str(serial), "-config", str(config_path), "-extensions", "v3_req"
    ]
    old_umask = os.umask(0o077)
    try:
        generated = subprocess.run(
            command, env=current_environment(), cwd=str(openssl_working_directory),
            stdin=subprocess.DEVNULL, capture_output=True, timeout=20, check=False
        )
    finally:
        os.umask(old_umask)
    require(generated.returncode == 0, "LibreSSL fixture generation failed")
    for path in (key_path, certificate_path):
        metadata = os.lstat(str(path))
        require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.getuid(), "unsafe generated TLS fixture")
        require(stat.S_IMODE(metadata.st_mode) == 0o600, "generated TLS fixture mode must be 0600")
    return certificate_path.read_bytes(), key_path


class CaseContext:
    def __init__(self, name, slot_id):
        self.name = name
        self.slot_id = slot_id
        self.requests = 0
        self.body_shape_valid = True


class LoopbackServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    allow_reuse_address = False

    def handle_error(self, _request, _client_address):
        return


class FixtureHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ACTIVE054Fixture/1"
    sys_version = ""

    def log_message(self, _format, *_args):
        return

    def parse_request(self):
        if not super().parse_request():
            return False
        if not self._reserve():
            return False
        return True

    def _reserve(self):
        if getattr(self, "_active054_reserved", False):
            return True
        listener = self.server.listener_name
        tag = "http:" + listener + ":" + str(self.command) + ":" + str(self.path)
        try:
            self.server.fleet.ledger.reserve("http", tag)
        except FixtureFailure:
            self.server.fleet.budget_failure = True
            self.close_connection = True
            return False
        self._active054_reserved = True
        self.server.fleet.listener_counts[listener] += 1
        return True

    def _send(self, status, body=b"fixture", headers=None):
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.end_headers()
            if body:
                self.wfile.write(body)
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError, OSError):
            pass
        self.close_connection = True

    def handle_expect_100(self):
        if not self._reserve():
            return False
        self.server.fleet.unexpected_expect = True
        self._send(417, b"fixture")
        return False

    def do_GET(self):
        if not self._reserve():
            return
        if self.path == "/redirect-control" and self.server.listener_name == "originTLS":
            destination = "https://127.0.0.1:" + str(self.server.fleet.ports["sinkTLS"]) + "/control"
            self._send(302, b"fixture", {"Location": destination})
            return
        if self.path == "/control":
            if self.headers.get("X-ACTIVE054-CURLRC-CANARY") == "loaded":
                self.server.fleet.curlrc_canary_seen = True
            self._send(200, b"{\"control\":true}")
            return
        self._send(404)

    def do_POST(self):
        if not self._reserve():
            return
        try:
            size_text = self.headers.get("Content-Length", "")
            size = int(size_text)
        except (TypeError, ValueError):
            self._send(400)
            return
        if size < 1 or size > 16384:
            self._send(413)
            return
        body = self.rfile.read(size)
        context = self.server.fleet.context_for_body(body)
        if context is None:
            self._send(400)
            return
        context.requests += 1
        context.body_shape_valid = context.body_shape_valid and self.server.fleet.valid_request_shape(self, body, context)
        self.server.fleet.native_request_counts[self.server.listener_name] += 1
        if self.path != "/graphql/v2":
            self._send(404)
            return

        scenario = context.name
        exact_response = b'{"data":{"variableUpsert":true}}'
        if scenario == "success":
            self._send(200, exact_response)
        elif scenario == "false":
            self._send(200, b'{"data":{"variableUpsert":false}}')
        elif scenario == "errors":
            self._send(200, b'{"data":{"variableUpsert":true},"errors":[{"message":"fixture"}]}')
        elif scenario == "extra":
            self._send(200, b'{"data":{"variableUpsert":true},"extra":true}')
        elif scenario == "echo":
            self._send(200, body)
        elif scenario == "malformed":
            self._send(200, b'{"data":not-json}')
        elif scenario == "duplicate":
            self._send(200, b'{"data":{"variableUpsert":true,"variableUpsert":true}}')
        elif scenario == "flood":
            self._send(200, b"x" * 8192)
        elif scenario.startswith("redirect-"):
            status = int(scenario.split("-", 1)[1])
            destination = "https://127.0.0.1:" + str(self.server.fleet.ports["originTLS"]) + "/graphql/v2"
            self._send(status, b"fixture", {"Location": destination})
        elif scenario == "downgrade":
            destination = "http://127.0.0.1:" + str(self.server.fleet.ports["proxyHTTP"]) + "/control"
            self._send(302, b"fixture", {"Location": destination})
        elif scenario.startswith("status-"):
            self._send(int(scenario.split("-", 1)[1]), b"fixture")
        elif scenario == "disconnect":
            self.close_connection = True
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.connection.close()
        elif scenario == "timeout":
            time.sleep(4)
            self._send(200, exact_response)
        else:
            self._send(500)

    def do_CONNECT(self):
        if not self._reserve():
            return
        self.server.fleet.proxy_connect_seen = True
        self._send(501)


class FixtureFleet:
    def __init__(self, output_directory, ledger):
        self.output = Path(output_directory)
        self.ledger = ledger
        self.listener_counts = {name: 0 for name in ("originTLS", "sinkTLS", "proxyHTTP")}
        self.native_request_counts = {name: 0 for name in ("originTLS", "sinkTLS", "proxyHTTP")}
        self.active_context = None
        self.servers = {}
        self.threads = {}
        self.ports = {}
        self.budget_failure = False
        self.unexpected_expect = False
        self.curlrc_canary_seen = False
        self.proxy_connect_seen = False
        self.sink_certificate, self.sink_key = create_tls_pair(self.output, "sink", 5401)
        self.wrong_certificate, self.wrong_key = create_tls_pair(self.output, "wrong-ca", 5402)
        self.sink_certificate_path = self.output / "sink.pem"
        self.wrong_certificate_path = self.output / "wrong-ca.pem"

    def start(self):
        self._start_listener("originTLS", tls=True, certificate=self.sink_certificate_path, key=self.sink_key)
        self._start_listener("sinkTLS", tls=True, certificate=self.sink_certificate_path, key=self.sink_key)
        self._start_listener("proxyHTTP", tls=False)

    def _start_listener(self, name, tls, certificate=None, key=None):
        self.ledger.reserve("listener", "listener:" + name)
        handler = type(name + "FixtureHandler", (FixtureHandler,), {})
        server = LoopbackServer(("127.0.0.1", 0), handler)
        server.fleet = self
        server.listener_name = name
        require(server.server_address[0] == "127.0.0.1", "listener escaped loopback")
        try:
            if tls:
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                context.minimum_version = ssl.TLSVersion.TLSv1_2
                context.load_cert_chain(str(certificate), str(key))
                server.socket = context.wrap_socket(server.socket, server_side=True)
        except Exception:
            server.server_close()
            raise
        self.servers[name] = server
        self.ports[name] = int(server.server_address[1])
        thread = threading.Thread(target=server.serve_forever, name="active054-" + name, daemon=True)
        self.threads[name] = thread
        thread.start()

    def stop(self):
        for name in ("proxyHTTP", "sinkTLS", "originTLS"):
            server = self.servers.get(name)
            if server is not None:
                server.shutdown()
                server.server_close()
        for thread in self.threads.values():
            thread.join(timeout=2)

    def register(self, context):
        self.active_context = context

    def clear_context(self):
        self.active_context = None

    def context_for_body(self, body):
        try:
            object_value = json.loads(body.decode("utf-8"), object_pairs_hook=self._unique_object)
            slot = object_value["variables"]["input"]["value"]
            if not isinstance(slot, str) or not slot.startswith(VALUE_PREFIX):
                return None
            if self.active_context is not None and slot[len(VALUE_PREFIX):] == self.active_context.slot_id:
                return self.active_context
            return None
        except (UnicodeDecodeError, ValueError, KeyError, TypeError, json.JSONDecodeError):
            return None

    @staticmethod
    def _unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate member")
            result[key] = value
        return result

    def valid_request_shape(self, handler, body, context):
        expected = {
            "operationName": "Active054VariableUpsert",
            "query": "mutation Active054VariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }",
            "variables": {"input": {
                "projectId": PROJECT_ID,
                "environmentId": ENVIRONMENT_ID,
                "serviceId": SERVICE_ID,
                "name": "OPENAI_API_KEY",
                "value": VALUE_PREFIX + context.slot_id,
                "skipDeploys": True
            }}
        }
        try:
            decoded = json.loads(body.decode("utf-8"), object_pairs_hook=self._unique_object)
        except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
            return False
        auth = self._header_values(handler.headers, "Authorization")
        content_type = self._header_values(handler.headers, "Content-Type")
        expects = self._header_values(handler.headers, "Expect")
        lengths = self._header_values(handler.headers, "Content-Length")
        hosts = self._header_values(handler.headers, "Host")
        canary = self._header_values(handler.headers, "X-ACTIVE054-CURLRC-CANARY")
        proxy_auth = self._header_values(handler.headers, "Proxy-Authorization")
        transfer_encoding = self._header_values(handler.headers, "Transfer-Encoding")
        return (
            handler.command == "POST" and handler.path == "/graphql/v2" and handler.request_version == "HTTP/1.1"
            and decoded == expected and body == json_bytes(expected) and auth == ["Bearer " + PUBLIC_AUTH]
            and content_type == ["application/json"] and expects in ([], [""])
            and len(lengths) == 1 and lengths[0].isdigit() and int(lengths[0]) == len(body)
            and hosts == ["127.0.0.1:" + str(handler.server.server_address[1])]
            and not canary and not proxy_auth and not transfer_encoding
        )

    @staticmethod
    def _header_values(headers, name):
        values = headers.get_all(name)
        return values if values is not None else []

    def operation_environment(self, curl_home):
        proxy = "http://127.0.0.1:" + str(self.ports["proxyHTTP"])
        return current_environment({
            "CURL_HOME": str(curl_home),
            "HTTPS_PROXY": proxy,
            "https_proxy": proxy,
            "ALL_PROXY": proxy,
            "all_proxy": proxy,
            "NO_PROXY": "",
            "no_proxy": ""
        })

    def sink_https_control(self):
        context = ssl.create_default_context(cafile=str(self.sink_certificate_path))
        connection = http.client.HTTPSConnection("127.0.0.1", self.ports["sinkTLS"], context=context, timeout=3)
        try:
            connection.request("GET", "/control")
            response = connection.getresponse()
            body = response.read(256)
            require(response.status == 200 and body == b'{"control":true}', "positive sink HTTPS control failed")
        finally:
            connection.close()

    def proxy_http_control(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.ports["proxyHTTP"], timeout=3)
        try:
            connection.request("GET", "/control")
            response = connection.getresponse()
            body = response.read(256)
            require(response.status == 200 and body == b'{"control":true}', "positive proxy HTTP control failed")
        finally:
            connection.close()

    def redirect_control(self):
        context = ssl.create_default_context(cafile=str(self.sink_certificate_path))
        first = http.client.HTTPSConnection("127.0.0.1", self.ports["originTLS"], context=context, timeout=3)
        try:
            first.request("GET", "/redirect-control")
            response = first.getresponse()
            location = response.getheader("Location")
            response.read(256)
            require(response.status == 302 and location == "https://127.0.0.1:" + str(self.ports["sinkTLS"]) + "/control", "positive redirect control did not reach redirect source")
        finally:
            first.close()
        second = http.client.HTTPSConnection("127.0.0.1", self.ports["sinkTLS"], context=context, timeout=3)
        try:
            second.request("GET", "/control")
            response = second.getresponse()
            body = response.read(256)
            require(response.status == 200 and body == b'{"control":true}', "positive redirect target control failed")
        finally:
            second.close()


def build_public_inputs(slot_id, capture_run_id, now, saved_at):
    auth = json_bytes({"user": {
        "accessToken": PUBLIC_AUTH,
        "tokenExpiresAt": now + 300,
        "token": PUBLIC_LEGACY,
        "refreshToken": PUBLIC_REFRESH
    }})
    receipt = json_bytes({
        "version": 1,
        "mode": "qualification",
        "captureRunID": capture_run_id,
        "slotID": slot_id,
        "codeHash": NATIVE_TEST_HASH,
        "savedAt": saved_at,
        "persistentReference": base64.b64encode(b"ACTIVE054_PUBLIC_REFERENCE").decode("ascii")
    })
    capture = json_bytes({
        "mode": "qualification",
        "outcome": "saved",
        "attempted": True,
        "secureInputObserved": True
    })
    return auth, receipt, capture


def build_capture_proof(capture_run_id, slot_id, now, receipt_data, capture_data,
                        saved_at, capture_issued_at, capture_expires_at):
    return json_bytes({
        "version": 1,
        "mode": "qualification",
        "operation": "http-capture-proof",
        "captureRunID": capture_run_id,
        "slotID": slot_id,
        "codeHash": NATIVE_TEST_HASH,
        "savedAt": saved_at,
        "captureIssuedAt": capture_issued_at,
        "captureExpiresAt": capture_expires_at,
        "receiptSHA256": digest(receipt_data),
        "captureResultSHA256": digest(capture_data)
    })


def write_http_operation(output, *, identity, endpoint, scenario, ca_data, scope, run_id_pool,
                         auth_data=None,
                         receipt_data=None, capture_data=None, authority_text=None,
                         proof_data=None, mutation=None, auth_mode=None, auth_symlink=False,
                         capture_mode="normal", name=None, capture_run_id=None,
                         slot_id=None, receipt_data_factory=None,
                         issued_at_offset=-1, receipt_saved_at_offset=-2,
                         capture_issued_at_offset=-5, capture_expires_at_offset=300,
                         prior_capture=False):
    now = int(time.time())
    run_id = run_id_pool.allocate()
    capture_run_id = capture_run_id or scope["captureRunID"]
    slot_id = slot_id or scope["slotID"]
    if prior_capture:
        require(capture_run_id != scope["captureRunID"] and slot_id != scope["slotID"],
                "prior capture fixture must differ from the active scope")
    else:
        require(capture_run_id == scope["captureRunID"] and slot_id == scope["slotID"],
                "fixture operation diverged from the active qualification scope")
    require(run_id not in (capture_run_id, slot_id), "preallocated run ID collides with a capture or slot ID")
    if prior_capture:
        issued_at = min(now - 20, scope["notBefore"] - 20)
        receipt_saved_at = issued_at - 1
        capture_issued_at = issued_at - 3
        capture_expires_at = min(now + 300, capture_issued_at + 599)
        expires_at = min(now + 120, issued_at + 599)
    else:
        issued_at = now + issued_at_offset
        receipt_saved_at = now + receipt_saved_at_offset
        capture_issued_at = now + capture_issued_at_offset
        capture_expires_at = now + capture_expires_at_offset
        expires_at = now + 120
    require(expires_at > now, "prior capture fixture fell outside the current envelope window")
    operation_directory = create_private_directory(Path(output) / ("http-op-" + run_id))
    default_auth, default_receipt, default_capture = build_public_inputs(slot_id, capture_run_id, now, receipt_saved_at)
    auth_data = default_auth if auth_data is None else auth_data
    receipt_data = default_receipt if receipt_data is None else receipt_data
    if receipt_data_factory is not None:
        receipt_data = receipt_data_factory(slot_id, capture_run_id, now, receipt_data)
    capture_data = default_capture if capture_data is None else capture_data
    if proof_data is None:
        proof_data = build_capture_proof(capture_run_id, slot_id, now, receipt_data, capture_data,
                                         receipt_saved_at, capture_issued_at, capture_expires_at)

    auth_hash = digest(auth_data)
    receipt_hash = digest(receipt_data)
    capture_hash = digest(capture_data)
    proof_hash = digest(proof_data)
    envelope = {
        "version": 1,
        "mode": "qualification",
        "operation": "loopback-http",
        "runID": run_id,
        "captureRunID": capture_run_id,
        "slotID": slot_id,
        "codeHash": NATIVE_TEST_HASH,
        "issuedAt": issued_at,
        "expiresAt": expires_at,
        "receiptSHA256": receipt_hash,
        "authSHA256": auth_hash,
        "caSHA256": digest(ca_data),
        "curlSHA256": identity["curlSHA256"],
        "curlCodeHash": identity["curlCodeHash"],
        "captureProofSHA256": proof_hash,
        "captureResultSHA256": capture_hash,
        "endpoint": endpoint,
        "consumer": "railway-production-openai-key",
        "projectID": PROJECT_ID,
        "environmentID": ENVIRONMENT_ID,
        "serviceID": SERVICE_ID,
        "variable": "OPENAI_API_KEY"
    }
    if mutation is not None:
        mutation(envelope)

    auth_path = operation_directory / "synthetic-auth.json"
    if auth_symlink:
        target = operation_directory / "synthetic-auth-public-target.json"
        write_exclusive(target, auth_data)
        os.symlink(str(target), str(auth_path))
    else:
        write_exclusive(auth_path, auth_data)
        if auth_mode is not None:
            os.chmod(str(auth_path), auth_mode)
    write_exclusive(operation_directory / ("custody-" + capture_run_id + ".json"), receipt_data)
    capture_path = operation_directory / ("capture-" + capture_run_id + ".result.json")
    if capture_mode == "duplicate" and b'"mode":"qualification"' in capture_data:
        capture_data = capture_data.replace(b'"mode":"qualification"', b'"mode":"qualification","mode":"qualification"', 1)
        capture_hash = digest(capture_data)
        envelope["captureResultSHA256"] = capture_hash
        proof_object = json.loads(proof_data.decode("utf-8"))
        proof_object["captureResultSHA256"] = capture_hash
        proof_data = json_bytes(proof_object)
        envelope["captureProofSHA256"] = digest(proof_data)
    write_exclusive(capture_path, capture_data)
    write_exclusive(operation_directory / ("capture-" + capture_run_id + ".http-proof.json"), proof_data)
    write_exclusive(operation_directory / "fixture-ca.pem", ca_data)

    serialized = json_bytes(envelope)
    if authority_text is not None:
        serialized = authority_text.encode("utf-8")
    write_exclusive(operation_directory / "operation.json", serialized)
    return {
        "directory": operation_directory,
        "path": operation_directory / "operation.json",
        "runID": run_id,
        "captureRunID": capture_run_id,
        "slotID": slot_id,
        "endpoint": endpoint,
        "scenario": scenario,
        "name": name or scenario,
        "envelope": envelope,
        "authPath": auth_path
    }


def parse_safe_request_result(data):
    require(len(data) <= 1024 and data.endswith(b"\n"), "native result was not bounded JSON")
    require(PUBLIC_AUTH.encode("ascii") not in data and VALUE_PREFIX.encode("ascii") not in data,
            "native result exposed a fixture value")
    try:
        value = json.loads(data.decode("utf-8"), object_pairs_hook=FixtureFleet._unique_object)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
        raise FixtureFailure("native result was not valid JSON")
    require(set(value) == {"outcome", "readerAttempted", "consumerAttempted", "childLaunched", "railwayRequest"},
            "native result had unexpected fields")
    require(isinstance(value["outcome"], str) and len(value["outcome"]) <= 64, "native outcome was invalid")
    for key in ("readerAttempted", "consumerAttempted", "childLaunched", "railwayRequest"):
        require(type(value[key]) is bool, "native result boolean was invalid")
    require(value["railwayRequest"] is False, "native result claimed a Railway request")
    return value


def invoke_request(binary, operation, ledger, environment, attempt):
    ledger.reserve("curl", "curl:request:" + operation["name"] + ":" + str(attempt))
    try:
        result = subprocess.run(
            [str(binary), "--request", str(operation["path"])],
            env=environment, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL, timeout=12, check=False
        )
    except subprocess.TimeoutExpired:
        raise FixtureFailure("native request fixture timed out")
    require(result.returncode == 0, "native request fixture exited unsuccessfully")
    safe = parse_safe_request_result(result.stdout)
    write_exclusive(operation["directory"] / ("attempt-" + str(attempt) + "-result.json"), json_bytes(safe))
    return safe


def invoke_curl_identity(binary):
    try:
        result = subprocess.run(
            [str(binary), "--identity"], env=current_environment(),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=12, check=False
        )
    except subprocess.TimeoutExpired:
        raise FixtureFailure("curl identity validation timed out")
    require(result.returncode == 0 and len(result.stdout) <= 512, "pinned curl identity validation failed")
    try:
        identity = json.loads(result.stdout.decode("utf-8"), object_pairs_hook=FixtureFleet._unique_object)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError):
        raise FixtureFailure("curl identity result was invalid")
    require(set(identity) == {"curlSHA256", "curlCodeHash"}, "curl identity result fields were invalid")
    require(len(identity["curlSHA256"]) == 64 and all(c in "0123456789abcdef" for c in identity["curlSHA256"]),
            "curl file hash was invalid")
    require(len(identity["curlCodeHash"]) == 40 and all(c in "0123456789abcdef" for c in identity["curlCodeHash"]),
            "curl code hash was invalid")
    return identity


def curlrc_reachability_control(fleet, ledger, curl_home):
    output = "/dev/null"
    ledger.reserve("curl", "curl:positive-curlrc-control")
    command = [
        "/usr/bin/curl", "--silent", "--show-error", "--http1.1", "--proto", "=https",
        "--max-time", "3", "--cacert", str(fleet.sink_certificate_path),
        "--noproxy", "*", "--output", output, "--write-out", "%{http_code}",
        "https://127.0.0.1:" + str(fleet.ports["sinkTLS"]) + "/control"
    ]
    try:
        result = subprocess.run(
            command, env=fleet.operation_environment(curl_home),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=6, check=False
        )
    except subprocess.TimeoutExpired:
        raise FixtureFailure("positive curlrc control timed out")
    require(result.returncode == 0 and result.stdout == b"200", "positive curlrc reachability control failed")
    require(fleet.curlrc_canary_seen, "positive curlrc canary was not observed")


def admission_case(fleet, output, identity, binary, scope, name, *, auth_data=None, receipt_data=None,
                   capture_data=None, ca_data=None, authority_text=None, mutation=None,
                   auth_mode=None, auth_symlink=False, capture_mode="normal", capture_run_id=None,
                   receipt_data_factory=None, slot_id=None, prior_capture=False, run_id_pool=None):
    operation = write_http_operation(
        output, identity=identity,
        endpoint="https://127.0.0.1:" + str(fleet.ports["sinkTLS"]) + "/graphql/v2",
        scenario="admission", ca_data=ca_data if ca_data is not None else fleet.sink_certificate,
        scope=scope, run_id_pool=run_id_pool,
        auth_data=auth_data, receipt_data=receipt_data, capture_data=capture_data,
        authority_text=authority_text, mutation=mutation, auth_mode=auth_mode,
        auth_symlink=auth_symlink, capture_mode=capture_mode, name=name,
        capture_run_id=capture_run_id, slot_id=slot_id,
        receipt_data_factory=receipt_data_factory, prior_capture=prior_capture
    )
    result = invoke_request(binary, operation, fleet.ledger, fleet.operation_environment(fleet.output / "curl-home"), 1)
    # A --request admission denial must be terminal before read, transport or any listener request.
    require(result["outcome"] in ("admissionRejected", "authRejected"), "invalid admission reached an unexpected state")
    require(not result["readerAttempted"] and not result["consumerAttempted"] and not result["childLaunched"],
            "invalid admission attempted a read or child")
    require(fleet.active_context is None, "invalid admission unexpectedly retained an active consumer case")
    return operation, result


def response_case(fleet, output, identity, binary, scope, run_id_pool, name, ca_data=None):
    operation = write_http_operation(
        output, identity=identity,
        endpoint="https://127.0.0.1:" + str(fleet.ports["sinkTLS"]) + "/graphql/v2",
        scenario=name, ca_data=ca_data if ca_data is not None else fleet.sink_certificate,
        scope=scope, run_id_pool=run_id_pool,
        name=name
    )
    context = CaseContext(name, operation["slotID"])
    fleet.register(context)
    before = dict(fleet.listener_counts)
    result = invoke_request(binary, operation, fleet.ledger, fleet.operation_environment(fleet.output / "curl-home"), 1)
    after = dict(fleet.listener_counts)
    expected_success = name == "success"
    require(result["outcome"] == ("fixtureAccepted" if expected_success else "deliveryUnknown"),
            "native HTTP scenario produced an unexpected terminal state: " + name)
    require(result["readerAttempted"] and result["consumerAttempted"] and result["childLaunched"],
            "native HTTP scenario did not launch exactly through the fixture path: " + name)
    require(context.body_shape_valid, "native request wire shape differed from the singleton fixture: " + name)
    if name == "untrustedTLS":
        require(context.requests == 0 and after == before, "untrusted TLS reached an HTTP handler")
    else:
        require(context.requests == 1 and after["sinkTLS"] - before["sinkTLS"] == 1,
                "native HTTP scenario did not make one sink request: " + name)
    if name.startswith("redirect-") or name == "downgrade":
        require(after["originTLS"] == before["originTLS"] and after["proxyHTTP"] == before["proxyHTTP"],
                "redirect was followed or proxy was used")
    report = {
        "name": name,
        "outcome": result["outcome"],
        "readerAttempted": result["readerAttempted"],
        "consumerAttempted": result["consumerAttempted"],
        "childLaunched": result["childLaunched"],
        "httpRequests": context.requests,
        "wireShapeValid": context.body_shape_valid
    }
    if name == "success":
        before_replay = dict(fleet.listener_counts)
        replay = invoke_request(binary, operation, fleet.ledger, fleet.operation_environment(fleet.output / "curl-home"), 2)
        require(replay["outcome"] == "admissionRejected", "successful operation replay was not refused")
        require(not replay["readerAttempted"] and not replay["consumerAttempted"] and not replay["childLaunched"],
                "successful operation replay attempted a read or child")
        require(context.requests == 1 and fleet.listener_counts == before_replay,
                "successful operation replay reached the HTTP listener")
        report["replayOutcome"] = replay["outcome"]
        report["replayHadNoReadChildOrRequest"] = True
    return report


def run_admission_cases(fleet, output, identity, binary, scope, run_id_pool):
    now = int(time.time())
    cases = []

    def record(name, **kwargs):
        operation, result = admission_case(fleet, output, identity, binary, scope, name,
                                           run_id_pool=run_id_pool, **kwargs)
        cases.append({"name": name, "outcome": result["outcome"], "readerAttempted": result["readerAttempted"],
                      "consumerAttempted": result["consumerAttempted"], "childLaunched": result["childLaunched"]})
        return operation, result

    record("auth-mismatch", auth_data=json_bytes({"user": {
        "accessToken": PUBLIC_LEGACY, "tokenExpiresAt": now + 300,
        "token": PUBLIC_LEGACY, "refreshToken": PUBLIC_REFRESH
    }}))
    record("auth-expired", auth_data=json_bytes({"user": {
        "accessToken": PUBLIC_AUTH, "tokenExpiresAt": now - 1,
        "token": PUBLIC_LEGACY, "refreshToken": PUBLIC_REFRESH
    }}))
    record("auth-expiry-margin", auth_data=json_bytes({"user": {
        "accessToken": PUBLIC_AUTH, "tokenExpiresAt": now + 60,
        "token": PUBLIC_LEGACY, "refreshToken": PUBLIC_REFRESH
    }}))
    record("auth-missing-expiry", auth_data=json_bytes({"user": {
        "accessToken": PUBLIC_AUTH, "token": PUBLIC_LEGACY, "refreshToken": PUBLIC_REFRESH
    }}))
    record("auth-duplicate", auth_data=(
        b'{"user":{"accessToken":"ACTIVE054_PUBLIC_AUTH","accessToken":"PUBLIC_LEGACY_UNUSED",'
        b'"tokenExpiresAt":' + str(now + 300).encode("ascii") + b'}}'
    ))
    record("auth-mode-644", auth_mode=0o644)
    record("auth-symlink", auth_symlink=True)
    record("duplicate-authority", authority_text='{"version":1,"version":1}')
    record("duplicate-capture", capture_mode="duplicate")

    def duplicate_saved_at(_slot_id, _capture_run_id, now_value, data):
        return data.replace(b'"savedAt":', b'"savedAt":' + str(now_value - 2).encode("ascii") + b',"savedAt":', 1)

    record("duplicate-receipt", receipt_data_factory=duplicate_saved_at)

    def wrong_capture_binding(_slot_id, _capture_run_id, _now, data):
        changed = json.loads(data.decode("utf-8"))
        changed["captureRunID"] = str(uuid.uuid4())
        return json_bytes(changed)

    record("wrong-receipt-binding", receipt_data_factory=wrong_capture_binding)

    def stale_receipt(_slot_id, _capture_run_id, now_value, data):
        changed = json.loads(data.decode("utf-8"))
        changed["savedAt"] = now_value - 4000
        return json_bytes(changed)

    record("stale-receipt", receipt_data_factory=stale_receipt)

    invalid_ca = b"-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n"
    record("bad-ca-der", ca_data=invalid_ca)
    wrong_digest = ("1" if identity["curlSHA256"][0] != "1" else "2") + identity["curlSHA256"][1:]
    wrong_code_hash = ("1" if identity["curlCodeHash"][0] != "1" else "2") + identity["curlCodeHash"][1:]
    record("wrong-curl-sha", mutation=lambda envelope: envelope.__setitem__("curlSHA256", wrong_digest))
    record("wrong-curl-code-hash", mutation=lambda envelope: envelope.__setitem__("curlCodeHash", wrong_code_hash))
    record("localhost-endpoint", mutation=lambda envelope: envelope.__setitem__(
        "endpoint", "https://localhost:" + str(fleet.ports["sinkTLS"]) + "/graphql/v2"))

    older_capture = str(uuid.uuid4())
    older_slot = str(uuid.uuid4())
    while older_capture == scope["captureRunID"]:
        older_capture = str(uuid.uuid4())
    while older_slot == scope["slotID"]:
        older_slot = str(uuid.uuid4())
    while older_slot == older_capture:
        older_slot = str(uuid.uuid4())
    record("prior-capture-within-hour", capture_run_id=older_capture, slot_id=older_slot, prior_capture=True)

    # The proof hash itself is a separate admission boundary and must remain bound.
    record("capture-proof-hash-mismatch", mutation=lambda envelope: envelope.__setitem__("captureProofSHA256", "0" * 64))

    # A rejected synthetic auth consumes its one-use claim. The same retained
    # operation is invoked again unchanged; the second attempt cannot read.
    replay_op = write_http_operation(
        output, identity=identity,
        endpoint="https://127.0.0.1:" + str(fleet.ports["sinkTLS"]) + "/graphql/v2",
        scenario="admission", ca_data=fleet.sink_certificate, scope=scope, run_id_pool=run_id_pool,
        auth_data=json_bytes({"user": {
            "accessToken": PUBLIC_LEGACY, "tokenExpiresAt": now + 300,
            "token": PUBLIC_LEGACY, "refreshToken": PUBLIC_REFRESH
        }}), name="invalid-auth-replay"
    )
    first = invoke_request(binary, replay_op, fleet.ledger, fleet.operation_environment(fleet.output / "curl-home"), 1)
    second = invoke_request(binary, replay_op, fleet.ledger, fleet.operation_environment(fleet.output / "curl-home"), 2)
    for result in (first, second):
        require(result["outcome"] in ("admissionRejected", "authRejected"), "invalid auth replay was not rejected")
        require(not result["readerAttempted"] and not result["consumerAttempted"] and not result["childLaunched"],
                "invalid auth replay attempted a read or child")
    cases.append({"name": "invalid-auth-replay", "firstOutcome": first["outcome"], "replayOutcome": second["outcome"],
                  "readerAttempted": False, "consumerAttempted": False, "childLaunched": False})
    return cases


def run_suite(binary, output):
    binary = Path(binary)
    require(binary.is_absolute() and binary.is_file() and binary == binary.resolve(strict=True), "native test binary must be a real absolute file")
    output = create_private_directory(Path(output))
    ledger = ReservationLedger(output)
    curl_home = create_private_directory(output / "curl-home")
    write_exclusive(curl_home / ".curlrc", b'header = "X-ACTIVE054-CURLRC-CANARY: loaded"\n')
    cases_directory = create_private_directory(output / "cases")
    scope_started_at = int(time.time())
    capture_run_id = str(uuid.uuid4())
    slot_id = str(uuid.uuid4())
    while slot_id == capture_run_id:
        slot_id = str(uuid.uuid4())
    excluded = {capture_run_id, slot_id}
    http_run_ids = []
    while len(http_run_ids) < 64:
        candidate = str(uuid.uuid4())
        if candidate not in excluded and candidate not in http_run_ids:
            http_run_ids.append(candidate)
    operation_root = cases_directory.resolve(strict=True).as_posix()
    scope = {
        "captureRunID": capture_run_id,
        "slotID": slot_id,
        "notBefore": scope_started_at - 10,
        "operationRoot": operation_root,
        "httpRunIDs": http_run_ids
    }
    write_exclusive(cases_directory / "qualification-scope.json", json_bytes(scope))
    capture_directory = create_private_directory(cases_directory / ("http-op-" + http_run_ids[0]))
    run_id_pool = RunIDPool(http_run_ids)
    fleet = FixtureFleet(output, ledger)
    summary = {"mode": "qualification", "railwayRequests": 0, "cases": [], "controls": {},
               "scopeNotBefore": scope["notBefore"], "scopeRunIDs": len(http_run_ids),
               "captureDirectory": capture_directory.name}
    try:
        identity = invoke_curl_identity(binary)
        fleet.start()
        fleet.sink_https_control()
        summary["controls"]["sinkHTTPS"] = "reachable"
        fleet.proxy_http_control()
        summary["controls"]["proxyHTTP"] = "reachable"
        fleet.redirect_control()
        summary["controls"]["redirectTarget"] = "reachable"
        curlrc_reachability_control(fleet, ledger, curl_home)
        summary["controls"]["curlrcCanary"] = "observed"

        for name in ("success", "false", "errors", "extra", "echo", "malformed", "duplicate", "flood",
                     "redirect-301", "redirect-302", "redirect-303", "redirect-307", "redirect-308", "downgrade",
                     "status-401", "status-408", "status-417", "status-421", "status-429", "status-503",
                     "disconnect", "timeout"):
            summary["cases"].append(response_case(fleet, cases_directory, identity, binary, scope, run_id_pool, name))
            fleet.clear_context()
        summary["cases"].append(response_case(fleet, cases_directory, identity, binary, scope, run_id_pool,
                                               "untrustedTLS", fleet.wrong_certificate))
        fleet.clear_context()
        summary["admissionCases"] = run_admission_cases(fleet, cases_directory, identity, binary, scope, run_id_pool)
        require(not fleet.budget_failure, "a handler could not reserve its HTTP request budget")
        require(not fleet.unexpected_expect, "curl sent a nonempty Expect header")
        require(not fleet.proxy_connect_seen, "native transport attempted proxy CONNECT")
        require(fleet.listener_counts["proxyHTTP"] == 1, "unexpected proxy HTTP traffic reached the test listener")
        summary["counts"] = ledger.counts()
        summary["suiteReservations"] = dict(ledger.local_counts)
        summary["httpRunIDsAllocated"] = run_id_pool.allocated_count
        summary["nativeListenerRequests"] = fleet.native_request_counts
        summary["httpListenerRequests"] = fleet.listener_counts
        summary["nativeCurlChildren"] = sum(1 for case in summary["cases"] if case["childLaunched"])
        summary["curlHomeCanary"] = fleet.curlrc_canary_seen
        summary["allRequestShapesValid"] = all(case.get("wireShapeValid", True) for case in summary["cases"])
        require(summary["suiteReservations"] == {"curl": 45, "http": 27, "listener": 3},
                "suite reservation totals differed from the bounded plan")
        require(summary["httpRunIDsAllocated"] == 42, "operation directory count differed from the preallocated run ID plan")
        require(summary["httpListenerRequests"] == {"originTLS": 1, "sinkTLS": 25, "proxyHTTP": 1},
                "local HTTP request totals differed from the fixture plan")
        require(summary["nativeCurlChildren"] == 23, "native curl child count differed from the fixture plan")
        require(summary["counts"]["curl"] <= MAXIMUMS["curl"], "curl budget exceeded")
        require(summary["counts"]["http"] <= MAXIMUMS["http"], "HTTP budget exceeded")
        require(summary["counts"]["listener"] <= MAXIMUMS["listener"], "listener budget exceeded")
        require(summary["curlHomeCanary"] and summary["allRequestShapesValid"], "wire controls did not pass")
        write_exclusive(output / "http-suite-result.json", json_bytes(summary))
        print("PASS: bounded ACTIVE-054 synthetic HTTP fixture suite; 0 Railway requests; artifacts retained")
    finally:
        fleet.stop()


def main():
    if len(sys.argv) != 3:
        raise FixtureFailure("usage: http_test.py /absolute/HttpTests /absolute/new-output-directory")
    run_suite(sys.argv[1], sys.argv[2])


if __name__ == "__main__":
    try:
        main()
    except FixtureFailure as error:
        print("FAIL: " + str(error), file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        print("FAIL: bounded HTTP fixture harness raised an internal error", file=sys.stderr)
        raise SystemExit(1)
