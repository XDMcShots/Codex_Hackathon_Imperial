"""Injected tests for the actual-shaped public authorization qualification harness.

Every fixture is public synthetic metadata under the task's private Q directory.
These tests never invoke native binaries, network sockets, Keychain or auth files.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
import uuid
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = Path(__file__).with_name("qualify_authorization.py")
ARTIFACT_ROOT = Path(tempfile.mkdtemp(prefix="active054-authorization-harness-",
    dir=str(Path(tempfile.gettempdir()).resolve())))
spec = importlib.util.spec_from_file_location("authorization_qualification_under_test", SCRIPT)
qualification = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = qualification
spec.loader.exec_module(qualification)
tools = qualification.tools


COUNTERS = (
    "addAttempts",
    "dataAttempts",
    "dataReturns",
    "attributeQueries",
    "persistentReferenceResolutions",
    "backendChecks",
    "authDataReads",
    "curlChildren",
    "authAttempts",
    "valueAttempts",
    "transportAttempts",
)


def ensure_private_directory(path: Path) -> Path:
    if not path.exists():
        os.mkdir(path, 0o700)
        os.chmod(path, 0o700)
    metadata = path.stat()
    if path != path.resolve() or not path.is_dir() or metadata.st_uid != os.getuid() or metadata.st_mode & 0o777 != 0o700:
        raise RuntimeError("test artifact directory must be canonical, private, and user-owned")
    return path


def new_private_directory(parent: Path, prefix: str) -> Path:
    path = parent / (prefix + "-" + uuid.uuid4().hex)
    os.mkdir(path, 0o700)
    os.chmod(path, 0o700)
    return path


def public_zero_result():
    return {
        "mode": "fixture",
        "action": "adopt",
        "outcome": "cancelled",
        **{key: 0 for key in COUNTERS},
        "ProductionAdopted": False,
        "writeEligibilityVerified": False,
    }


class RecordingLedger:
    def __init__(self):
        self.reservations = []

    def reserve(self, category, name):
        self.reservations.append((category, name))


def public_gui_result(case, action):
    return {
        "mode": "fixture",
        "action": action,
        "outcome": "cancelled",
        **{key: 0 for key in COUNTERS},
        "ProductionAdopted": False,
        "writeEligibilityVerified": False,
        "secureInputObserved": False,
        "codeHash": case["codeHash"],
    }


class AuthorizationHarnessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.artifacts = ensure_private_directory(ARTIFACT_ROOT)

    def private_case(self, name: str) -> Path:
        return new_private_directory(self.artifacts, name)

    def write_public_json(self, path: Path, value):
        return tools.write_exclusive(path, tools.canonical_json(value))

    def prepare_inputs(self, q: Path, registration, unit_receipt=None):
        self.write_public_json(q / "registration.json", registration)
        if unit_receipt is not None:
            self.write_public_json(q / "module-tests.json", unit_receipt)

    def assert_prepare_stops_before_build(self, q: Path, source_hashes):
        build = patch.object(qualification.h, "build")
        native = patch.object(qualification.h, "native")
        tls = patch.object(tools, "create_tls_fixture")
        pins = patch.object(qualification.h, "source_pins", return_value=source_hashes)
        with build as mocked_build, native as mocked_native, tls as mocked_tls, pins:
            with self.assertRaises(tools.HarnessFailure):
                qualification.prepare(q)
        mocked_build.assert_not_called()
        mocked_native.assert_not_called()
        mocked_tls.assert_not_called()
        self.assertTrue((q / "prepare.attempt").is_file(), "the failed preparation remains claimed")

    def test_registration_mismatch_stops_before_source_read_or_external_build_steps(self):
        q = self.private_case("bad-registration")
        registration = {"maximums": dict(qualification.LIMITS), "actualBinding": True}
        self.prepare_inputs(q, registration)
        build = patch.object(qualification.h, "build")
        native = patch.object(qualification.h, "native")
        tls = patch.object(tools, "create_tls_fixture")
        pins = patch.object(qualification.h, "source_pins")
        with build as mocked_build, native as mocked_native, tls as mocked_tls, pins as mocked_pins:
            with self.assertRaises(tools.HarnessFailure) as error:
                qualification.prepare(q)
        self.assertEqual(error.exception.code, "registration_mismatch")
        mocked_pins.assert_not_called()
        mocked_build.assert_not_called()
        mocked_native.assert_not_called()
        mocked_tls.assert_not_called()
        self.assertTrue((q / "prepare.attempt").is_file())

    def test_wrong_registered_budget_stops_before_source_receipt_tls_or_build(self):
        q = self.private_case("bad-budget")
        budget = dict(qualification.LIMITS)
        budget["curl"] += 1
        self.prepare_inputs(q, {"maximums": budget, "actualBinding": None})
        self.assert_prepare_stops_before_build(q, {"source.swift": "a" * 64})

    def test_stale_module_receipt_stops_before_tls_build_or_native_identity(self):
        q = self.private_case("stale-module-receipt")
        expected_sources = {"scripts/native-recovery-candidate/RecoveryAuthorization.swift": "a" * 64}
        self.prepare_inputs(q, {"maximums": dict(qualification.LIMITS), "actualBinding": None}, {
            "passed": True,
            "sourceHashes": {"scripts/native-recovery-candidate/RecoveryAuthorization.swift": "b" * 64},
        })
        build = patch.object(qualification.h, "build")
        native = patch.object(qualification.h, "native")
        tls = patch.object(tools, "create_tls_fixture")
        pins = patch.object(qualification.h, "source_pins", return_value=expected_sources)
        with build as mocked_build, native as mocked_native, tls as mocked_tls, pins:
            with self.assertRaises(tools.HarnessFailure) as error:
                qualification.prepare(q)
        self.assertEqual(error.exception.code, "module_tests_stale")
        mocked_build.assert_not_called()
        mocked_native.assert_not_called()
        mocked_tls.assert_not_called()
        self.assertTrue((q / "prepare.attempt").is_file())

    def test_zero_accepts_complete_public_denial_counters(self):
        self.assertIsNone(qualification.zero(public_zero_result()))

    def test_zero_rejects_each_missing_or_nonzero_counter(self):
        for key in COUNTERS:
            with self.subTest(missing=key):
                result = public_zero_result()
                result.pop(key)
                with self.assertRaises(tools.HarnessFailure):
                    qualification.zero(result)
            with self.subTest(nonzero=key):
                result = public_zero_result()
                result[key] = 1
                with self.assertRaises(tools.HarnessFailure):
                    qualification.zero(result)

    def test_zero_rejects_true_or_numeric_substitutes_for_false_claims(self):
        for key in ("ProductionAdopted", "writeEligibilityVerified"):
            for value in (True, 0, 1, None):
                with self.subTest(claim=key, value=value):
                    result = public_zero_result()
                    result[key] = value
                    with self.assertRaises(tools.HarnessFailure):
                        qualification.zero(result)

    def test_native_result_parser_rejects_boolean_counters_and_unknown_metadata(self):
        safe = public_zero_result()
        self.assertEqual(qualification.h.safe_native_result(safe), safe)
        boolean_count = dict(safe)
        boolean_count["persistentReferenceResolutions"] = False
        with self.assertRaises(tools.HarnessFailure):
            qualification.h.safe_native_result(boolean_count)
        for unsafe_key in ("value", "accessToken", "credential", "rawOutput"):
            unsafe = dict(safe)
            unsafe[unsafe_key] = "PUBLIC_UNSAFE_METADATA_MARKER"
            with self.subTest(field=unsafe_key), self.assertRaises(tools.HarnessFailure):
                qualification.h.safe_native_result(unsafe)

    def test_adopt_operation_binds_exact_public_receipt_proof_completion_and_binding_digests(self):
        q = self.private_case("operation-digests")
        root = new_private_directory(q, "operations")
        scope = {
            "root": str(root),
            "slotID": str(uuid.uuid4()),
            "captureRunID": str(uuid.uuid4()),
            "adoptRunID": str(uuid.uuid4()),
            "creationIntentID": str(uuid.uuid4()),
        }
        binding = {
            "version": 1,
            "creationIntentID": scope["creationIntentID"],
            "intentDigest": "a" * 64,
            "codeHash": "b" * 40,
            "providerKeyID": "key_PublicFixtureID01",
            "boundAt": 2_000_000_000,
            "operatorAttested": True,
        }
        self.write_public_json(root / "provider-binding.json", binding)
        self.write_public_json(root / "capture.receipt.json", {"mode": "fixture", "public": "receipt"})
        self.write_public_json(root / "capture.proof.json", {"mode": "fixture", "public": "proof"})
        self.write_public_json(root / "capture.completion.json", {"mode": "fixture", "public": "completion"})
        cert_path = q / "public-fixture-ca.pem"
        tools.write_exclusive(cert_path, b"PUBLIC TEST CA BYTES ONLY\n")
        case = {
            "scope": scope,
            "codeHash": "c" * 40,
            "identity": {"curlSHA256": "d" * 64, "curlCodeHash": "e" * 40},
        }
        operation_path = qualification.operation(q, {"cert": str(cert_path)}, case, "adopt",
            "https://127.0.0.1:45678/graphql/v2")
        descriptor_bytes = operation_path.read_bytes()
        descriptor = tools.strict_object(descriptor_bytes, 16384)
        expected_keys = {
            "version", "mode", "action", "runID", "captureRunID", "slotID", "providerKeyID", "codeHash",
            "issuedAt", "expiresAt", "startupNonce", "endpoint", "caSHA256", "curlSHA256", "curlCodeHash", "receiptSHA256",
            "proofSHA256", "completionSHA256", "bindingSHA256", "actorID", "projectID", "environmentID",
            "serviceID", "variable",
        }
        self.assertEqual(set(descriptor), expected_keys)
        self.assertEqual(descriptor["startupNonce"], "", "non-GUI descriptors remain non-authorizing fixtures")
        for field, filename in (
            ("receiptSHA256", "capture.receipt.json"),
            ("proofSHA256", "capture.proof.json"),
            ("completionSHA256", "capture.completion.json"),
            ("bindingSHA256", "provider-binding.json"),
        ):
            self.assertEqual(descriptor[field], hashlib.sha256((root / filename).read_bytes()).hexdigest())
        self.assertEqual(descriptor["providerKeyID"], binding["providerKeyID"])
        self.assertEqual(descriptor["actorID"], tools.ACTOR_ID)
        self.assertEqual(descriptor["projectID"], tools.PROJECT_ID)
        self.assertEqual(descriptor["environmentID"], tools.ENVIRONMENT_ID)
        self.assertEqual(descriptor["serviceID"], tools.SERVICE_ID)
        self.assertEqual(descriptor["variable"], "OPENAI_API_KEY")
        self.assertNotIn("value", descriptor)
        self.assertNotIn("accessToken", descriptor)
        public_auth = tools.strict_object(operation_path.parent.joinpath("synthetic-auth.json").read_bytes(), 16384)
        self.assertEqual(public_auth["user"]["accessToken"], "ACTIVE054_PUBLIC_AUTH")

        with self.assertRaises(tools.HarnessFailure):
            qualification.operation(q, {"cert": str(cert_path)}, case, "adopt",
                "https://127.0.0.1:45678/graphql/v2")
        self.assertEqual(operation_path.read_bytes(), descriptor_bytes, "existing descriptor bytes are immutable")

    def make_gui_case(self, name: str):
        q = self.private_case(name)
        root = new_private_directory(q, "operations")
        slot = str(uuid.uuid4())
        capture = str(uuid.uuid4())
        adopt = str(uuid.uuid4())
        code_hash = "a" * 40
        case = {
            "scope": {"root": str(root), "slotID": slot, "captureRunID": capture, "adoptRunID": adopt},
            "app": "/private/public-fixture/RecoveryCandidate.app",
            "codeHash": code_hash,
        }
        return q, root, case

    def test_gui_marker_is_fixed_waits_for_done_and_cannot_be_replayed(self):
        q, root, case = self.make_gui_case("gui-success")
        action = "adopt"
        marker_path = root / "launch-adopt.json"
        result_path = root / "gui-adopt.result.json"
        done_path = result_path.with_suffix(result_path.suffix + ".done")
        ledger = RecordingLedger()
        sleep_calls = []
        fingerprint_done_states = []
        real_fingerprint = tools.file_fingerprint
        result_object = public_gui_result(case, action)

        def injected_sleep(_seconds):
            sleep_calls.append(len(sleep_calls) + 1)
            if len(sleep_calls) == 1:
                tools.write_exclusive(result_path, tools.canonical_json(result_object))
            elif len(sleep_calls) == 2:
                tools.write_exclusive(done_path, b"completed-public-fixture\n")

        def fingerprint_after_done(path):
            fingerprint_done_states.append(done_path.is_file())
            return real_fingerprint(path)

        with patch.object(qualification, "announce"), \
             patch.object(qualification.time, "sleep", side_effect=injected_sleep), \
             patch.object(tools, "file_fingerprint", side_effect=fingerprint_after_done):
            result = qualification.gui(q, case, action, ledger, timeout=2)

        marker_bytes = marker_path.read_bytes()
        marker = tools.strict_object(marker_bytes, 16384)
        self.assertEqual(set(marker), {"version", "mode", "action", "runID", "slotID", "codeHash"})
        self.assertIs(type(marker["version"]), int)
        self.assertEqual(marker["version"], 1)
        self.assertEqual(marker["mode"], "fixture")
        self.assertEqual(marker["action"], action)
        self.assertEqual(marker["runID"], case["scope"]["adoptRunID"])
        self.assertEqual(marker["slotID"], case["scope"]["slotID"])
        self.assertEqual(marker["codeHash"], case["codeHash"])
        self.assertNotIn("app", marker)
        self.assertNotIn("executablePath", marker)
        self.assertEqual(result, result_object)
        self.assertEqual(sleep_calls, [1, 2])
        self.assertEqual(fingerprint_done_states, [True, True], "result is fingerprinted only after its done marker")

        with patch.object(qualification, "announce"), \
             patch.object(qualification.time, "sleep", side_effect=AssertionError("replay must stop before polling")):
            with self.assertRaises(tools.HarnessFailure):
                qualification.gui(q, case, action, ledger, timeout=2)
        self.assertEqual(marker_path.read_bytes(), marker_bytes, "marker replay cannot overwrite the published marker")

    def test_gui_rejects_result_with_wrong_mode_or_action_identity(self):
        for mismatch in ({"mode": "actual"}, {"action": "capture"}):
            with self.subTest(mismatch=mismatch):
                q, root, case = self.make_gui_case("gui-identity")
                result_path = root / "gui-adopt.result.json"
                done_path = result_path.with_suffix(result_path.suffix + ".done")
                result = public_gui_result(case, "adopt")
                result.update(mismatch)
                tools.write_exclusive(result_path, tools.canonical_json(result))
                tools.write_exclusive(done_path, b"done\n")
                with patch.object(qualification, "announce"):
                    with self.assertRaises(tools.HarnessFailure) as error:
                        qualification.gui(q, case, "adopt", RecordingLedger(), timeout=1)
                self.assertEqual(error.exception.code, "gui_result_identity")

    def test_gui_timeout_retains_unknown_record_without_zero_counter_claims(self):
        q, root, case = self.make_gui_case("gui-timeout")
        ledger = RecordingLedger()
        callback_calls = []
        with patch.object(qualification, "announce"):
            with self.assertRaises(tools.HarnessFailure) as error:
                qualification.gui(q, case, "adopt", ledger, timeout=0,
                    on_start=lambda metadata: callback_calls.append(metadata))
        self.assertEqual(error.exception.code, "gui_receipt_missing")
        self.assertEqual(callback_calls, [])
        unknown_path = q / ("gui-" + case["scope"]["slotID"] + "-adopt.unknown.json")
        unknown = tools.strict_object(unknown_path.read_bytes(), 16384)
        self.assertEqual(unknown, {"state": "receipt-missing", "noRetry": True})
        self.assertTrue((root / "launch-adopt.json").is_file())
        self.assertFalse((root / "gui-adopt.result.json").exists())
        self.assertFalse((root / "gui-adopt.result.json.done").exists())
        self.assertTrue(all(key not in unknown for key in COUNTERS), "timeout must retain unknown, not invent zero counters")

    def test_gui_valid_startup_handshake_runs_descriptor_callback_once_before_result(self):
        q, root, case = self.make_gui_case("gui-startup-good")
        action = "capture"
        case["scope"]["creationIntentID"] = str(uuid.uuid4())
        case["identity"] = {"curlSHA256": "d" * 64, "curlCodeHash": "e" * 40}
        binding = {
            "version": 1,
            "creationIntentID": case["scope"]["creationIntentID"],
            "intentDigest": "f" * 64,
            "codeHash": case["codeHash"],
            "providerKeyID": "key_PublicStartupFixture01",
            "boundAt": int(time.time()),
            "operatorAttested": True,
        }
        self.write_public_json(root / "provider-binding.json", binding)
        cert_path = q / "public-startup-ca.pem"
        tools.write_exclusive(cert_path, b"PUBLIC STARTUP TEST CA\n")

        started_path = root / "started-capture.json"
        started_done = started_path.with_suffix(started_path.suffix + ".done")
        result_path = root / "gui-capture.result.json"
        result_done = result_path.with_suffix(result_path.suffix + ".done")
        callback_calls = []
        sleep_calls = []
        fingerprint_done_states = []
        write_order = []
        real_write = tools.write_exclusive
        real_fingerprint = tools.file_fingerprint
        result_object = public_gui_result(case, action)

        def write_ordered(path, data, mode=0o600):
            if Path(path).name in ("operation.json", "operation.json.issued"):
                write_order.append(Path(path).name)
            return real_write(path, data, mode)

        def record_fingerprint(path):
            fingerprint_done_states.append(started_done.is_file() if Path(path) == started_path else result_done.is_file())
            return real_fingerprint(path)

        def injected_sleep(_seconds):
            sleep_calls.append(len(sleep_calls) + 1)
            if len(sleep_calls) == 1:
                startup = {
                    "version": 1,
                    "mode": "fixture",
                    "action": action,
                    "runID": case["scope"]["captureRunID"],
                    "slotID": case["scope"]["slotID"],
                    "codeHash": case["codeHash"],
                    "startupNonce": str(uuid.uuid4()),
                    "startedAt": int(time.time()),
                }
                started_bytes = tools.canonical_json(startup)
                tools.write_exclusive(started_path, started_bytes)
                startup_bytes[:] = [started_bytes]
            elif len(sleep_calls) == 2:
                tools.write_exclusive(started_done, b"public-startup-complete\n")
            elif len(sleep_calls) == 3:
                tools.write_exclusive(result_path, tools.canonical_json(result_object))
                tools.write_exclusive(result_done, b"public-result-complete\n")

        startup_bytes = []
        callback_records = []
        def start_operation(ack):
            callback_records.append(dict(ack))
            return qualification.operation(q, {"cert": str(cert_path)}, case, action,
                "https://127.0.0.1:45678/graphql/v2", startup=ack)

        with patch.object(qualification, "announce"), \
             patch.object(qualification.time, "sleep", side_effect=injected_sleep), \
             patch.object(tools, "write_exclusive", side_effect=write_ordered), \
             patch.object(tools, "file_fingerprint", side_effect=record_fingerprint), \
             patch.object(qualification.h, "native") as native:
            result = qualification.gui(q, case, action, RecordingLedger(), timeout=3,
                on_start=start_operation)
        native.assert_not_called()

        marker = tools.strict_object((root / "launch-capture.json").read_bytes(), 16384)
        self.assertEqual(set(marker), {"version", "mode", "action", "runID", "slotID", "codeHash"})
        self.assertEqual(marker["mode"], "fixture")
        self.assertEqual(marker["action"], "capture")
        self.assertEqual(marker["runID"], case["scope"]["captureRunID"])
        self.assertEqual(marker["slotID"], case["scope"]["slotID"])
        self.assertEqual(marker["codeHash"], case["codeHash"])
        self.assertNotIn("app", marker)
        self.assertEqual(len(callback_records), 1, "a valid startup acknowledgment invokes the descriptor callback once")
        self.assertEqual(result, result_object, "the result is accepted only after result.done")
        self.assertEqual(sleep_calls, [1, 2, 3])
        self.assertEqual(fingerprint_done_states, [True, True, True, True],
            "startup and result payloads are fingerprinted only after their done markers")
        self.assertEqual(write_order, ["operation.json", "operation.json.issued"],
            "the immutable issuance marker follows the complete descriptor write")
        ack = callback_records[0]
        self.assertEqual(set(ack), {"version", "mode", "action", "runID", "slotID", "codeHash",
                                    "startupNonce", "startedAt", "startedSHA256"})
        self.assertEqual(str(uuid.UUID(ack["startupNonce"])), ack["startupNonce"])
        self.assertEqual(ack["startedSHA256"], hashlib.sha256(startup_bytes[0]).hexdigest())
        operation_path = root / ("op-" + case["scope"]["captureRunID"]) / "operation.json"
        self.assertTrue(operation_path.is_file())
        self.assertEqual(tools.strict_object(operation_path.read_bytes(), 16384)["startupNonce"], ack["startupNonce"])
        issued_path = operation_path.with_suffix(operation_path.suffix + ".issued")
        self.assertTrue(issued_path.is_file())
        issued = tools.strict_object(issued_path.read_bytes(), 16384)
        self.assertEqual(set(issued), {"version", "mode", "action", "runID", "slotID", "codeHash",
                                      "startupNonce", "startedSHA256", "operationSHA256", "issuedAt"})
        self.assertEqual(issued["startupNonce"], ack["startupNonce"])
        self.assertEqual(issued["startedSHA256"], ack["startedSHA256"])
        self.assertEqual(issued["operationSHA256"], hashlib.sha256(operation_path.read_bytes()).hexdigest())
        self.assertGreaterEqual(issued["issuedAt"], ack["startedAt"])
        for private_file in (started_path, started_done, result_path, result_done):
            metadata = private_file.stat()
            self.assertEqual(metadata.st_uid, os.getuid())
            self.assertEqual(metadata.st_mode & 0o777, 0o600)

    def test_gui_bad_or_stale_startup_ack_blocks_callback_and_timeout_stays_unknown(self):
        for name, mutate in (
            ("wrong-run", lambda started, marker: started.update({"runID": str(uuid.uuid4())})),
            ("invalid-nonce", lambda started, marker: started.update({"startupNonce": "not-a-uuid"})),
            ("stale-clock", lambda started, marker: started.update({"startedAt": int(time.time()) - 6})),
        ):
            with self.subTest(startup=name):
                q, root, case = self.make_gui_case("gui-startup-" + name)
                action = "adopt"
                started_path = root / "started-adopt.json"
                started_done = started_path.with_suffix(started_path.suffix + ".done")
                sleep_calls = []

                def publish_bad_startup(_seconds):
                    sleep_calls.append(1)
                    marker = tools.strict_object((root / "launch-adopt.json").read_bytes(), 16384)
                    started = {
                        "version": 1,
                        "mode": "fixture",
                        "action": action,
                        "runID": marker["runID"],
                        "slotID": marker["slotID"],
                        "codeHash": marker["codeHash"],
                        "startupNonce": str(uuid.uuid4()),
                        "startedAt": int(time.time()),
                    }
                    mutate(started, marker)
                    tools.write_exclusive(started_path, tools.canonical_json(started))
                    tools.write_exclusive(started_done, b"public-startup-complete\n")

                callback_calls = []
                with patch.object(qualification, "announce"), \
                     patch.object(qualification.time, "sleep", side_effect=publish_bad_startup), \
                     patch.object(qualification.h, "native") as native:
                    with self.assertRaises(tools.HarnessFailure) as error:
                        qualification.gui(q, case, action, RecordingLedger(), timeout=3,
                            on_start=lambda ack: callback_calls.append(ack))
                self.assertEqual(error.exception.code, "gui_startup_identity")
                self.assertEqual(sleep_calls, [1])
                self.assertEqual(callback_calls, [])
                native.assert_not_called()
                self.assertFalse((root / ("op-" + case["scope"]["adoptRunID"])).exists())
                self.assertFalse((root / "gui-adopt.result.json").exists())
                self.assertFalse((root / "synthetic-auth.json").exists())

        q, root, case = self.make_gui_case("gui-startup-timeout")
        callback_calls = []
        with patch.object(qualification, "announce"), \
             patch.object(qualification.time, "sleep", side_effect=AssertionError("zero timeout must not wait")), \
             patch.object(qualification.h, "native") as native:
            with self.assertRaises(tools.HarnessFailure) as error:
                qualification.gui(q, case, "adopt", RecordingLedger(), timeout=0,
                    on_start=lambda ack: callback_calls.append(ack))
        self.assertEqual(error.exception.code, "gui_receipt_missing")
        self.assertEqual(callback_calls, [])
        native.assert_not_called()
        unknown_path = q / ("gui-" + case["scope"]["slotID"] + "-adopt.unknown.json")
        unknown = tools.strict_object(unknown_path.read_bytes(), 16384)
        self.assertEqual(unknown, {"state": "receipt-missing", "noRetry": True})
        self.assertFalse((root / "started-adopt.json").exists())
        self.assertFalse((root / ("op-" + case["scope"]["adoptRunID"])).exists())
        self.assertTrue(all(counter not in unknown for counter in COUNTERS),
            "missing startup/result receipts preserve unknown without fabricated zeros")


if __name__ == "__main__":
    ensure_private_directory(ARTIFACT_ROOT)
    unittest.main(argv=[sys.argv[0]], verbosity=2)
