"""Injected accounting tests; no native app, socket, auth or Keychain call."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("recovery_harness", Path(__file__).with_name("qualify.py"))
h = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = h
spec.loader.exec_module(h)


class Directory:
    def __init__(self, names): self.names = names
    def glob(self, _): return [Path(n) for n in self.names]


class AccountingTests(unittest.TestCase):
    def test_unexpected_value_field_is_not_metadata(self):
        with self.assertRaises(h.tools.HarnessFailure):
            h.safe_native_result({"mode": "fixture", "value": "PUBLIC_UNSAFE_FIELD"})

    def test_failure_retains_safe_process_metadata_before_raise(self):
        q = Path(tempfile.mkdtemp(prefix="active054-public-native-failure-", dir="/private/tmp"))
        captured = h.tools.ProcessCapture(2, bytearray(b'{"mode":"fixture","outcome":"blocked"}'),
                                         bytearray(b"UNTRUSTED_OS_DIAGNOSTIC"), False, False)
        with patch.object(h.tools, "run_bounded", return_value=captured):
            with self.assertRaises(h.tools.HarnessFailure):
                h.native(Path("/unused/no-execution"), [], q, Mock(), "injected-failure")
        receipt = q / "native-injected-failure.receipt.json"
        self.assertTrue(receipt.is_file())
        self.assertNotIn(b"UNTRUSTED_OS_DIAGNOSTIC", receipt.read_bytes())

    def test_prepare_consumes_claim_before_missing_unit_receipt(self):
        q = Path(tempfile.mkdtemp(prefix="active054-public-prepare-contract-", dir="/private/tmp"))
        # No receipt exists, so prepare must stop before TLS/compiler/native I/O.
        with self.assertRaises((OSError, h.tools.HarnessFailure)):
            h.prepare(q)
        self.assertTrue((q / "prepare.attempt").is_file())

    def happy(self):
        result = {"outcome": "fixtureAccepted", "curlChildren": 3, "transportAttempts": 3, "authDataReads": 1,
                  "dataAttempts": 1, "dataReturns": 1, "attributeQueries": 1}
        observed = [{"stage": s, "valid": True} for s in ["actor", "target", "upsert"]]
        claims = Directory(["child-" + s + ".attempt" for s in ["actor", "target", "upsert"]])
        return result, observed, claims

    def test_matching_accounting(self): h.validate_case("happy", *self.happy())

    def test_hidden_extra_read_rejected(self):
        r, o, d = self.happy(); r["dataAttempts"] = 2
        with self.assertRaises(h.tools.HarnessFailure): h.validate_case("happy", r, o, d)

    def test_missing_return_rejected(self):
        r, o, d = self.happy(); r["dataReturns"] = 0
        with self.assertRaises(h.tools.HarnessFailure): h.validate_case("happy", r, o, d)

    def test_reordered_origin_rejected(self):
        r, o, d = self.happy(); o.reverse()
        with self.assertRaises(h.tools.HarnessFailure): h.validate_case("happy", r, o, d)

    def test_unclaimed_child_rejected(self):
        r, o, d = self.happy(); d.names.pop()
        with self.assertRaises(h.tools.HarnessFailure): h.validate_case("happy", r, o, d)

    def test_tls_child_is_not_origin(self):
        r = {"outcome": "deliveryUnknown", "curlChildren": 1, "transportAttempts": 1, "authDataReads": 1,
             "dataAttempts": 0, "dataReturns": 0, "attributeQueries": 0}
        d = Directory(["child-actor.attempt"])
        h.validate_case("badCA", r, [], d)
        with self.assertRaises(h.tools.HarnessFailure):
            h.validate_case("badCA", r, [{"stage": "actor", "valid": True}], d)


if __name__ == "__main__": unittest.main()
