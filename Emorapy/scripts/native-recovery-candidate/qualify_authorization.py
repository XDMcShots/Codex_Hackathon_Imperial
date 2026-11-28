#!/usr/bin/env python3
"""Frozen, one-use public qualification of the actual-shaped authorization UI.

Never reads actual auth or existing Keychain items. Retains every new artifact.
"""
import argparse
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import threading
import time
import uuid

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("recovery_authorization_tools", HERE / "qualify.py")
h = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = h
spec.loader.exec_module(h)
tools = h.tools
LIMITS = {"helper": 18, "curl": 3, "origin": 3, "listener": 1, "add": 1, "data": 2, "attributes": 1}
tools.MAXIMUMS = LIMITS


def digest(data):
    return hashlib.sha256(data).hexdigest()


def announce(case, stage, frozen):
    print(json.dumps({"state": "native-ui-ready", "case": case, "stage": stage,
                      "app": frozen["app"], "slotID": frozen["scope"]["slotID"]}), flush=True)


def prepare(q):
    tools.validate_private_directory(q)
    h.write(q / "prepare.attempt", b"One synthetic authorization preparation.\n")
    registration = tools.strict_object((q / "registration.json").read_bytes(), 16384)
    tools.require(registration.get("maximums") == LIMITS and registration.get("actualBinding") is None,
                  "registration_mismatch")
    unit = tools.strict_object((q / "module-tests.json").read_bytes(), 131072)
    before = h.source_pins()
    tools.require(unit.get("passed") is True and unit.get("sourceHashes") == before, "module_tests_stale")
    ledger = tools.ReservationLedger(q / "ledger")
    old_mask = os.umask(0o077)
    try:
        cert, key = tools.create_tls_fixture(q, tools.safe_environment())
    finally:
        os.umask(old_mask)
    cases = {}
    for name in ["happy", "cancel", "expiry"]:
        directory = tools.make_child_directory(q, "case-" + name)
        root = tools.make_child_directory(directory, "operations")
        now = int(time.time())
        intent = {"version": 1, "root": str(root), "slotID": str(uuid.uuid4()),
                  "rootDevice": root.stat().st_dev, "rootInode": root.stat().st_ino,
                  "captureRunID": str(uuid.uuid4()), "adoptRunID": str(uuid.uuid4()),
                  "creationIntentID": str(uuid.uuid4()), "ownerID": "user-PublicFixtureOwner01",
                  "organizationID": "org-9x4uYfvvTLaXREgLZMk9E5yc",
                  "providerProjectID": "proj_X1ft95CmDefkPHYJysDWBKBg", "grantedAt": now - 5,
                  "captureDeadline": now + 1795, "overallDeadline": now + 3595}
        app, code_hash = h.build(directory, "RecoveryCandidate", "com.emorapy.active054.recovery-candidate." + intent["slotID"],
            {"NSPrincipalClass": "EMORAPYDirectEntryApplication", "EMORAPYRecoveryAuthorization": intent}, h.APP)
        binary = app / "Contents/MacOS/RecoveryCandidate"
        identity = h.native(binary, ["--identity"], q, ledger, name + "-identity")
        tools.require(identity.get("codeHash") == code_hash, "identity_mismatch")
        cases[name] = {"scope": intent, "app": str(app), "codeHash": code_hash, "identity": identity,
                       "bundleHashes": tools.bundle_file_hashes(app)}
    tools.require(before == h.source_pins(), "source_drift")
    freeze = {"cases": cases, "sourceHashes": before, "cert": str(cert), "key": str(key),
              "actualBinding": None, "maximums": LIMITS}
    h.write(q / "freeze.json", freeze)
    return {"state": "frozen-before-public-ID-binding", "actualBinding": None,
            "codeHashes": {k: v["codeHash"] for k, v in cases.items()}}


def verify(q):
    f = tools.strict_object((q / "freeze.json").read_bytes(), 131072)
    tools.require(f["actualBinding"] is None and f["maximums"] == LIMITS and h.source_pins() == f["sourceHashes"], "source_freeze_drift")
    for case in f["cases"].values():
        app = Path(case["app"])
        tools.require(tools.bundle_file_hashes(app) == case["bundleHashes"], "bundle_drift")
        h.command(["/usr/bin/codesign", "--verify", "--strict", str(app)], q, 20)
        tools.require(int(time.time()) + 330 < case["scope"]["captureDeadline"], "scope_expired")
    return f


