#!/usr/bin/env python3
"""Build and run the bounded ACTIVE-054 native-consumer adoption fixture.

This runner creates a new private, signed, headless app and uses only public
synthetic fixtures against loopback HTTPS. It never discovers user auth files,
reads Keychain, sends a request outside loopback, or changes system trust.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import http.server
import json
import os
from pathlib import Path
import plistlib
import re
import selectors
import signal
import socket
import ssl
import stat
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any


REPO_ROOT = Path(__file__).resolve().parents[2]
NATIVE_SOURCE = REPO_ROOT / "scripts" / "native-secure-input"
QUALIFICATION_SOURCE = REPO_ROOT / "scripts" / "native-adoption-qualification"
SOURCE_FILES = (
    NATIVE_SOURCE / "CaptureModel.swift",
    NATIVE_SOURCE / "BridgeModel.swift",
    NATIVE_SOURCE / "ConsumerBridge.swift",
    NATIVE_SOURCE / "StrictJSON.swift",
    NATIVE_SOURCE / "HttpModel.swift",
    QUALIFICATION_SOURCE / "AdoptionModel.swift",
    QUALIFICATION_SOURCE / "AdoptionTransport.swift",
    QUALIFICATION_SOURCE / "AdoptionApp.swift",
)

PUBLIC_AUTH = "ACTIVE054_PUBLIC_AUTH"
PUBLIC_VALUE_PREFIX = "ACTIVE054_NON_SECRET_INPUT_"
ACTOR_ID = "3d2dd121-1e81-4525-9532-a6b46bf06226"
PROJECT_ID = "c16febcf-8284-4d25-9dbb-db62cdd1fe37"
ENVIRONMENT_ID = "31279dae-117a-4875-ac3a-579a5dfc65d6"
SERVICE_ID = "9a320755-a799-4ca4-b543-6d411fec75b8"
INSTANCE_ID = "11111111-1111-4111-8111-111111111111"
CONSUMER = "railway-production-openai-key"
VARIABLE = "OPENAI_API_KEY"
APP_IDENTIFIER = "com.emorapy.active054.adoption-qualification"
APP_EXECUTABLE = "AdoptionFixture"
MAXIMUMS = {"helper": 64, "curl": 96, "origin": 128, "listener": 2}
MAX_OPERATION_BYTES = 16384
MAX_NATIVE_STDOUT = 4096
MAX_NATIVE_STDERR = 4096
MAX_CASES = 32

ACTOR_QUERY = "query Active054Actor { me { id } }"
TARGET_QUERY = (
    "query Active054Target($projectID: String!, $environmentID: String!, $serviceID: String!) "
    "{ project(id: $projectID) { id } environment(id: $environmentID, projectId: $projectID) "
    "{ id canAccess } serviceInstance(environmentId: $environmentID, serviceId: $serviceID) "
    "{ id serviceId environmentId } }"
)
UPSERT_QUERY = (
    "mutation Active054VariableUpsert($input: VariableUpsertInput!) "
    "{ variableUpsert(input: $input) }"
)
ALLOWED_OUTCOMES = {
    "ready",
    "processing",
    "fixtureAccepted",
    "expired",
    "authRejected",
    "preflightDenied",
    "deliveryUnknown",
    "valueRejected",
    "blocked",
    "cancelled",
}


class HarnessFailure(Exception):
    """A safe internal failure label; never carries captured process output."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def require(condition: bool, code: str) -> None:
    if not condition:
        raise HarnessFailure(code)


def canonical_json(value: Any) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def valid_uuid(value: Any) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", value):
        return False
    try:
        return str(uuid.UUID(value)) == value
    except ValueError:
        return False


def strict_object(data: bytes, maximum: int) -> dict[str, Any]:
    require(isinstance(data, bytes) and 0 < len(data) <= maximum, "invalid_json_size")

    def unique_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate")
            result[key] = value
        return result

    def reject_number(_text: str) -> Any:
        raise ValueError("non_integer_number")

    try:
        value = json.loads(
            data.decode("utf-8", "strict"),
            object_pairs_hook=unique_pairs,
            parse_float=reject_number,
            parse_constant=reject_number,
        )
    except (UnicodeError, ValueError, RecursionError, json.JSONDecodeError):
        raise HarnessFailure("invalid_json") from None
    require(type(value) is dict, "json_root_not_object")
    pending = [(value, 0)]
    while pending:
        current, depth = pending.pop()
        require(depth <= 16, "json_depth_exceeded")
        if type(current) is dict:
            pending.extend((item, depth + 1) for item in current.values())
        elif type(current) is list:
            pending.extend((item, depth + 1) for item in current)
    return value


def validate_parent_directory(path: Path) -> Path:
    require(path.is_absolute() and path == Path(os.path.normpath(str(path))), "path_not_canonical")
    try:
        resolved = path.resolve(strict=True)
        metadata = os.lstat(path)
    except OSError:
        raise HarnessFailure("parent_unavailable") from None
    require(resolved == path, "parent_symlink")
    require(stat.S_ISDIR(metadata.st_mode), "parent_not_directory")
    require(metadata.st_uid in (0, os.getuid()), "parent_owner_mismatch")
    mode = stat.S_IMODE(metadata.st_mode)
    require(not mode & 0o022 or metadata.st_uid == 0 and bool(metadata.st_mode & stat.S_ISVTX), "parent_permissions_unsafe")
    return path


def validate_private_directory(path: Path) -> Path:
    require(path.is_absolute() and path == Path(os.path.normpath(str(path))), "directory_not_canonical")
    try:
        require(path.resolve(strict=True) == path, "directory_symlink")
        metadata = os.lstat(path)
    except OSError:
        raise HarnessFailure("directory_unavailable") from None
    require(stat.S_ISDIR(metadata.st_mode), "expected_directory")
    require(metadata.st_uid == os.getuid(), "directory_owner_mismatch")
    require(stat.S_IMODE(metadata.st_mode) == 0o700, "directory_mode_mismatch")
    return path


def make_private_directory(path: Path) -> Path:
    require(path.is_absolute() and path == Path(os.path.normpath(str(path))), "new_directory_not_canonical")
    validate_parent_directory(path.parent)
    require(not os.path.lexists(path), "new_directory_already_exists")
    old_umask = os.umask(0o077)
    try:
        os.mkdir(path, 0o700)
    except OSError:
        raise HarnessFailure("directory_create_failed") from None
    finally:
        os.umask(old_umask)
    try:
        parent_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0))
        try:
            os.fsync(parent_fd)
        finally:
            os.close(parent_fd)
    except OSError:
        raise HarnessFailure("directory_sync_failed") from None
    return validate_private_directory(path)


def make_child_directory(parent: Path, name: str) -> Path:
    parent = validate_private_directory(parent)
    require("/" not in name and name not in ("", ".", ".."), "invalid_child_directory_name")
    return make_private_directory(parent / name)


def write_exclusive(path: Path, data: bytes, mode: int = 0o600) -> Path:
    require(path.parent == path.parent.resolve(strict=True), "file_parent_symlink")
    parent_stat = os.lstat(path.parent)
    require(stat.S_ISDIR(parent_stat.st_mode), "file_parent_not_directory")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    try:
        descriptor = os.open(path, flags, mode)
    except OSError:
        raise HarnessFailure("exclusive_file_create_failed") from None
    try:
        view = memoryview(data)
        offset = 0
        while offset < len(view):
            written = os.write(descriptor, view[offset:])
            require(written > 0, "short_file_write")
            offset += written
        os.fsync(descriptor)
        metadata = os.fstat(descriptor)
        require(stat.S_ISREG(metadata.st_mode), "written_file_not_regular")
        require(metadata.st_uid == os.getuid(), "written_file_owner_mismatch")
        require(stat.S_IMODE(metadata.st_mode) == mode, "written_file_mode_mismatch")
        require(metadata.st_nlink == 1, "written_file_link_count_mismatch")
    finally:
        os.close(descriptor)
    try:
        parent_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0))
        try:
            os.fsync(parent_fd)
        finally:
            os.close(parent_fd)
    except OSError:
        raise HarnessFailure("file_parent_sync_failed") from None
    return path


def file_fingerprint(path: Path) -> tuple[int, ...]:
    try:
        metadata = os.lstat(path)
    except OSError:
        raise HarnessFailure("claim_missing") from None
    require(stat.S_ISREG(metadata.st_mode), "claim_not_regular")
    require(metadata.st_uid == os.getuid(), "claim_owner_mismatch")
    require(stat.S_IMODE(metadata.st_mode) == 0o600, "claim_mode_mismatch")
    require(metadata.st_nlink == 1, "claim_link_count_mismatch")
    return (
        metadata.st_dev,
        metadata.st_ino,
        metadata.st_uid,
        metadata.st_mode,
        metadata.st_nlink,
        metadata.st_size,
        metadata.st_mtime_ns,
        metadata.st_ctime_ns,
    )


def ensure_claim(path: Path) -> tuple[int, ...]:
    return file_fingerprint(path)


