#!/usr/bin/env python3
"""One frozen synthetic custody/consumer scope. Never reads actual auth or keys.

prepare builds/signs both apps and pins all sources before capture. execute is
one-use and pauses at the native secure field for public-sentinel UI input.
Artifacts, failed claims and the synthetic Keychain item are retained.
"""
import argparse
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import ssl
import subprocess
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("recovery_public_tools", ROOT / "scripts/native-adoption-qualification/qualify.py")
tools = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = tools
spec.loader.exec_module(tools)
tools.MAXIMUMS = {"helper": 16, "curl": 24, "origin": 32, "listener": 2, "add": 2, "data": 4, "attributes": 3}
BASE = [ROOT / "scripts/native-secure-input" / name for name in (
    "CaptureModel.swift", "BridgeModel.swift", "StrictJSON.swift", "HttpModel.swift", "ConsumerBridge.swift")]
BASE += [ROOT / "scripts/native-adoption-qualification" / name for name in ("AdoptionModel.swift", "AdoptionTransport.swift")]
CORE = [HERE / name for name in ("RecoveryAuthorization.swift", "RecoveryCore.swift", "RecoveryFiles.swift", "RecoveryTransport.swift")]
APP = CORE + [HERE / "RecoveryStore.swift", ROOT / "scripts/native-secure-input/InputPolicy.swift", HERE / "RecoveryConfirmation.swift", HERE / "RecoveryBindingInput.swift", HERE / "RecoveryApp.swift"]
OUTSIDER = [HERE / name for name in ("RecoveryAuthorization.swift", "RecoveryCore.swift", "RecoveryFiles.swift", "OutsiderProbe.swift")]


def write(path, obj):
    data = obj if isinstance(obj, bytes) else tools.canonical_json(obj)
    return tools.write_exclusive(path, data)


def hashes(paths):
    return {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}


def source_pins():
    return hashes(sorted(set(BASE + APP + OUTSIDER + [Path(tools.__file__)] + list(HERE.glob("*.py")) + list(HERE.glob("*Tests.swift")))))


def command(args, q, timeout=180):
    result = tools.run_bounded(args, environment=tools.safe_environment({"TMPDIR": str(q)}), cwd=ROOT,
                               timeout_seconds=timeout, stdout_limit=131072, stderr_limit=131072)
    try:
        tools.require(result.returncode == 0 and not result.timed_out and not result.overflow, "control_tool_failed")
        return bytes(result.stdout)
    finally:
        result.wipe()


def build(q, name, bundle_id, extra, files):
    app = tools.make_child_directory(q, name + ".app")
    contents = tools.make_child_directory(app, "Contents")
    executable = tools.make_child_directory(contents, "MacOS") / name
    info = {"CFBundleIdentifier": bundle_id, "CFBundleName": name, "CFBundleExecutable": name,
            "CFBundleVersion": "1", "CFBundlePackageType": "APPL", **extra}
    write(contents / "Info.plist", plistlib.dumps(info, sort_keys=True))
    cache = tools.make_child_directory(q, name + "-swift-cache")
    command(["/usr/bin/swiftc", "-module-cache-path", str(cache), *map(str, BASE + files),
             "-framework", "Security", "-framework", "AppKit", "-framework", "Carbon", "-o", str(executable)], q)
    command(["/usr/bin/codesign", "--force", "--sign", "-", "--options", "runtime", "--timestamp=none", str(app)], q, 30)
    command(["/usr/bin/codesign", "--verify", "--strict", str(app)], q, 20)
    return app, tools.codesign_cdhash(app, tools.safe_environment(), ROOT)