def synthetic_unresolved_capture(case):
    """Public metadata only: cancellation cases must never resolve this dummy ref."""
    i = case["scope"]
    root = Path(i["root"])
    now = int(time.time())
    binding = {"version": 1, "creationIntentID": i["creationIntentID"],
               "intentDigest": digest(tools.canonical_json(i)), "codeHash": case["codeHash"],
               "providerKeyID": "key_PublicCancellationFixture01", "boundAt": now, "operatorAttested": True}
    h.write(root / "provider-binding.json", binding)
    h.write(root / "bind.completion.json", {"version": 1, "mode": "fixture", "creationIntentID": i["creationIntentID"],
        "bindingSHA256": digest((root / "provider-binding.json").read_bytes()), "codeHash": case["codeHash"],
        "confirmedAt": now, "rootDevice": i["rootDevice"], "rootInode": i["rootInode"]})
    h.write(root / "bind.lifetime-attempt", b"One stage attempt consumed; no credentials.\n")
    h.write(root / "capture.lifetime-attempt", b"Public unresolved-reference fixture; no item created.\n")
    receipt = {"version": 1, "mode": "fixture", "captureRunID": i["captureRunID"], "slotID": i["slotID"],
               "providerKeyID": binding["providerKeyID"], "codeHash": case["codeHash"], "savedAt": now,
               "persistentReference": base64.b64encode(b"PUBLIC_NONEXISTENT_REFERENCE").decode()}
    h.write(root / "capture.receipt.json", receipt)
    proof = {"mode": "fixture", "outcome": "saved", "secureInputObserved": True, "issuedAt": now,
             "expiresAt": now + 300, "receiptSHA256": digest((root / "capture.receipt.json").read_bytes())}
    h.write(root / "capture.proof.json", proof)
    h.write(root / "capture.completion.json", {"version": 1, "captureRunID": i["captureRunID"],
        "codeHash": case["codeHash"], "bindingSHA256": digest((root / "provider-binding.json").read_bytes()),
        "receiptSHA256": digest((root / "capture.receipt.json").read_bytes()),
        "proofSHA256": digest((root / "capture.proof.json").read_bytes()), "completedAt": now})


def operation(q, freeze, case, action, endpoint, duration=300, startup=None):
    i = case["scope"]
    root = Path(i["root"])
    binding = tools.strict_object((root / "provider-binding.json").read_bytes(), 16384)
    run = i["captureRunID"] if action == "capture" else i["adoptRunID"]
    # Assemble the existing strict envelope with the new immutable selectors;
    # write once rather than rewriting an old descriptor after publication.
    directory = tools.make_child_directory(root, "op-" + run)
    ca = Path(freeze["cert"]).read_bytes()
    h.write(directory / "fixture-ca.pem", ca)
    now = int(time.time())
    obj = {"version": 1, "mode": "fixture", "action": action, "runID": run,
        "captureRunID": i["captureRunID"], "slotID": i["slotID"], "providerKeyID": binding["providerKeyID"],
        "codeHash": case["codeHash"], "issuedAt": now, "expiresAt": now + duration, "endpoint": endpoint,
        "startupNonce": startup["startupNonce"] if startup else "",
        "caSHA256": digest(ca), "curlSHA256": case["identity"]["curlSHA256"],
        "curlCodeHash": case["identity"]["curlCodeHash"], "receiptSHA256": "", "proofSHA256": "",
        "completionSHA256": "", "bindingSHA256": digest((root / "provider-binding.json").read_bytes()),
        "actorID": tools.ACTOR_ID, "projectID": tools.PROJECT_ID, "environmentID": tools.ENVIRONMENT_ID,
        "serviceID": tools.SERVICE_ID, "variable": "OPENAI_API_KEY"}
    if action == "adopt":
        for field, filename in [("receiptSHA256", "capture.receipt.json"), ("proofSHA256", "capture.proof.json"),
                                ("completionSHA256", "capture.completion.json")]:
            obj[field] = digest((root / filename).read_bytes())
        h.write(directory / "synthetic-auth.json", {"user": {"accessToken": "ACTIVE054_PUBLIC_AUTH", "tokenExpiresAt": now + 1800}})
    h.write(directory / "operation.json", obj)
    if startup:
        h.write(directory / "operation.json.issued", {"version": 1, "mode": "fixture", "action": action,
            "runID": run, "slotID": i["slotID"], "codeHash": case["codeHash"], "startupNonce": startup["startupNonce"],
            "startedSHA256": startup["startedSHA256"], "operationSHA256": digest((directory / "operation.json").read_bytes()),
            "issuedAt": now})
        h.write(directory / "operation.json.issued.done", b"First descriptor issuance complete.\n")
    return directory / "operation.json"


