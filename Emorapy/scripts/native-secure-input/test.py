#!/usr/bin/env python3
"""Run macOS model/file/replay tests without Keychain or secret input."""
from pathlib import Path
import hashlib
import os
import re
import subprocess
import sys


def child_environment():
    environment = {"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"}
    for name in ("HOME", "TMPDIR", "ACTIVE054_HTTP_BUDGET_DIR"):
        value = os.environ.get(name)
        if value is not None:
            environment[name] = value
    return environment


def main():
    if sys.platform != "darwin" or len(sys.argv) != 2:
        raise SystemExit("Usage on macOS: python3 test.py /absolute/new/private/test-output")
    root = Path(__file__).resolve().parent
    out = Path(sys.argv[1])
    if not out.is_absolute() or out.exists() or out.parent.resolve() != out.parent:
        raise SystemExit("Output must be new with a nonsymlink parent")
    environment = child_environment()
    previous_umask = os.umask(0o077)
    try:
        run_suites(root, out, environment)
    finally:
        os.umask(previous_umask)


def run_suites(root, out, environment):
    out.mkdir(mode=0o700)
    if (out.stat().st_mode & 0o777) != 0o700:
        raise SystemExit("Output directory must be mode 0700")

    def run(command, **kwargs):
        kwargs["env"] = environment
        kwargs.setdefault("stdin", subprocess.DEVNULL)
        return subprocess.run(command, **kwargs)

    executable = out / "ModelTests"
    run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), str(root / "CaptureModel.swift"), str(root / "ModelTests.swift"), "-o", str(executable)], check=True)
    run([str(executable), str(out / "fixtures")], check=True)
    policy = out / "PolicyTests"
    run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), str(root / "InputPolicy.swift"), str(root / "PolicyTests.swift"), "-framework", "AppKit", "-o", str(policy)], check=True)
    run([str(policy)], check=True)
    sink = out / "QualificationSink"
    run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), str(root / "CaptureModel.swift"), str(root / "BridgeModel.swift"), str(root / "QualificationSink.swift"), "-o", str(sink)], check=True)
    run(["/usr/bin/codesign", "--force", "--sign", "-", "--options", "runtime", "--timestamp=none", str(sink)], check=True)
    signature = run(["/usr/bin/codesign", "-dv", "--verbose=4", str(sink)], capture_output=True, text=True, check=True)
    code_hash = re.search(r"CDHash=([a-f0-9]{40})", signature.stderr).group(1)
    bridge = out / "BridgeTests"
    run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), str(root / "CaptureModel.swift"), str(root / "BridgeModel.swift"), str(root / "ConsumerBridge.swift"), str(root / "BridgeTests.swift"), "-framework", "Security", "-o", str(bridge)], check=True)
    run([str(bridge), str(sink), hashlib.sha256(sink.read_bytes()).hexdigest(), code_hash, str(out / "bridge-fixtures")], check=True)

    http_tests = out / "HttpTests"
    http_sources = [
        root / "CaptureModel.swift",
        root / "BridgeModel.swift",
        root / "ConsumerBridge.swift",
        root / "StrictJSON.swift",
        root / "HttpModel.swift",
        root / "HttpTransport.swift",
        root / "HttpTests.swift"
    ]
    run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), *map(str, http_sources),
         "-framework", "Security", "-o", str(http_tests)], check=True)
    run([str(http_tests)], check=True)
    run([str(http_tests), "--files", str(out / "http-file-fixtures")], check=True)
    run([sys.executable, str(root / "http_test.py"), str(http_tests), str(out / "http-fixtures")], check=True)


if __name__ == "__main__":
    main()