def safe_native_result(o):
    strings = {"mode": {"fixture", "actual"}, "action": {"identity", "bind", "capture", "duplicate", "adopt", "unknown"},
               "outcome": {"ready", "bound", "blocked", "saved", "denied", "duplicate", "unknown", "unexpectedSaved", "unexpectedAccess",
                           "cancelled", "focusLost", "expired", "protectionUnavailable", "invalidInput", "receiptUnknown",
                           "fixtureAccepted", "consumerAccepted", "preflightDenied", "authRejected", "valueRejected", "deliveryUnknown"}}
    numbers = {"addAttempts", "dataAttempts", "dataReturns", "attributeQueries", "persistentReferenceResolutions", "backendChecks", "authDataReads", "curlChildren",
               "authAttempts", "valueAttempts", "transportAttempts"}
    flags = {"secureInputObserved", "codeIdentityVerified", "curlIdentityVerified", "receiptWritten", "proofWritten",
             "unexpectedItemCreated", "ProductionAdopted", "writeEligibilityVerified"}
    digests = {"codeHash": 40, "curlSHA256": 64, "curlCodeHash": 40}
    for k, v in o.items():
        valid = k in strings and type(v) is str and v in strings[k]
        valid = valid or k in numbers and type(v) is int and 0 <= v <= 32
        valid = valid or k in flags and type(v) is bool
        valid = valid or k in digests and type(v) is str and re.fullmatch("[0-9a-f]{" + str(digests[k]) + "}", v) is not None
        tools.require(valid, "native_result_not_safe_metadata")
    return o


def native(binary, args, q, ledger, tag, timeout=15, allow_failure=False):
    tools.require(re.fullmatch("[a-zA-Z0-9_-]{1,64}", tag) is not None, "invalid_native_tag")
    ledger.reserve("helper", tag)
    r = tools.run_bounded([str(binary), *args], environment=tools.safe_environment(), cwd=q,
                          timeout_seconds=timeout, stdout_limit=8192, stderr_limit=4096)
    try:
        parsed = None
        try:
            parsed = safe_native_result(tools.strict_object(bytes(r.stdout), 8192))
        except tools.HarnessFailure:
            pass
        write(q / ("native-" + tag + ".receipt.json"), {"returncode": r.returncode, "timedOut": r.timed_out,
              "overflow": r.overflow, "stderrBytes": len(r.stderr), "safeResult": parsed})
        tools.require(not r.timed_out and not r.overflow, "native_timeout_or_overflow")
        tools.require(parsed is not None, "native_result_invalid")
        tools.require(allow_failure or r.returncode == 0, "native_failed")
        return parsed
    finally:
        r.wipe()


def prepare(q):
    tools.validate_private_directory(q)
    write(q / "prepare.attempt", b"One public fixture preparation attempt.\n")
    ledger = tools.ReservationLedger(q / "ledger")
    operation_root = tools.make_child_directory(q, "operations")
    scope = {"root": str(operation_root), "slotID": str(uuid.uuid4()), "captureRunID": str(uuid.uuid4()),
             "duplicateRunID": str(uuid.uuid4()), "adoptRunIDs": [str(uuid.uuid4()) for _ in range(5)],
             "notBefore": int(time.time()) - 5}
    scope["providerKeyID"] = "fixture-key-" + scope["slotID"]
    before = source_pins()
    unit = tools.strict_object((q / "focused-tests-final.json").read_bytes(), 65536)
    tools.require(unit.get("passed") is True and type(unit.get("checks")) is int and unit["checks"] > 0,
                  "focused_test_receipt_missing")
    unit_sources = set(BASE[:6] + [HERE / "RecoveryAuthorization.swift", HERE / "RecoveryCore.swift", HERE / "RecoveryFiles.swift", HERE / "Tests.swift"])
    tools.require(unit["sourceHashes"] == hashes(sorted(unit_sources)), "focused_test_source_drift")
    old_mask = os.umask(0o077)
    try:
        cert, key = tools.create_tls_fixture(q, tools.safe_environment())
        bad_cert, _ = tools.create_tls_fixture(q, tools.safe_environment(), stem="untrusted-ca")
    finally:
        os.umask(old_mask)
    app, cdhash = build(q, "RecoveryCandidate", "com.emorapy.active054.recovery-candidate",
                        {"NSPrincipalClass": "EMORAPYDirectEntryApplication", "EMORAPYRecoveryScope": scope}, APP)
    outsider, outsider_hash = build(q, "RecoveryOutsider", "com.emorapy.active054.recovery-outsider",
        {"EMORAPYRecoveryOutsider": {"root": str(operation_root), "slotID": scope["slotID"],
         "captureRunID": scope["captureRunID"], "creatorCodeHash": cdhash,
         "issuedAt": scope["notBefore"], "expiresAt": scope["notBefore"] + 3600}}, OUTSIDER)
    tools.require(outsider_hash != cdhash, "outsider_identity_not_distinct")
    binary = app / "Contents/MacOS/RecoveryCandidate"
    identity = native(binary, ["--identity"], q, ledger, "identity")
    tools.require(identity.get("codeHash") == cdhash, "identity_mismatch")
    tools.require(source_pins() == before, "source_drift_during_build")
    freeze = {"scope": scope, "app": str(app), "outsider": str(outsider), "codeHash": cdhash,
              "outsiderCodeHash": outsider_hash, "identity": identity, "sourceHashes": before,
              "bundleHashes": tools.bundle_file_hashes(app), "outsiderHashes": tools.bundle_file_hashes(outsider),
              "cert": str(cert), "key": str(key), "badCert": str(bad_cert), "actualBinding": None,
              "state": "frozen-before-capture"}
    write(q / "freeze.json", freeze)
    return {"state": "frozen-before-capture", "codeHash": cdhash, "actualBinding": None}