def zero(result):
    tools.require(all(type(result.get(k)) is int and result[k] == 0 for k in ["addAttempts", "dataAttempts", "dataReturns", "attributeQueries", "persistentReferenceResolutions", "backendChecks",
                  "authDataReads", "curlChildren", "authAttempts", "valueAttempts", "transportAttempts"]), "nonzero_or_missing_denial_counter")
    tools.require(result.get("ProductionAdopted") is False and result.get("writeEligibilityVerified") is False, "claim_overreach")


def gui(q, case, action, ledger, timeout=900, on_start=None):
    """Publish one fixed public marker; Computer Control launches the signed app."""
    i = case["scope"]
    root = Path(i["root"])
    ledger.reserve("helper", "gui-" + action + "-" + i["slotID"])
    h.write(root / ("launch-" + action + ".json"), {"version": 1, "mode": "fixture", "action": action,
        "runID": i["adoptRunID"] if action == "adopt" else i["captureRunID"],
        "slotID": i["slotID"], "codeHash": case["codeHash"]})
    announce(i["slotID"], action, case)
    path = root / ("gui-" + action + ".result.json")
    wall_end = i.get("overallDeadline" if action == "adopt" else "captureDeadline", int(time.time()) + timeout)
    completion = root / "capture.completion.json"
    if action == "adopt" and completion.exists():
        captured = tools.strict_object(completion.read_bytes(), 16384).get("completedAt")
        tools.require(type(captured) is int, "capture_clock_invalid")
        wall_end = min(wall_end, captured + 1800)
    remaining = min(timeout, max(0, wall_end - time.time()))
    deadline = time.monotonic() + remaining
    started = root / ("started-" + action + ".json")
    while time.monotonic() < deadline:
        if on_start is not None and started.with_suffix(started.suffix + ".done").exists():
            fingerprint = tools.file_fingerprint(started)
            started_bytes = started.read_bytes()
            metadata = tools.strict_object(started_bytes, 8192)
            expected = {"version": 1, "mode": "fixture", "action": action,
                "runID": i["adoptRunID"] if action == "adopt" else i["captureRunID"],
                "slotID": i["slotID"], "codeHash": case["codeHash"]}
            tools.require(set(metadata) == set(expected) | {"startedAt", "startupNonce"}
                and all(metadata.get(k) == v for k, v in expected.items())
                and type(metadata.get("startedAt")) is int and abs(metadata["startedAt"] - int(time.time())) <= 5
                and tools.valid_uuid(metadata.get("startupNonce"))
                and tools.file_fingerprint(started) == fingerprint, "gui_startup_identity")
            metadata["startedSHA256"] = digest(started_bytes)
            on_start(metadata); on_start = None
        if path.with_suffix(path.suffix + ".done").exists():
            pin = tools.file_fingerprint(path)
            data = path.read_bytes()
            tools.require(tools.file_fingerprint(path) == pin, "gui_receipt_drift")
            result = h.safe_native_result(tools.strict_object(data, 8192))
            h.write(q / ("gui-" + i["slotID"] + "-" + action + ".receipt.json"), result)
            tools.require(result.get("mode") == "fixture" and result.get("action") == action, "gui_result_identity")
            return result
        time.sleep(0.1)
    h.write(q / ("gui-" + i["slotID"] + "-" + action + ".unknown.json"), {"state": "receipt-missing", "noRetry": True})
    raise tools.HarnessFailure("gui_receipt_missing")