@dataclass
class ProcessCapture:
    returncode: int | None
    stdout: bytearray
    stderr: bytearray
    timed_out: bool
    overflow: bool

    def wipe(self) -> None:
        self.stdout[:] = b"\x00" * len(self.stdout)
        self.stderr[:] = b"\x00" * len(self.stderr)
        self.stdout.clear()
        self.stderr.clear()


def terminate_process_group(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except OSError:
        pass
    try:
        process.wait(timeout=0.25)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            process.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            pass


def run_bounded(
    command: list[str],
    *,
    environment: dict[str, str],
    cwd: Path,
    timeout_seconds: float,
    stdout_limit: int = 8192,
    stderr_limit: int = 8192,
) -> ProcessCapture:
    try:
        process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=str(cwd),
            env=environment,
            close_fds=True,
            start_new_session=True,
        )
    except OSError:
        raise HarnessFailure("command_start_failed") from None

    assert process.stdout is not None and process.stderr is not None
    selector = selectors.DefaultSelector()
    channels: dict[int, tuple[bytearray, int]] = {}
    stdout_descriptor = process.stdout.fileno()
    stderr_descriptor = process.stderr.fileno()
    for stream, limit in ((process.stdout, stdout_limit), (process.stderr, stderr_limit)):
        descriptor = stream.fileno()
        os.set_blocking(descriptor, False)
        channels[descriptor] = (bytearray(), limit)
        selector.register(descriptor, selectors.EVENT_READ)

    deadline = time.monotonic() + timeout_seconds
    timed_out = False
    overflow = False
    try:
        while selector.get_map():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                break
            events = selector.select(min(0.1, remaining))
            if not events and process.poll() is not None:
                continue
            for key, _mask in events:
                descriptor = int(key.fd)
                buffer, limit = channels[descriptor]
                try:
                    chunk = os.read(descriptor, min(8192, limit - len(buffer) + 1))
                except BlockingIOError:
                    continue
                except OSError:
                    chunk = b""
                if not chunk:
                    selector.unregister(descriptor)
                    continue
                buffer.extend(chunk)
                if len(buffer) > limit:
                    overflow = True
                    break
            if overflow:
                break
        if timed_out or overflow:
            terminate_process_group(process)
        try:
            process.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            terminate_process_group(process)
    finally:
        selector.close()
        for stream in (process.stdout, process.stderr):
            try:
                stream.close()
            except OSError:
                pass
    return ProcessCapture(
        process.poll(),
        channels.get(stdout_descriptor, (bytearray(), 0))[0],
        channels.get(stderr_descriptor, (bytearray(), 0))[0],
        timed_out,
        overflow,
    )


def safe_environment(extra: dict[str, str] | None = None) -> dict[str, str]:
    result = {"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"}
    if extra:
        result.update(extra)
    return result


class ReservationLedger:
    """Cross-process append-only budget reservations in the supplied private root."""

    def __init__(self, directory: Path):
        if os.path.lexists(directory):
            self.directory = validate_private_directory(directory)
        else:
            self.directory = make_private_directory(directory)
        self.lock_path = self.directory / ".reservation.lock"
        self.local_counts = {kind: 0 for kind in MAXIMUMS}
        self.local_files: list[str] = []

    def _lock(self) -> int:
        flags = os.O_RDWR | os.O_CREAT
        flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
        try:
            descriptor = os.open(self.lock_path, flags, 0o600)
        except OSError:
            raise HarnessFailure("budget_lock_unavailable") from None
        metadata = os.fstat(descriptor)
        require(stat.S_ISREG(metadata.st_mode), "budget_lock_not_regular")
        require(metadata.st_uid == os.getuid(), "budget_lock_owner_mismatch")
        require(stat.S_IMODE(metadata.st_mode) == 0o600 and metadata.st_nlink == 1, "budget_lock_mode_mismatch")
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        return descriptor

    def _count_locked(self, kind: str) -> int:
        prefix = kind + "-"
        count = 0
        try:
            with os.scandir(self.directory) as entries:
                for entry in entries:
                    if not entry.name.startswith(prefix):
                        continue
                    require(re.fullmatch(re.escape(kind) + r"-[0-9a-f]{32}\.reserve", entry.name) is not None,
                            "budget_entry_name_invalid")
                    metadata = entry.stat(follow_symlinks=False)
                    require(stat.S_ISREG(metadata.st_mode), "budget_entry_not_regular")
                    require(metadata.st_uid == os.getuid(), "budget_entry_owner_mismatch")
                    require(stat.S_IMODE(metadata.st_mode) == 0o600 and metadata.st_nlink == 1,
                            "budget_entry_mode_mismatch")
                    count += 1
        except OSError:
            raise HarnessFailure("budget_ledger_unreadable") from None
        return count

    def reserve(self, kind: str, tag: str) -> str:
        require(kind in MAXIMUMS, "unknown_budget_category")
        require(re.fullmatch(r"[A-Za-z0-9:_-]{1,96}", tag) is not None, "invalid_reservation_tag")
        descriptor = self._lock()
        try:
            count = self._count_locked(kind)
            require(count < MAXIMUMS[kind], "cumulative_budget_exhausted")
            reservation_id = uuid.uuid4().hex
            name = kind + "-" + reservation_id + ".reserve"
            record = canonical_json(
                {
                    "kind": kind,
                    "reservationID": reservation_id,
                    "tag": tag,
                    "time": int(time.time()),
                }
            )
            write_exclusive(self.directory / name, record)
            self.local_counts[kind] += 1
            self.local_files.append(name)
            return name
        finally:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
            os.close(descriptor)

    def counts(self) -> dict[str, int]:
        descriptor = self._lock()
        try:
            return {kind: self._count_locked(kind) for kind in MAXIMUMS}
        finally:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
            os.close(descriptor)


def target_response(
    *,
    project_id: str = PROJECT_ID,
    environment_id: str = ENVIRONMENT_ID,
    can_access: bool = True,
    service_id: str = SERVICE_ID,
    instance_environment_id: str = ENVIRONMENT_ID,
) -> bytes:
    return canonical_json(
        {
            "data": {
                "project": {"id": project_id},
                "environment": {"id": environment_id, "canAccess": can_access},
                "serviceInstance": {
                    "id": INSTANCE_ID,
                    "serviceId": service_id,
                    "environmentId": instance_environment_id,
                },
            }
        }
    )


@dataclass(frozen=True)
class CaseSpec:
    name: str
    stages: tuple[str, ...]
    outcome: str
    auth_mode: str = "valid"
    value_mode: str = "valid"
    launches: tuple[str, ...] | None = None
    admission_rejected: bool = False
    endpoint_override: str | None = None
    bad_tls: bool = False

    @property
    def native_launches(self) -> tuple[str, ...]:
        return self.stages if self.launches is None else self.launches