def verify_freeze(q):
    freeze = tools.strict_object((q / "freeze.json").read_bytes(), 131072)
    tools.require(freeze["actualBinding"] is None and source_pins() == freeze["sourceHashes"], "source_freeze_drift")
    for field, pins in [("app", "bundleHashes"), ("outsider", "outsiderHashes")]:
        app = Path(freeze[field])
        tools.require(tools.bundle_file_hashes(app) == freeze[pins], "bundle_freeze_drift")
        command(["/usr/bin/codesign", "--verify", "--strict", str(app)], q, 20)
    tools.require(int(time.time()) + 300 < freeze["scope"]["notBefore"] + 3600, "scope_expired")
    return freeze


class Fixture(http.server.ThreadingHTTPServer):
    daemon_threads = True
    def __init__(self, q, freeze, ledger):
        self.case = "none"
        self.observed = []
        self.lock = threading.Lock()
        self.ledger = ledger
        self.uncertain = False
        self.slot = freeze["scope"]["slotID"]
        super().__init__(("127.0.0.1", 0), Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(freeze["cert"], freeze["key"])
        self.socket = context.wrap_socket(self.socket, server_side=True)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        server = self.server
        with server.lock:
            if len(server.observed) >= min(32, server.ledger.counts()["origin"]):
                server.uncertain = True
                self.close_connection = True
                return
            length = self.headers.get("Content-Length", "")
            valid = self.path == "/graphql/v2" and length.isdecimal() and 0 < int(length) <= 16384
            valid = valid and self.headers.get("Authorization") == "Bearer ACTIVE054_PUBLIC_AUTH"
            body = tools.strict_object(self.rfile.read(int(length)), 16384) if valid else {}
            expected = {"actor": tools.actor_request(), "target": tools.target_request(), "upsert": tools.upsert_request(server.slot)}
            stage = next((k for k, v in expected.items() if v == body), "invalid")
            server.observed.append({"case": server.case, "stage": stage, "valid": bool(valid and stage != "invalid")})
            if stage == "invalid" or not valid:
                self.close_connection = True
                return
            if stage == "actor":
                reply = {"data": {"me": {"id": tools.ACTOR_ID if server.case != "wrongActor" else str(uuid.uuid4())}}}
            elif stage == "target":
                reply = tools.strict_object(tools.target_response(), 4096)
                if server.case == "wrongTarget":
                    reply["data"]["environment"]["canAccess"] = False
            elif server.case == "unknown":
                self.close_connection = True
                return
            else:
                reply = {"data": {"variableUpsert": True}}
        data = tools.canonical_json(reply)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def operation(q, f, run, action, endpoint, bad_ca=False):
    scope = f["scope"]
    d = tools.make_child_directory(Path(scope["root"]), "op-" + run)
    now = int(time.time())
    ca_bytes = Path(f["badCert"] if bad_ca else f["cert"]).read_bytes()
    write(d / "fixture-ca.pem", ca_bytes)
    e = {"version": 1, "mode": "fixture", "action": action, "runID": run,
         "captureRunID": scope["captureRunID"], "slotID": scope["slotID"], "providerKeyID": scope["providerKeyID"],
         "codeHash": f["codeHash"], "issuedAt": now, "expiresAt": now + 300, "endpoint": endpoint,
         "caSHA256": hashlib.sha256(ca_bytes).hexdigest(), "curlSHA256": f["identity"]["curlSHA256"],
         "curlCodeHash": f["identity"]["curlCodeHash"], "receiptSHA256": "", "proofSHA256": "",
         "actorID": tools.ACTOR_ID, "projectID": tools.PROJECT_ID, "environmentID": tools.ENVIRONMENT_ID,
         "serviceID": tools.SERVICE_ID, "variable": "OPENAI_API_KEY"}
    if action == "adopt":
        for field, name in [("receiptSHA256", "capture.receipt.json"), ("proofSHA256", "capture.proof.json")]:
            e[field] = hashlib.sha256((Path(scope["root"]) / name).read_bytes()).hexdigest()
        write(d / "synthetic-auth.json", {"user": {"accessToken": "ACTIVE054_PUBLIC_AUTH", "tokenExpiresAt": now + 1800,
                                                   "refreshToken": "PUBLIC_REFRESH_UNUSED", "token": "PUBLIC_LEGACY_UNUSED"}})
    write(d / "operation.json", e)
    return d / "operation.json"


def validate_case(name, result, observed, directory):
    expected = {"happy": ("fixtureAccepted", 3, 1), "wrongActor": ("preflightDenied", 1, 0),
                "wrongTarget": ("preflightDenied", 2, 0), "unknown": ("deliveryUnknown", 3, 1), "badCA": ("deliveryUnknown", 1, 0)}
    phase, children, reads = expected[name]
    tools.require(result.get("outcome") == phase and result.get("curlChildren") == children
                  and result.get("transportAttempts") == children and result.get("authDataReads") == 1
                  and result.get("dataAttempts") == reads and result.get("dataReturns") == reads
                  and result.get("attributeQueries") == reads, "native_case_mismatch_" + name)
    stages = ["actor", "target", "upsert"][:children]
    tools.require([o["stage"] for o in observed] == ([] if name == "badCA" else stages)
                  and all(o["valid"] for o in observed), "origin_mismatch_" + name)
    tools.require(sorted(p.name for p in directory.glob("child-*.attempt")) == sorted("child-" + s + ".attempt" for s in stages),
                  "child_claim_mismatch_" + name)


def execute(q):
    f = verify_freeze(q)
    write(q / "execute.attempt", b"One frozen fixture execution attempt.\n")
    ledger = tools.ReservationLedger(q / "ledger")
    binary = Path(f["app"]) / "Contents/MacOS/RecoveryCandidate"
    results, summary = {}, {"state": "in-progress", "ProductionAdopted": False, "actualCredentialReads": 0, "paidAI": 0}
    server = None
    try:
        for flag in ["--actual-capture", "--actual-adopt"]:
            r = native(binary, [flag, "/forbidden/no-descriptor.json"], q, ledger, flag[2:], allow_failure=True)
            tools.require(r.get("outcome") == "blocked" and all(r.get(k) == 0 for k in (
                "authDataReads", "addAttempts", "dataAttempts", "dataReturns", "attributeQueries",
                "authAttempts", "valueAttempts", "transportAttempts", "curlChildren")), "actual_gate_failed")
            results[flag] = r
        ledger.reserve("listener", "fixture")
        server = Fixture(q, f, ledger)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        endpoint = "https://127.0.0.1:" + str(server.server_port) + "/graphql/v2"
        path = operation(q, f, f["scope"]["captureRunID"], "capture", endpoint)
        ledger.reserve("add", "capture"); ledger.reserve("data", "capture-compare")
        print(json.dumps({"state": "native-ui-ready", "slotID": f["scope"]["slotID"], "app": f["app"]}), flush=True)
        result = native(binary, ["--fixture-capture", str(path)], q, ledger, "capture", timeout=305)
        results["capture"] = result
        tools.require(result.get("outcome") == "saved" and result.get("secureInputObserved") is True
                      and result.get("addAttempts") == 1 and result.get("dataAttempts") == 1
                      and result.get("dataReturns") == 1, "capture_unqualified")
        path = operation(q, f, f["scope"]["duplicateRunID"], "duplicate", endpoint)
        ledger.reserve("add", "duplicate")
        results["duplicate"] = native(binary, ["--fixture-duplicate", str(path)], q, ledger, "duplicate", allow_failure=True)
        tools.require(results["duplicate"].get("outcome") == "duplicate" and results["duplicate"].get("dataAttempts") == 0
                      and results["duplicate"].get("addAttempts") == 1 and results["duplicate"].get("dataReturns") == 0, "duplicate_read_or_failure")
        expected = {"happy": ("fixtureAccepted", 3, 1), "wrongActor": ("preflightDenied", 1, 0),
                    "wrongTarget": ("preflightDenied", 2, 0), "unknown": ("deliveryUnknown", 3, 1), "badCA": ("deliveryUnknown", 1, 0)}
        for name, run in zip(expected, f["scope"]["adoptRunIDs"]):
            server.case = name
            path = operation(q, f, run, "adopt", endpoint, bad_ca=name == "badCA")
            for n in range(3):
                ledger.reserve("curl", name + "-potential-" + str(n))
                ledger.reserve("origin", name + "-potential-" + str(n))
            if name in ["happy", "unknown"]:
                ledger.reserve("attributes", name); ledger.reserve("data", name)
            r = native(binary, ["--fixture-adopt", str(path)], q, ledger, name, allow_failure=True)
            results[name] = r
            observed = [o for o in server.observed if o["case"] == name]
            validate_case(name, r, observed, path.parent)
            if name == "happy":
                results["replay"] = native(binary, ["--fixture-adopt", str(path)], q, ledger, "replay", allow_failure=True)
                tools.require(results["replay"].get("outcome") == "blocked" and results["replay"].get("authDataReads") == 0, "replay_failed")
        receipt = Path(f["scope"]["root"]) / "capture.receipt.json"
        outsider = Path(f["outsider"]) / "Contents/MacOS/RecoveryOutsider"
        ledger.reserve("attributes", "outsider"); ledger.reserve("data", "outsider")
        r = native(outsider, ["--receipt", str(receipt), "--sha256", hashlib.sha256(receipt.read_bytes()).hexdigest()],
                   q, ledger, "outsider", allow_failure=True)
        results["outsider"] = r
        tools.require(r.get("outcome") == "denied" and r.get("attributeQueries") == 1
                      and r.get("dataAttempts") == 1 and r.get("dataReturns") == 0, "outsider_not_denied")
        tools.require(not server.uncertain and len(server.observed) == 9, "origin_accounting_incomplete")
        totals = {k: sum(r.get(k, 0) for r in results.values()) for k in (
            "addAttempts", "dataAttempts", "dataReturns", "attributeQueries", "curlChildren", "authDataReads")}
        tools.require(totals == {"addAttempts": 2, "dataAttempts": 4, "dataReturns": 3,
                                 "attributeQueries": 3, "curlChildren": 10, "authDataReads": 5}, "aggregate_count_mismatch")
        summary["nativeReportedTotals"] = totals
        summary["state"] = "synthetic-qualified"
    except BaseException:
        summary["state"] = "blocked"
        raise
    finally:
        if server is not None:
            server.shutdown(); server.server_close()
        summary["results"] = results
        summary["originObservations"] = server.observed if server else []
        summary["accountingUncertain"] = bool(server and server.uncertain) or summary["state"] != "synthetic-qualified"
        summary["reserved"] = ledger.counts()
        summary["scopeClosed"] = True
        summary["itemsMayExist"] = True
        summary["cleanupPerformed"] = False
        write(q / "result.json", summary)
    return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["prepare", "execute"])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    q = tools.validate_private_directory(args.output)
    try:
        result = prepare(q) if args.mode == "prepare" else execute(q)
        print(json.dumps(result, sort_keys=True))
        return 0
    except Exception as error:
        # All inputs here are public, but raw tool streams are still not reports.
        label = error.code if isinstance(error, tools.HarnessFailure) else "unexpected_control_error"
        print(json.dumps({"state": "blocked", "reason": label, "rawErrorSuppressed": True}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