def execute(q):
    f = verify(q)
    h.write(q / "execute.attempt", b"One public authorization qualification; no retries.\n")
    ledger = tools.ReservationLedger(q / "ledger")
    results = {}; server = None
    try:
        happy = f["cases"]["happy"]
        binary = Path(happy["app"]) / "Contents/MacOS/RecoveryCandidate"
        for flag in ["--actual-bind", "--actual-capture", "--actual-adopt"]:
            result = h.native(binary, [flag, "/absent/forbidden-auth/operation.json"], q, ledger, flag[2:], allow_failure=True)
            zero(result); tools.require(result.get("mode") == "actual" and result.get("outcome") == "blocked", "actual_not_blocked")
        result = gui(q, happy, "bind", ledger)
        zero(result); tools.require(result.get("outcome") == "bound", "binding_failed"); results["binding"] = result
        replay = h.native(binary, ["--fixture-bind", happy["scope"]["root"]], q, ledger, "bind-replay", allow_failure=True)
        zero(replay); tools.require(replay.get("outcome") == "blocked", "bind_replay"); results["bindReplay"] = replay
        ledger.reserve("listener", "single-loopback")
        server = h.Fixture(q, {**f, "scope": happy["scope"]}, ledger)
        server.case = "happy"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        endpoint = "https://127.0.0.1:" + str(server.server_port) + "/graphql/v2"
        ledger.reserve("add", "capture"); ledger.reserve("data", "capture-compare")
        result = gui(q, happy, "capture", ledger, on_start=lambda ack: operation(q, f, happy, "capture", endpoint, startup=ack))
        tools.require(result.get("outcome") == "saved" and result.get("secureInputObserved") is True
                      and result.get("addAttempts") == 1 and result.get("dataAttempts") == 1
                      and result.get("dataReturns") == 1 and result.get("receiptWritten") is True
                      and result.get("proofWritten") is True, "capture_failed"); results["capture"] = result
        adopt = Path(happy["scope"]["root"]) / ("op-" + happy["scope"]["adoptRunID"]) / "operation.json"
        ledger.reserve("data", "adopt"); ledger.reserve("attributes", "adopt")
        for stage in ["actor", "target", "upsert"]:
            ledger.reserve("curl", stage); ledger.reserve("origin", stage)
        result = gui(q, happy, "adopt", ledger, on_start=lambda ack: operation(q, f, happy, "adopt", endpoint, startup=ack))
        h.validate_case("happy", result, server.observed, adopt.parent)
        tools.require(result.get("persistentReferenceResolutions") == 1 and result.get("backendChecks") == 1, "reference_accounting")
        results["adopt"] = result
        replay = h.native(binary, ["--fixture-adopt", str(adopt)], q, ledger, "adopt-replay", allow_failure=True)
        zero(replay); tools.require(replay.get("outcome") == "blocked", "adopt_replay"); results["adoptReplay"] = replay
        for name in ["cancel", "expiry"]:
            case = f["cases"][name]
            synthetic_unresolved_capture(case)
            result = gui(q, case, "adopt", ledger, on_start=lambda ack: operation(q, f, case, "adopt", endpoint,
                duration=300 if name == "cancel" else 3, startup=ack))
            zero(result); tools.require(result.get("outcome") == ("cancelled" if name == "cancel" else "expired"), "cancel_or_expiry_failed")
            tools.require((Path(case["scope"]["root"]) / "adopt.lifetime-attempt").is_file(), "cancellation_did_not_consume_lifetime")
            results[name] = result
        tools.require(len(server.observed) == 3 and not server.uncertain, "origin_accounting")
        tools.require(h.source_pins() == f["sourceHashes"], "source_drift_after_capture")
        for case in f["cases"].values():
            tools.require(tools.bundle_file_hashes(Path(case["app"])) == case["bundleHashes"], "bundle_drift_after_capture")
        h.write(q / "result.json", {"state": "synthetic-qualified", "actualBinding": None, "results": results,
            "reserved": ledger.counts(), "observedOrigin": server.observed, "maximums": LIMITS})
        return {"state": "synthetic-qualified", "reserved": ledger.counts(), "actualBinding": None}
    except BaseException:
        h.write(q / "failure.json", {"state": "closed-failed", "results": results, "reserved": ledger.counts(),
            "observedOrigin": server.observed if server else [], "actualBinding": None})
        raise
    finally:
        if server:
            server.shutdown(); server.server_close()
        h.write(q / "closed.json", {"state": "closed", "actualBinding": None, "reserved": ledger.counts()})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["prepare", "execute"])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    q = tools.validate_private_directory(args.output)
    result = prepare(q) if args.stage == "prepare" else execute(q)
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