CASES = (
    CaseSpec("happy", ("actor", "target", "upsert"), "fixtureAccepted"),
    CaseSpec("wrong_actor", ("actor",), "preflightDenied"),
    CaseSpec("wrong_project", ("actor", "target"), "preflightDenied"),
    CaseSpec("bad_tls", (), "deliveryUnknown", launches=("actor",), bad_tls=True),
    CaseSpec("wrong_service", ("actor", "target"), "preflightDenied"),
    CaseSpec("wrong_instance_environment", ("actor", "target"), "preflightDenied"),
    CaseSpec("can_access_false", ("actor", "target"), "preflightDenied"),
    CaseSpec("actor_graphql_error", ("actor",), "preflightDenied"),
    CaseSpec("target_graphql_error", ("actor", "target"), "preflightDenied"),
    CaseSpec("partial_response", ("actor",), "preflightDenied"),
    CaseSpec("extra_response", ("actor", "target"), "preflightDenied"),
    CaseSpec("duplicate_response", ("actor", "target"), "preflightDenied"),
    CaseSpec("mutation_false", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("mutation_error", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("mutation_extra", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("mutation_invalid_json", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("mutation_echo", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("mutation_flood", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("actor_307", ("actor",), "deliveryUnknown"),
    CaseSpec("upsert_307", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("actor_401", ("actor",), "preflightDenied"),
    CaseSpec("target_403", ("actor", "target"), "preflightDenied"),
    CaseSpec("upsert_429", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("upsert_disconnect", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("upsert_hang", ("actor", "target", "upsert"), "deliveryUnknown"),
    CaseSpec("invalid_auth", (), "authRejected", auth_mode="invalid"),
    CaseSpec("missing_auth", (), "blocked", auth_mode="missing"),
    CaseSpec("expired_auth", (), "authRejected", auth_mode="expired"),
    CaseSpec("duplicate_auth", (), "authRejected", auth_mode="duplicate"),
    CaseSpec("auth_symlink", (), "blocked", auth_mode="symlink"),
    CaseSpec("value_mismatch", ("actor", "target"), "valueRejected", value_mode="mismatch"),
    CaseSpec(
        "live_endpoint",
        (),
        "blocked",
        admission_rejected=True,
        endpoint_override="https://backboard.railway.com/graphql/v2",
    ),
)


def actor_request() -> dict[str, Any]:
    return {"query": ACTOR_QUERY, "variables": {}}


def target_request() -> dict[str, Any]:
    return {
        "query": TARGET_QUERY,
        "variables": {
            "projectID": PROJECT_ID,
            "environmentID": ENVIRONMENT_ID,
            "serviceID": SERVICE_ID,
        },
    }


def upsert_request(slot_id: str) -> dict[str, Any]:
    return {
        "operationName": "Active054VariableUpsert",
        "query": UPSERT_QUERY,
        "variables": {
            "input": {
                "projectId": PROJECT_ID,
                "environmentId": ENVIRONMENT_ID,
                "serviceId": SERVICE_ID,
                "name": VARIABLE,
                "value": PUBLIC_VALUE_PREFIX + slot_id,
                "skipDeploys": True,
            }
        },
    }


def classify_body(body: bytes, slot_id: str) -> tuple[str | None, bool]:
    try:
        value = strict_object(body, MAX_OPERATION_BYTES)
    except HarnessFailure:
        return None, False
    candidates = (
        ("actor", actor_request()),
        ("target", target_request()),
        ("upsert", upsert_request(slot_id)),
    )
    stage = next((name for name, expected in candidates if value == expected), None)
    if stage is None:
        return None, False
    if stage == "upsert":
        input_value = value.get("variables", {}).get("input", {})
        if type(input_value.get("skipDeploys")) is not bool or input_value.get("skipDeploys") is not True:
            return stage, False
    return stage, body == canonical_json(value)


@dataclass
class CaseObservation:
    case: CaseSpec
    slot_id: str
    events: list[dict[str, Any]] = field(default_factory=list)
    wire_shape_valid: bool = True
    unexpected: bool = False


class AdoptionHTTPServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    allow_reuse_address = False

    def __init__(self, address: tuple[str, int], handler: type[http.server.BaseHTTPRequestHandler],
                 *, fleet: "FixtureFleet", listener_name: str):
        self.fleet = fleet
        self.listener_name = listener_name
        super().__init__(address, handler, bind_and_activate=False)

    def process_request_thread(self, request: socket.socket, client_address: tuple[str, int]) -> None:
        self.fleet.request_started()
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.fleet.request_finished()

    def handle_error(self, _request: socket.socket, _client_address: tuple[str, int]) -> None:
        return


class FixtureHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ACTIVE054AdoptionFixture/1"
    sys_version = ""

    def log_message(self, _format: str, *_args: Any) -> None:
        return

    def parse_request(self) -> bool:
        if not super().parse_request():
            return False
        self._fixture_event = self.server.fleet.begin_request(self)
        return self._fixture_event is not None

    def _send(self, status: int, body: bytes = b'{"fixture":true}', headers: dict[str, str] | None = None) -> None:
        try:
            self.server.fleet.finish_request(self._fixture_event, status)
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

    def _no_response(self) -> None:
        self.server.fleet.finish_request(self._fixture_event, None)
        self.close_connection = True
        try:
            self.connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.connection.close()
        except OSError:
            pass

    def _read_post_body(self) -> bytes | None:
        values = self.headers.get_all("Content-Length") or []
        if len(values) != 1 or not values[0].isdigit():
            self.server.fleet.mark_invalid(self._fixture_event)
            self._send(400)
            return None
        size = int(values[0])
        if size < 1 or size > MAX_OPERATION_BYTES:
            self.server.fleet.mark_invalid(self._fixture_event)
            self._send(413)
            return None
        body = self.rfile.read(size)
        if len(body) != size:
            self.server.fleet.mark_invalid(self._fixture_event)
            self._send(400)
            return None
        return body

    def do_POST(self) -> None:
        body = self._read_post_body()
        if body is None:
            return
        context = self.server.fleet.observe_post(self, body)
        if context is None:
            self._send(400)
            return
        status, response_body, response_headers, behavior = self.server.fleet.response_for(
            context, self._fixture_event, body
        )
        if behavior == "disconnect":
            self._no_response()
            return
        if behavior == "hang":
            time.sleep(4.0)
        self._send(status, response_body, response_headers)

    def do_GET(self) -> None:
        self.server.fleet.mark_unexpected(self._fixture_event)
        self._send(404)

    def do_CONNECT(self) -> None:
        self.server.fleet.mark_unexpected(self._fixture_event)
        self._send(502)

    def do_PUT(self) -> None:
        self.server.fleet.mark_unexpected(self._fixture_event)
        self._send(405)

    def do_DELETE(self) -> None:
        self.server.fleet.mark_unexpected(self._fixture_event)
        self._send(405)

    def do_PATCH(self) -> None:
        self.server.fleet.mark_unexpected(self._fixture_event)
        self._send(405)


class FixtureFleet:
    def __init__(self, output: Path, ledger: ReservationLedger, certificate: Path, private_key: Path):
        self.output = output
        self.ledger = ledger
        self.certificate = certificate
        self.private_key = private_key
        self.servers: dict[str, AdoptionHTTPServer] = {}
        self.threads: dict[str, threading.Thread] = {}
        self.ports: dict[str, int] = {}
        self.lock = threading.RLock()
        self.quiet = threading.Condition(self.lock)
        self.inflight = 0
        self.active: CaseObservation | None = None
        self.events: list[dict[str, Any]] = []
        self.proxy_requests = 0
        self.unexpected = False
        self.budget_failure = False
        self.closed = False
        self.close_errors: list[str] = []

    def start(self) -> None:
        self._start_listener("originTLS", tls=True)
        self._start_listener("proxyHTTP", tls=False)

    def _start_listener(self, name: str, *, tls: bool) -> None:
        self.ledger.reserve("listener", "listener:" + name)
        server = AdoptionHTTPServer(("127.0.0.1", 0), FixtureHandler, fleet=self, listener_name=name)
        try:
            server.server_bind()
            server.server_activate()
            address = server.server_address
            require(address[0] == "127.0.0.1", "listener_not_loopback")
            require(1024 <= int(address[1]) <= 65535, "listener_port_out_of_range")
            if tls:
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                context.minimum_version = ssl.TLSVersion.TLSv1_2
                context.load_cert_chain(str(self.certificate), str(self.private_key))
                server.socket = context.wrap_socket(server.socket, server_side=True)
        except Exception:
            try:
                server.server_close()
            except OSError:
                pass
            raise HarnessFailure("listener_bind_failed") from None
        self.servers[name] = server
        self.ports[name] = int(server.server_address[1])
        thread = threading.Thread(target=server.serve_forever, name="active054-" + name, daemon=True)
        self.threads[name] = thread
        thread.start()

    def begin_case(self, context: CaseObservation) -> None:
        with self.lock:
            require(self.active is None, "fixture_case_overlap")
            self.active = context

    def end_case(self) -> None:
        with self.lock:
            self.active = None

    def request_started(self) -> None:
        with self.quiet:
            self.inflight += 1

    def request_finished(self) -> None:
        with self.quiet:
            self.inflight = max(0, self.inflight - 1)
            self.quiet.notify_all()

    def wait_quiet(self, timeout: float) -> bool:
        deadline = time.monotonic() + timeout
        with self.quiet:
            while self.inflight:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self.quiet.wait(min(0.1, remaining))
            return True

    def begin_request(self, handler: FixtureHandler) -> dict[str, Any] | None:
        listener = handler.server.listener_name
        with self.lock:
            event = {
                "listener": listener,
                "method": handler.command or "",
                "pathClass": "graphql" if handler.path == "/graphql/v2" else "other",
                "stage": None,
                "wireShapeValid": False,
                "status": None,
                "budgetReserved": None,
            }
            self.events.append(event)
            context = self.active
            if listener == "proxyHTTP":
                self.proxy_requests += 1
            if context is None or listener != "originTLS" or handler.command != "POST":
                self.unexpected = True
                if context is not None:
                    context.unexpected = True
        try:
            self.ledger.reserve("origin", "origin:" + listener + ":" + str(handler.command or "unknown"))
        except Exception:
            with self.lock:
                event["budgetReserved"] = False
                self.budget_failure = True
                self.unexpected = True
                if context is not None:
                    context.unexpected = True
            handler.close_connection = True
            return None
        with self.lock:
            event["budgetReserved"] = True
        return event

    @staticmethod
    def _header_values(headers: Any, name: str) -> list[str]:
        result = headers.get_all(name)
        return result if result is not None else []

    def observe_post(self, handler: FixtureHandler, body: bytes) -> CaseObservation | None:
        stage, body_valid = classify_body(body, self.active.slot_id if self.active is not None else "")
        headers = handler.headers
        auth = self._header_values(headers, "Authorization")
        content_type = self._header_values(headers, "Content-Type")
        lengths = self._header_values(headers, "Content-Length")
        hosts = self._header_values(headers, "Host")
        expects = self._header_values(headers, "Expect")
        proxy_auth = self._header_values(headers, "Proxy-Authorization")
        transfer_encoding = self._header_values(headers, "Transfer-Encoding")
        canary = self._header_values(headers, "X-ACTIVE054-CURLRC-CANARY")
        header_valid = (
            handler.command == "POST"
            and handler.request_version == "HTTP/1.1"
            and auth == ["Bearer " + PUBLIC_AUTH]
            and content_type == ["application/json"]
            and len(lengths) == 1
            and lengths[0].isdigit()
            and int(lengths[0]) == len(body)
            and hosts == ["127.0.0.1:" + str(handler.server.server_address[1])]
            and expects in ([], [""])
            and not proxy_auth
            and not transfer_encoding
            and not canary
        )
        with self.lock:
            event = getattr(handler, "_fixture_event", None)
            context = self.active
            if event is None:
                self.unexpected = True
                return context
            event["stage"] = stage or "unknown"
            event["wireShapeValid"] = bool(body_valid and header_valid and event["pathClass"] == "graphql")
            if context is None:
                self.unexpected = True
                return None
            index = len(context.events)
            expected = context.case.stages[index] if index < len(context.case.stages) else None
            context.events.append(event)
            context.wire_shape_valid = context.wire_shape_valid and event["wireShapeValid"] and stage == expected
            if not event["wireShapeValid"] or stage != expected:
                context.unexpected = True
                self.unexpected = True
            return context

    def finish_request(self, event: dict[str, Any] | None, status: int | None) -> None:
        if event is None:
            with self.lock:
                self.unexpected = True
            return
        with self.lock:
            event["status"] = status

    def mark_invalid(self, event: dict[str, Any] | None) -> None:
        with self.lock:
            self.unexpected = True
            if event is not None:
                event["wireShapeValid"] = False
            if self.active is not None:
                self.active.unexpected = True
                self.active.wire_shape_valid = False

    def mark_unexpected(self, event: dict[str, Any] | None) -> None:
        with self.lock:
            self.unexpected = True
            if event is not None:
                event["wireShapeValid"] = False
            if self.active is not None:
                self.active.unexpected = True
                self.active.wire_shape_valid = False

    def response_for(
        self, context: CaseObservation, event: dict[str, Any] | None, request_body: bytes
    ) -> tuple[int, bytes, dict[str, str], str]:
        case = context.case
        stage = event.get("stage") if event is not None else None
        if event is None or event["listener"] != "originTLS" or event["pathClass"] != "graphql":
            return 404, b'{"fixture":"unmatched"}', {}, "normal"
        if stage not in case.stages:
            return 400, b'{"fixture":"unmatched"}', {}, "normal"
        if stage == "actor":
            if case.name == "actor_307":
                return 307, b'{"fixture":"redirect"}', {"Location": self._followed_url()}, "normal"
            if case.name == "actor_401":
                return 401, b'{"fixture":"unauthorized"}', {}, "normal"
            if case.name == "wrong_actor":
                return 200, canonical_json({"data": {"me": {"id": "00000000-0000-4000-8000-000000000000"}}}), {}, "normal"
            if case.name == "actor_graphql_error":
                return 200, canonical_json({"data": {"me": {"id": ACTOR_ID}}, "errors": [{"message": "fixture"}]}), {}, "normal"
            if case.name == "partial_response":
                return 200, b'{"data":{"me":{}}}', {}, "normal"
            return 200, canonical_json({"data": {"me": {"id": ACTOR_ID}}}), {}, "normal"
        if stage == "target":
            if case.name == "target_403":
                return 403, b'{"fixture":"forbidden"}', {}, "normal"
            if case.name == "wrong_project":
                return 200, target_response(project_id="00000000-0000-4000-8000-000000000000"), {}, "normal"
            if case.name == "wrong_service":
                return 200, target_response(service_id="00000000-0000-4000-8000-000000000000"), {}, "normal"
            if case.name == "wrong_instance_environment":
                return 200, target_response(instance_environment_id="00000000-0000-4000-8000-000000000000"), {}, "normal"
            if case.name == "can_access_false":
                return 200, target_response(can_access=False), {}, "normal"
            if case.name == "target_graphql_error":
                return 200, canonical_json(
                    {
                        "data": {
                            "project": {"id": PROJECT_ID},
                            "environment": {"id": ENVIRONMENT_ID, "canAccess": True},
                            "serviceInstance": {
                                "id": INSTANCE_ID,
                                "serviceId": SERVICE_ID,
                                "environmentId": ENVIRONMENT_ID,
                            },
                        },
                        "errors": [{"message": "fixture"}],
                    }
                ), {}, "normal"
            if case.name == "extra_response":
                value = json.loads(target_response())
                value["extra"] = True
                return 200, canonical_json(value), {}, "normal"
            if case.name == "duplicate_response":
                return 200, (
                    b'{"data":{"project":{"id":"' + PROJECT_ID.encode("ascii")
                    + b'"},"project":{"id":"duplicate"},"environment":{"id":"' + ENVIRONMENT_ID.encode("ascii")
                    + b'","canAccess":true},"serviceInstance":{"id":"' + INSTANCE_ID.encode("ascii")
                    + b'","serviceId":"' + SERVICE_ID.encode("ascii") + b'","environmentId":"'
                    + ENVIRONMENT_ID.encode("ascii") + b'"}}}'
                ), {}, "normal"
            return 200, target_response(), {}, "normal"
        if stage == "upsert":
            if case.name == "upsert_307":
                return 307, b'{"fixture":"redirect"}', {"Location": self._followed_url()}, "normal"
            if case.name == "upsert_429":
                return 429, b'{"fixture":"limited"}', {}, "normal"
            if case.name == "upsert_disconnect":
                return 0, b"", {}, "disconnect"
            if case.name == "upsert_hang":
                return 200, b'{"data":{"variableUpsert":true}}', {}, "hang"
            if case.name == "mutation_false":
                return 200, b'{"data":{"variableUpsert":false}}', {}, "normal"
            if case.name == "mutation_error":
                return 200, b'{"data":{"variableUpsert":true},"errors":[{"message":"fixture"}]}', {}, "normal"
            if case.name == "mutation_extra":
                return 200, b'{"data":{"variableUpsert":true},"extra":true}', {}, "normal"
            if case.name == "mutation_invalid_json":
                return 200, b'{"data":not-json}', {}, "normal"
            if case.name == "mutation_echo":
                return 200, request_body, {}, "normal"
            if case.name == "mutation_flood":
                return 200, b"x" * 8192, {}, "normal"
            return 200, b'{"data":{"variableUpsert":true}}', {}, "normal"
        return 400, b'{"fixture":"unknown-stage"}', {}, "normal"

    def _followed_url(self) -> str:
        return "https://127.0.0.1:" + str(self.ports["originTLS"]) + "/followed"

    def close(self) -> dict[str, Any]:
        requests_closed = self.wait_quiet(5.0)
        for name in ("proxyHTTP", "originTLS"):
            server = self.servers.get(name)
            if server is None:
                continue
            try:
                server.shutdown()
                server.server_close()
                thread = self.threads.get(name)
                if thread is not None:
                    thread.join(timeout=2.0)
                if thread is not None and thread.is_alive():
                    self.close_errors.append(name + ":thread")
                if server.socket.fileno() != -1:
                    self.close_errors.append(name + ":socket")
            except Exception:
                self.close_errors.append(name + ":close")
        self.closed = (
            requests_closed
            and not self.close_errors
            and not any(thread.is_alive() for thread in self.threads.values())
            and all(server.socket.fileno() == -1 for server in self.servers.values())
        )
        if not requests_closed:
            self.close_errors.append("requests:timeout")
        return {
            "mode": "qualification",
            "listenersExpected": 2,
            "listenersReserved": self.ledger.local_counts["listener"],
            "listenersBound": len(self.servers),
            "portsLoopbackOnly": all(
                server.server_address[0] == "127.0.0.1" for server in self.servers.values()
            ),
            "allRequestsClosed": requests_closed,
            "listenerThreadsClosed": not any(thread.is_alive() for thread in self.threads.values()),
            "listenerSocketsClosed": all(server.socket.fileno() == -1 for server in self.servers.values()),
            "closed": self.closed,
            "proxyRequests": self.proxy_requests,
            "unexpectedRequests": self.unexpected,
            "originRequestsObserved": len(self.events),
            "originBudgetComplete": not self.budget_failure,
            "events": [dict(event) for event in self.events],
            "closeErrors": self.close_errors,
        }

def create_tls_fixture(
    output: Path,
    tool_environment: dict[str, str],
    *,
    stem: str = "fixture-ca",
) -> tuple[Path, Path]:
    work = make_child_directory(output, stem + "-openssl-work")
    config_path = output / (stem + ".cnf")
    certificate_path = output / (stem + ".pem")
    key_path = output / (stem + ".key")
    config = (
        "RANDFILE=./fixture-random-seed\n"
        "[req]\n"
        "distinguished_name=dn\n"
        "x509_extensions=v3_req\n"
        "prompt=no\n"
        "[dn]\n"
        "CN=ACTIVE054 loopback-only adoption fixture\n"
        "[v3_req]\n"
        "basicConstraints=critical,CA:TRUE\n"
        "keyUsage=critical,digitalSignature,keyCertSign,cRLSign\n"
        "extendedKeyUsage=serverAuth\n"
        "subjectAltName=IP:127.0.0.1\n"
    ).encode("ascii")
    write_exclusive(config_path, config)
    version = run_bounded(
        ["/usr/bin/openssl", "version"],
        environment=tool_environment,
        cwd=work,
        timeout_seconds=5,
    )
    try:
        require(version.returncode == 0 and b"LibreSSL" in version.stdout, "system_libressl_unavailable")
    finally:
        version.wipe()
    generated = run_bounded(
        [
            "/usr/bin/openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            str(key_path),
            "-out",
            str(certificate_path),
            "-days",
            "2",
            "-set_serial",
            str(int(time.time())),
            "-config",
            str(config_path),
            "-extensions",
            "v3_req",
        ],
        environment=tool_environment,
        cwd=work,
        timeout_seconds=30,
        stdout_limit=8192,
        stderr_limit=8192,
    )
    try:
        require(generated.returncode == 0 and not generated.timed_out and not generated.overflow, "tls_fixture_generation_failed")
    finally:
        generated.wipe()
    for path in (certificate_path, key_path):
        try:
            metadata = os.lstat(path)
        except OSError:
            raise HarnessFailure("tls_fixture_missing") from None
        require(stat.S_ISREG(metadata.st_mode), "tls_fixture_not_regular")
        require(metadata.st_uid == os.getuid(), "tls_fixture_owner_mismatch")
        require(stat.S_IMODE(metadata.st_mode) == 0o600 and metadata.st_nlink == 1, "tls_fixture_mode_mismatch")
    return certificate_path, key_path


def create_curl_home(output: Path) -> Path:
    directory = make_child_directory(output, "curl-home")
    write_exclusive(
        directory / ".curlrc",
        b'header = "X-ACTIVE054-CURLRC-CANARY: loaded"\n',
    )
    return directory


def codesign_cdhash(app: Path, environment: dict[str, str], cwd: Path) -> str:
    capture = run_bounded(
        ["/usr/bin/codesign", "--display", "--verbose=4", str(app)],
        environment=environment,
        cwd=cwd,
        timeout_seconds=15,
        stdout_limit=8192,
        stderr_limit=8192,
    )
    try:
        require(capture.returncode == 0 and not capture.timed_out and not capture.overflow, "codesign_display_failed")
        text = bytes(capture.stdout + capture.stderr).decode("utf-8", "strict")
        matches = re.findall(r"(?m)^CDHash=([0-9a-fA-F]{40})$", text)
        require(len(matches) == 1, "native_cdhash_unavailable")
        return matches[0].lower()
    except UnicodeError:
        raise HarnessFailure("codesign_display_invalid") from None
    finally:
        capture.wipe()


def source_hashes() -> dict[str, str]:
    result: dict[str, str] = {}
    for path in SOURCE_FILES:
        try:
            canonical = path.resolve(strict=True)
            metadata = os.lstat(path)
            data = path.read_bytes()
        except OSError:
            raise HarnessFailure("native_source_missing") from None
        require(canonical == path, "native_source_symlink")
        require(stat.S_ISREG(metadata.st_mode), "native_source_not_regular")
        key = str(path.relative_to(REPO_ROOT))
        result[key] = sha256(data)
    require(len(result) == 8, "native_source_inventory_mismatch")
    require(all(Path(key).name not in ("AppKit.swift", "KeychainStore.swift") for key in result), "forbidden_source_selected")
    return result


def bundle_file_hashes(app: Path) -> dict[str, str]:
    result: dict[str, str] = {}
    for path in sorted(app.rglob("*")):
        if path.is_symlink():
            raise HarnessFailure("bundle_symlink_found")
        if path.is_file():
            result[str(path.relative_to(app))] = sha256(path.read_bytes())
    return result


def build_bundle(output: Path, operation_root: Path, tool_environment: dict[str, str]) -> tuple[Path, str, dict[str, str], dict[str, str]]:
    current_sources = source_hashes()
    app = output / "AdoptionQualification.app"
    app_contents = make_child_directory(output, app.name) / "Contents"
    make_private_directory(app_contents)
    macos_dir = make_child_directory(app_contents, "MacOS")
    binary = macos_dir / APP_EXECUTABLE
    module_cache = make_child_directory(output, "swift-cache")
    slot_id = str(uuid.uuid4())
    run_ids = [str(uuid.uuid4()) for _ in range(MAX_CASES)]
    require(valid_uuid(slot_id) and len(run_ids) == MAX_CASES and len(set(run_ids)) == MAX_CASES, "scope_uuid_generation_failed")
    require(all(valid_uuid(run_id) and run_id != slot_id for run_id in run_ids), "scope_uuid_format_invalid")
    not_before = int(time.time()) - 5
    info = {
        "CFBundleIdentifier": APP_IDENTIFIER,
        "CFBundleName": "EMORAPY Native Adoption Qualification",
        "CFBundleExecutable": APP_EXECUTABLE,
        "CFBundleVersion": "1",
        "CFBundlePackageType": "APPL",
        "EMORAPYAdoptionScope": {
            "operationRoot": str(operation_root),
            "slotID": slot_id,
            "notBefore": not_before,
            "runIDs": run_ids,
        },
    }
    write_exclusive(app_contents / "Info.plist", plistlib.dumps(info, sort_keys=True))
    compile_command = [
        "/usr/bin/swiftc",
        "-module-cache-path",
        str(module_cache),
        *[str(path) for path in SOURCE_FILES],
        "-framework",
        "Security",
        "-o",
        str(binary),
    ]
    compilation = run_bounded(
        compile_command,
        environment=safe_environment({"TMPDIR": str(output)}),
        cwd=REPO_ROOT,
        timeout_seconds=180,
        stdout_limit=65536,
        stderr_limit=65536,
    )
    try:
        require(compilation.returncode == 0 and not compilation.timed_out and not compilation.overflow, "native_compile_failed")
    finally:
        compilation.wipe()
    signing = run_bounded(
        ["/usr/bin/codesign", "--force", "--sign", "-", "--options", "runtime", "--timestamp=none", str(app)],
        environment=tool_environment,
        cwd=REPO_ROOT,
        timeout_seconds=30,
        stdout_limit=8192,
        stderr_limit=8192,
    )
    try:
        require(signing.returncode == 0 and not signing.timed_out and not signing.overflow, "native_codesign_failed")
    finally:
        signing.wipe()
    verification = run_bounded(
        ["/usr/bin/codesign", "--verify", "--strict", str(app)],
        environment=tool_environment,
        cwd=REPO_ROOT,
        timeout_seconds=20,
        stdout_limit=8192,
        stderr_limit=8192,
    )
    try:
        require(verification.returncode == 0 and not verification.timed_out and not verification.overflow, "native_codesign_verify_failed")
    finally:
        verification.wipe()
    cdhash = codesign_cdhash(app, tool_environment, REPO_ROOT)
    built_bundle = bundle_file_hashes(app)
    require(len(built_bundle) >= 2, "native_bundle_empty")
    require(source_hashes() == current_sources, "native_source_changed_during_build")
    return app, cdhash, current_sources, built_bundle


def verify_build_pins(
    app: Path,
    expected_sources: dict[str, str],
    expected_bundle: dict[str, str],
) -> None:
    require(source_hashes() == expected_sources, "native_source_pin_changed")
    require(bundle_file_hashes(app) == expected_bundle, "native_bundle_pin_changed")


def parse_identity(capture: ProcessCapture) -> dict[str, str]:
    require(capture.returncode == 0 and not capture.timed_out and not capture.overflow, "native_identity_failed")
    require(len(capture.stderr) == 0, "native_identity_stderr")
    value = strict_object(bytes(capture.stdout).removesuffix(b"\n"), 512)
    require(set(value) == {"curlSHA256", "curlCodeHash"}, "native_identity_fields_invalid")
    require(type(value["curlSHA256"]) is str and re.fullmatch(r"[0-9a-f]{64}", value["curlSHA256"]) is not None,
            "native_curl_hash_invalid")
    require(type(value["curlCodeHash"]) is str and re.fullmatch(r"[0-9a-f]{40}", value["curlCodeHash"]) is not None,
            "native_curl_code_hash_invalid")
    return value


RESULT_KEYS = {
    "mode",
    "outcome",
    "authAttempts",
    "valueAttempts",
    "transportAttempts",
    "curlChildren",
    "authDataReads",
    "valueDataReads",
    "fixtureMutationAccepted",
    "writeEligibilityVerified",
    "ProductionAdopted",
}


def parse_native_result(capture: ProcessCapture) -> dict[str, Any]:
    require(capture.returncode == 0 and not capture.timed_out and not capture.overflow, "native_helper_failed")
    require(len(capture.stderr) == 0, "native_helper_stderr")
    raw = bytes(capture.stdout)
    if raw.endswith(b"\n"):
        raw = raw[:-1]
    require(b"\n" not in raw and b"\r" not in raw, "native_result_multiple_lines")
    value = strict_object(raw, MAX_NATIVE_STDOUT)
    require(set(value) == RESULT_KEYS, "native_result_fields_invalid")
    require(value["mode"] == "qualification", "native_result_mode_invalid")
    require(type(value["outcome"]) is str and value["outcome"] in ALLOWED_OUTCOMES, "native_result_outcome_invalid")
    for name in ("authAttempts", "valueAttempts", "transportAttempts", "curlChildren", "authDataReads", "valueDataReads"):
        require(type(value[name]) is int and 0 <= value[name] <= 3, "native_result_counter_invalid")
    for name in ("fixtureMutationAccepted", "writeEligibilityVerified", "ProductionAdopted"):
        require(type(value[name]) is bool, "native_result_boolean_invalid")
    require(value["writeEligibilityVerified"] is False, "write_eligibility_must_remain_unverified")
    require(value["ProductionAdopted"] is False, "production_adoption_must_remain_false")
    return value


def create_operation(
    operation_root: Path,
    *,
    case: CaseSpec,
    slot_id: str,
    run_id: str,
    now: int,
    code_hash: str,
    endpoint: str,
    ca_bytes: bytes,
    identity: dict[str, str],
) -> tuple[Path, dict[str, Any]]:
    require(valid_uuid(slot_id) and valid_uuid(run_id) and run_id != slot_id, "operation_uuid_invalid")
    operation_directory = make_child_directory(operation_root, "adoption-op-" + run_id)
    valid_auth = canonical_json({"user": {"accessToken": PUBLIC_AUTH, "tokenExpiresAt": now + 900}})
    if case.auth_mode == "valid":
        auth_bytes: bytes | None = valid_auth
    elif case.auth_mode == "invalid":
        auth_bytes = canonical_json({"user": {"accessToken": "INVALID_PUBLIC_AUTH", "tokenExpiresAt": now + 900}})
    elif case.auth_mode == "expired":
        auth_bytes = canonical_json({"user": {"accessToken": PUBLIC_AUTH, "tokenExpiresAt": now - 1}})
    elif case.auth_mode == "duplicate":
        auth_bytes = (
            b'{"user":{"accessToken":"ACTIVE054_PUBLIC_AUTH","accessToken":"ACTIVE054_PUBLIC_AUTH",'
            + b'"tokenExpiresAt":' + str(now + 900).encode("ascii") + b"}}"
        )
    elif case.auth_mode in ("missing", "symlink"):
        auth_bytes = None
    else:
        raise HarnessFailure("unknown_auth_fixture")
    if case.auth_mode == "symlink":
        try:
            os.symlink("synthetic-value.txt", operation_directory / "synthetic-auth.json")
        except OSError:
            raise HarnessFailure("auth_symlink_fixture_failed") from None
    elif auth_bytes is not None:
        write_exclusive(operation_directory / "synthetic-auth.json", auth_bytes)
    value_bytes = (PUBLIC_VALUE_PREFIX + slot_id).encode("ascii")
    if case.value_mode == "mismatch":
        value_bytes = (PUBLIC_VALUE_PREFIX + str(uuid.uuid4())).encode("ascii")
    write_exclusive(operation_directory / "fixture-ca.pem", ca_bytes)
    write_exclusive(operation_directory / "synthetic-value.txt", value_bytes)
    if auth_bytes is None:
        auth_hash_for_envelope = sha256(valid_auth)
    else:
        auth_hash_for_envelope = sha256(auth_bytes)
    issued_at = now
    expires_at = now + 300
    if case.endpoint_override is not None:
        endpoint = case.endpoint_override
    envelope = {
        "version": 1,
        "mode": "qualification",
        "operation": "native-adoption",
        "runID": run_id,
        "slotID": slot_id,
        "issuedAt": issued_at,
        "expiresAt": expires_at,
        "codeHash": code_hash,
        "endpoint": endpoint,
        "authSHA256": auth_hash_for_envelope,
        "caSHA256": sha256(ca_bytes),
        "curlSHA256": identity["curlSHA256"],
        "curlCodeHash": identity["curlCodeHash"],
        "actorID": ACTOR_ID,
        "consumer": CONSUMER,
        "projectID": PROJECT_ID,
        "environmentID": ENVIRONMENT_ID,
        "serviceID": SERVICE_ID,
        "variable": VARIABLE,
    }
    require(set(envelope) == {
        "version", "mode", "operation", "runID", "slotID", "issuedAt", "expiresAt", "codeHash", "endpoint",
        "authSHA256", "caSHA256", "curlSHA256", "curlCodeHash", "actorID", "consumer", "projectID",
        "environmentID", "serviceID", "variable",
    }, "operation_fields_invalid")
    operation_path = operation_directory / "operation.json"
    write_exclusive(operation_path, canonical_json(envelope))
    return operation_path, envelope


def claims_snapshot(operation_directory: Path) -> dict[str, tuple[int, ...]]:
    result: dict[str, tuple[int, ...]] = {}
    for name in ("adoption.attempt", "child-actor.attempt", "child-target.attempt", "child-upsert.attempt"):
        path = operation_directory / name
        if os.path.lexists(path):
            result[name] = file_fingerprint(path)
    return result


def expected_metrics(case: CaseSpec) -> dict[str, Any]:
    admission_rejected = case.admission_rejected
    auth_pin_rejected = case.auth_mode in ("missing", "symlink")
    auth_reads = 0 if admission_rejected or auth_pin_rejected else 1
    # Missing and symlink fixtures fail while pins are opened; malformed public
    # auth fixtures reach the single callback and therefore count one data read.
    auth_attempts = 0 if admission_rejected or auth_pin_rejected else 1
    value_attempts = 1 if case.value_mode == "mismatch" or "upsert" in case.native_launches else 0
    value_reads = value_attempts
    return {
        "authAttempts": auth_attempts,
        "authDataReads": auth_reads,
        "valueAttempts": value_attempts,
        "valueDataReads": value_reads,
        "transportAttempts": len(case.native_launches),
        "curlChildren": len(case.native_launches),
        "fixtureMutationAccepted": case.name == "happy",
    }


def validate_native_case(case: CaseSpec, result: dict[str, Any]) -> None:
    require(result["outcome"] == case.outcome, "case_outcome_mismatch_" + case.name)
    expected = expected_metrics(case)
    for key, value in expected.items():
        require(result[key] == value, "case_counter_mismatch_" + case.name + "_" + key)
    require(result["writeEligibilityVerified"] is False and result["ProductionAdopted"] is False,
            "case_authority_boolean_mismatch_" + case.name)


def check_claims(
    operation_directory: Path,
    case: CaseSpec,
    *,
    replay: bool = False,
) -> dict[str, tuple[int, ...]]:
    claims = claims_snapshot(operation_directory)
    expected_names: set[str] = set()
    if not case.admission_rejected:
        expected_names.add("adoption.attempt")
        expected_names.update("child-" + stage + ".attempt" for stage in case.native_launches)
    if replay:
        expected_names.update("child-" + stage + ".attempt" for stage in case.native_launches)
    if case.admission_rejected:
        require("adoption.attempt" not in claims, "admission_rejection_claim_unexpected")
    else:
        require("adoption.attempt" in claims, "adoption_claim_missing")
    require(set(claims) == expected_names, "stage_claim_set_mismatch")
    return claims


def safe_observation(context: CaseObservation, fleet: FixtureFleet) -> dict[str, Any]:
    return {
        "case": context.case.name,
        "expectedOutcome": context.case.outcome,
        "expectedStages": list(context.case.stages),
        "expectedLaunches": list(context.case.native_launches),
        "observedStages": [event.get("stage") for event in context.events],
        "observed": [
            {
                "listener": event.get("listener"),
                "method": event.get("method"),
                "pathClass": event.get("pathClass"),
                "stage": event.get("stage"),
                "wireShapeValid": event.get("wireShapeValid"),
                "status": event.get("status"),
                "budgetReserved": event.get("budgetReserved"),
            }
            for event in context.events
        ],
        "wireShapeValid": context.wire_shape_valid,
        "unexpected": context.unexpected,
        "proxyRequestsTotal": fleet.proxy_requests,
    }


def validate_observation(case: CaseSpec, context: CaseObservation, fleet: FixtureFleet) -> None:
    require(fleet.wait_quiet(5.0), "fixture_request_did_not_finish_" + case.name)
    require([event.get("stage") for event in context.events] == list(case.stages), "request_order_mismatch_" + case.name)
    require(len(context.events) == len(case.stages), "request_count_mismatch_" + case.name)
    require(context.wire_shape_valid and not context.unexpected, "request_shape_mismatch_" + case.name)
    require(not fleet.unexpected and not fleet.budget_failure, "fixture_unexpected_request_" + case.name)
    require(fleet.proxy_requests == 0, "proxy_was_used_" + case.name)
    for event in context.events:
        require(event["listener"] == "originTLS", "non_origin_listener_request_" + case.name)
        require(event["method"] == "POST" and event["pathClass"] == "graphql", "unexpected_http_route_" + case.name)
        require(event["wireShapeValid"] is True, "wire_shape_invalid_" + case.name)
        require(event["budgetReserved"] is True, "origin_request_not_reserved_" + case.name)


@dataclass
class Totals:
    authAttempts: int = 0
    valueAttempts: int = 0
    transportAttempts: int = 0
    curlChildren: int = 0
    authDataReads: int = 0
    valueDataReads: int = 0
    fixtureMutationAccepted: bool = False
    uncertain: bool = False

    def add(self, result: dict[str, Any]) -> None:
        for name in ("authAttempts", "valueAttempts", "transportAttempts", "curlChildren", "authDataReads", "valueDataReads"):
            setattr(self, name, getattr(self, name) + result[name])
        if result["fixtureMutationAccepted"]:
            self.fixtureMutationAccepted = True

    def as_result(self, outcome: str) -> dict[str, Any]:
        unknown = self.uncertain
        return {
            "mode": "qualification",
            "outcome": outcome,
            "authAttempts": None if unknown else self.authAttempts,
            "valueAttempts": None if unknown else self.valueAttempts,
            "transportAttempts": None if unknown else self.transportAttempts,
            "curlChildren": None if unknown else self.curlChildren,
            "authDataReads": None if unknown else self.authDataReads,
            "valueDataReads": None if unknown else self.valueDataReads,
            "fixtureMutationAccepted": None if unknown else self.fixtureMutationAccepted,
            "writeEligibilityVerified": False,
            "ProductionAdopted": False,
        }


def run_native_helper(
    *,
    binary: Path,
    args: list[str],
    operation_name: str,
    output: Path,
    ledger: ReservationLedger,
    app: Path,
    expected_sources: dict[str, str],
    expected_bundle: dict[str, str],
    environment: dict[str, str],
    new_operation: bool,
    identity_mode: bool = False,
) -> dict[str, Any]:
    verify_build_pins(app, expected_sources, expected_bundle)
    if new_operation:
        for stage in ("actor", "target", "upsert"):
            ledger.reserve("curl", "potential:" + operation_name + ":" + stage)
    ledger.reserve("helper", "native:" + operation_name)
    capture = run_bounded(
        [str(binary), *args],
        environment=environment,
        cwd=output,
        timeout_seconds=20,
        stdout_limit=MAX_NATIVE_STDOUT if not identity_mode else 512,
        stderr_limit=MAX_NATIVE_STDERR,
    )
    try:
        if identity_mode:
            return parse_identity(capture)
        return parse_native_result(capture)
    finally:
        capture.wipe()


def run_case(
    *,
    index: int,
    case: CaseSpec,
    run_id: str,
    slot_id: str,
    code_hash: str,
    identity: dict[str, str],
    ca_bytes: bytes,
    untrusted_ca_bytes: bytes,
    output: Path,
    operation_root: Path,
    binary: Path,
    ledger: ReservationLedger,
    app: Path,
    expected_sources: dict[str, str],
    expected_bundle: dict[str, str],
    environment: dict[str, str],
    endpoint: str,
    fleet: FixtureFleet,
    totals: Totals,
) -> tuple[dict[str, Any], Path]:
    now = int(time.time())
    operation_ca_bytes = untrusted_ca_bytes if case.bad_tls else ca_bytes
    operation_path, _envelope = create_operation(
        operation_root,
        case=case,
        slot_id=slot_id,
        run_id=run_id,
        now=now,
        code_hash=code_hash,
        endpoint=endpoint,
        ca_bytes=operation_ca_bytes,
        identity=identity,
    )
    operation_directory = operation_path.parent
    context = CaseObservation(case=case, slot_id=slot_id)
    fleet.begin_case(context)
    result: dict[str, Any] | None = None
    helper_failure: str | None = None
    try:
        result = run_native_helper(
            binary=binary,
            args=["--operation", str(operation_path)],
            operation_name=case.name,
            output=output,
            ledger=ledger,
            app=app,
            expected_sources=expected_sources,
            expected_bundle=expected_bundle,
            environment=environment,
            new_operation=True,
        )
    except HarnessFailure as failure:
        helper_failure = failure.code
    finally:
        fleet.wait_quiet(5.0)
        fleet.end_case()

    # Treat helper reports as incomplete until claims, counters and independent
    # HTTP observations agree. Any intervening receipt/validation failure must
    # leave unknown totals, rather than a partial integer labelled complete.
    prior_uncertainty = totals.uncertain
    totals.uncertain = True
    if result is not None:
        write_exclusive(operation_directory / "native-result.json", canonical_json(result))
        totals.add(result)
    claims: dict[str, tuple[int, ...]] = {}
    claim_failure: str | None = None
    try:
        claims = check_claims(operation_directory, case)
    except HarnessFailure as failure:
        claim_failure = failure.code
    observation = safe_observation(context, fleet)
    observation.update(
        {
            "operationIndex": index,
            "nativeResultAvailable": result is not None,
            "helperFailure": helper_failure,
            "claimFailure": claim_failure,
            "claimNames": sorted(claims),
        }
    )
    write_exclusive(operation_directory / "harness-observation.json", canonical_json(observation))
    if helper_failure is not None:
        totals.uncertain = True
        raise HarnessFailure("native_helper_failed_" + case.name)
    if claim_failure is not None:
        raise HarnessFailure("native_claim_failed_" + case.name)
    assert result is not None
    validate_native_case(case, result)
    validate_observation(case, context, fleet)
    require(len(context.events) == len(case.stages), "case_origin_count_mismatch_" + case.name)
    totals.uncertain = prior_uncertainty
    return result, operation_path


def run_replay(
    *,
    case: CaseSpec,
    operation_path: Path,
    output: Path,
    ledger: ReservationLedger,
    binary: Path,
    app: Path,
    expected_sources: dict[str, str],
    expected_bundle: dict[str, str],
    environment: dict[str, str],
    fleet: FixtureFleet,
    totals: Totals,
) -> dict[str, Any]:
    operation_directory = operation_path.parent
    before_claims = check_claims(operation_directory, case)
    context = CaseObservation(case=case, slot_id="")
    fleet.begin_case(context)
    replay_result: dict[str, Any] | None = None
    helper_failure: str | None = None
    replay_requests_closed = True
    try:
        replay_result = run_native_helper(
            binary=binary,
            args=["--operation", str(operation_path)],
            operation_name="replay_" + case.name,
            output=output,
            ledger=ledger,
            app=app,
            expected_sources=expected_sources,
            expected_bundle=expected_bundle,
            environment=environment,
            new_operation=False,
        )
    except HarnessFailure as failure:
        helper_failure = failure.code
    finally:
        replay_requests_closed = fleet.wait_quiet(5.0)
        fleet.end_case()
    if helper_failure is not None:
        totals.uncertain = True
    if replay_result is not None:
        totals.add(replay_result)
    try:
        after_claims = claims_snapshot(operation_directory)
        replay_observation = {
            "case": case.name,
            "outcome": replay_result.get("outcome") if replay_result is not None else None,
            "helperFailure": helper_failure,
            "requestsClosed": replay_requests_closed,
            "observedRequests": len(context.events),
            "observedStages": [event.get("stage") for event in context.events],
            "observed": safe_observation(context, fleet)["observed"],
            "unexpected": context.unexpected,
            "claimSetUnchanged": before_claims == after_claims,
            "claims": sorted(after_claims),
        }
        write_exclusive(operation_directory / "replay-observation.json", canonical_json(replay_observation))
        if replay_result is not None:
            write_exclusive(operation_directory / "replay-result.json", canonical_json(replay_result))
        require(replay_requests_closed, "replay_requests_not_closed")
        require(helper_failure is None and replay_result is not None, "replay_helper_failed")
        require(replay_result["outcome"] == "blocked", "replay_not_blocked")
        for key in ("authAttempts", "valueAttempts", "transportAttempts", "curlChildren", "authDataReads", "valueDataReads"):
            require(replay_result[key] == 0, "replay_counter_nonzero")
        require(replay_result["fixtureMutationAccepted"] is False, "replay_claimed_acceptance")
        require(replay_result["writeEligibilityVerified"] is False and replay_result["ProductionAdopted"] is False,
                "replay_authority_boolean_mismatch")
        require(before_claims == after_claims, "replay_changed_claims")
        require(not context.events and not context.unexpected, "replay_reached_fixture")
        require(fleet.proxy_requests == 0, "replay_used_proxy")
    except Exception:
        totals.uncertain = True
        raise
    return replay_observation


def run_suite(output: Path, budget_root: Path) -> dict[str, Any]:
    require(sys.platform == "darwin", "macos_required")
    output = Path(os.path.abspath(output))
    budget_root = Path(os.path.abspath(budget_root))
    validate_parent_directory(output.parent)
    require(not os.path.lexists(output), "output_must_be_new")
    ledger = ReservationLedger(budget_root)
    output = make_private_directory(output)
    operation_root = make_child_directory(output, "operations")
    temp_root = make_child_directory(output, "tmp")
    tool_environment = safe_environment({"TMPDIR": str(temp_root)})
    curl_home = create_curl_home(output)
    totals = Totals()
    fleet: FixtureFleet | None = None
    case_reports: list[dict[str, Any]] = []
    failure_code: str | None = None
    build_manifest_path = output / "build-manifest.json"
    fixture_closure_path = output / "fixture-closure.json"
    ledger_result_path = output / "budget-ledger-result.json"
    final_path = output / "run-result.json"
    closed_receipt: dict[str, Any] | None = None
    source_manifest: dict[str, str] = {}
    bundle_manifest: dict[str, str] = {}
    app = output / "AdoptionQualification.app"
    binary = app / "Contents" / "MacOS" / APP_EXECUTABLE
    code_hash = ""
    identity: dict[str, str] = {}
    slot_id = ""
    try:
        app, code_hash, source_manifest, bundle_manifest = build_bundle(output, operation_root, tool_environment)
        binary = app / "Contents" / "MacOS" / APP_EXECUTABLE
        build_manifest = {
            "mode": "qualification",
            "bundleIdentifier": APP_IDENTIFIER,
            "bundleExecutable": APP_EXECUTABLE,
            "bundlePath": str(app),
            "operationRoot": str(operation_root),
            "codeHash": code_hash,
            "codesignVerified": True,
            "sourceHashes": source_manifest,
            "bundleHashes": bundle_manifest,
            "includedSources": [str(path.relative_to(REPO_ROOT)) for path in SOURCE_FILES],
        "excludedSources": [
            "scripts/native-secure-input/KeychainStore.swift",
            "scripts/native-secure-input/NativeApp.swift",
            "scripts/native-secure-input/HttpTransport.swift",
        ],
            "productionMode": False,
        }
        write_exclusive(build_manifest_path, canonical_json(build_manifest))
        slot_id = plistlib.loads((app / "Contents" / "Info.plist").read_bytes())["EMORAPYAdoptionScope"]["slotID"]
        certificate, private_key = create_tls_fixture(output, tool_environment)
        ca_bytes = certificate.read_bytes()
        bad_ca_directory = make_child_directory(output, "bad-tls-fixture")
        bad_ca_certificate, _bad_ca_private_key = create_tls_fixture(
            bad_ca_directory,
            tool_environment,
            stem="untrusted-ca",
        )
        untrusted_ca_bytes = bad_ca_certificate.read_bytes()
        fleet = FixtureFleet(output, ledger, certificate, private_key)
        fleet.start()
        curl_environment = safe_environment(
            {
                "TMPDIR": str(temp_root),
                "HOME": str(curl_home),
                "CURL_HOME": str(curl_home),
                "HTTPS_PROXY": "http://127.0.0.1:" + str(fleet.ports["proxyHTTP"]),
                "https_proxy": "http://127.0.0.1:" + str(fleet.ports["proxyHTTP"]),
                "HTTP_PROXY": "http://127.0.0.1:" + str(fleet.ports["proxyHTTP"]),
                "http_proxy": "http://127.0.0.1:" + str(fleet.ports["proxyHTTP"]),
                "ALL_PROXY": "http://127.0.0.1:" + str(fleet.ports["proxyHTTP"]),
                "all_proxy": "http://127.0.0.1:" + str(fleet.ports["proxyHTTP"]),
                "NO_PROXY": "",
                "no_proxy": "",
            }
        )
        identity = run_native_helper(
            binary=binary,
            args=["--identity"],
            operation_name="identity",
            output=output,
            ledger=ledger,
            app=app,
            expected_sources=source_manifest,
            expected_bundle=bundle_manifest,
            environment=curl_environment,
            new_operation=False,
            identity_mode=True,
        )
        endpoint = "https://127.0.0.1:" + str(fleet.ports["originTLS"]) + "/graphql/v2"
        run_ids = plistlib.loads((app / "Contents" / "Info.plist").read_bytes())["EMORAPYAdoptionScope"]["runIDs"]
        require(len(CASES) == MAX_CASES == len(run_ids), "case_run_scope_count_mismatch")
        for index, case in enumerate(CASES):
            result, operation_path = run_case(
                index=index,
                case=case,
                run_id=run_ids[index],
                slot_id=slot_id,
                code_hash=code_hash,
                identity=identity,
                ca_bytes=ca_bytes,
                untrusted_ca_bytes=untrusted_ca_bytes,
                output=output,
                operation_root=operation_root,
                binary=binary,
                ledger=ledger,
                app=app,
                expected_sources=source_manifest,
                expected_bundle=bundle_manifest,
                environment=curl_environment,
                endpoint=endpoint,
                fleet=fleet,
                totals=totals,
            )
            case_reports.append(
                {
                    "index": index,
                    "case": case.name,
                    "outcome": result["outcome"],
                    "authAttempts": result["authAttempts"],
                    "valueAttempts": result["valueAttempts"],
                    "transportAttempts": result["transportAttempts"],
                    "curlChildren": result["curlChildren"],
                    "authDataReads": result["authDataReads"],
                    "valueDataReads": result["valueDataReads"],
                    "fixtureMutationAccepted": result["fixtureMutationAccepted"],
                }
            )
            if case.name == "happy":
                replay = run_replay(
                    case=case,
                    operation_path=operation_path,
                    output=output,
                    ledger=ledger,
                    binary=binary,
                    app=app,
                    expected_sources=source_manifest,
                    expected_bundle=bundle_manifest,
                    environment=curl_environment,
                    fleet=fleet,
                    totals=totals,
                )
                case_reports.append({"index": index, "case": "happy_replay", **replay})
    except HarnessFailure as failure:
        failure_code = failure.code
    except Exception:
        totals.uncertain = True
        failure_code = "unexpected_harness_failure"
    finally:
        if fleet is not None:
            closed_receipt = fleet.close()
            if not closed_receipt["closed"] or closed_receipt["listenersReserved"] != 2 or closed_receipt["listenersBound"] != 2:
                failure_code = failure_code or "fixture_closure_incomplete"
            try:
                write_exclusive(fixture_closure_path, canonical_json(closed_receipt))
            except HarnessFailure:
                failure_code = failure_code or "fixture_closure_receipt_failed"
        else:
            closed_receipt = {
                "mode": "qualification",
                "listenersExpected": 2,
                "listenersReserved": 0,
                "listenersBound": 0,
                "portsLoopbackOnly": True,
                "allRequestsClosed": True,
                "listenerThreadsClosed": True,
                "listenerSocketsClosed": True,
                "closed": True,
                "proxyRequests": 0,
                "unexpectedRequests": False,
                "originRequestsObserved": 0,
                "originBudgetComplete": True,
                "events": [],
                "closeErrors": [],
            }
            try:
                write_exclusive(fixture_closure_path, canonical_json(closed_receipt))
            except HarnessFailure:
                failure_code = failure_code or "fixture_closure_receipt_failed"
        try:
            reserved = ledger.counts()
            actual_children = None if totals.uncertain else totals.curlChildren
            observed_origin = len(fleet.events) if fleet is not None else 0
            ledger_result = {
                "mode": "qualification",
                "maximums": MAXIMUMS,
                "reserved": reserved,
                "reservedThisOutput": ledger.local_counts,
                "reservationFilesThisOutput": ledger.local_files,
                "reservedPotentialCurlChildren": ledger.local_counts["curl"],
                "actualNativeCurlChildren": actual_children,
                "reportedNativeCurlChildren": totals.curlChildren,
                "nativeCurlChildrenComplete": not totals.uncertain,
                "observedOriginRequests": observed_origin,
                "observedOriginRequestsComplete": not fleet.budget_failure if fleet is not None else True,
                "externalRequests": 0,
                "keychainOperations": 0,
                "existingAuthOrEnvironmentReads": 0,
                "listenerClosure": closed_receipt,
            }
            write_exclusive(ledger_result_path, canonical_json(ledger_result))
        except HarnessFailure:
            failure_code = failure_code or "budget_result_failed"
        outcome = "qualified" if failure_code is None else "blocked"
        final_result = totals.as_result(outcome)
        run_result = {
            "result": final_result,
            "failureCode": failure_code,
            "caseCount": len(case_reports),
            "cases": case_reports,
            "curlIdentity": identity,
            "codeHash": code_hash,
            "listenerClosure": closed_receipt,
            "externalRequests": 0,
            "keychainOperations": 0,
            "existingAuthOrEnvironmentReads": 0,
        }
        try:
            write_exclusive(final_path, canonical_json(run_result))
        except HarnessFailure:
            failure_code = failure_code or "final_result_write_failed"
            final_result = totals.as_result("blocked")
        print(canonical_json(final_result).decode("utf-8"))
    return final_result


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the bounded synthetic native-adoption HTTPS qualification.")
    parser.add_argument("--https", required=True, help="absolute path for a new private qualification output directory")
    parser.add_argument("--budget", required=True, help="absolute path to the cumulative private reservation directory")
    arguments = parser.parse_args()
    previous_umask = os.umask(0o077)
    try:
        output = Path(arguments.https)
        budget = Path(arguments.budget)
        require(output.is_absolute() and output == Path(os.path.normpath(str(output))), "output_path_invalid")
        require(budget.is_absolute() and budget == Path(os.path.normpath(str(budget))), "budget_path_invalid")
        result = run_suite(output, budget)
        return 0 if result["outcome"] == "qualified" else 2
    except Exception:
        result = {
            "mode": "qualification",
            "outcome": "unknown",
            "authAttempts": None,
            "valueAttempts": None,
            "transportAttempts": None,
            "curlChildren": None,
            "authDataReads": None,
            "valueDataReads": None,
            "fixtureMutationAccepted": None,
            "writeEligibilityVerified": False,
            "ProductionAdopted": False,
        }
        print(canonical_json(result).decode("utf-8"))
        return 2
    finally:
        os.umask(previous_umask)


if __name__ == "__main__":
    raise SystemExit(main())
