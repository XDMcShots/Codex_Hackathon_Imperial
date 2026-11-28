#!/usr/bin/env python3
"""Build an exclusive local qualification bundle; never capture a credential."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import time
import uuid


def main():
    if sys.platform != "darwin" or len(sys.argv) != 2:
        raise SystemExit("Usage on macOS: python3 build.py /absolute/new/output-directory")
    root = Path(__file__).resolve().parent
    out = Path(sys.argv[1])
    if not out.is_absolute() or out.exists() or out.parent.resolve() != out.parent:
        raise SystemExit("Output must be a new directory under an existing nonsymlink parent")
    out.mkdir(mode=0o700)
    app = out / "EMORAPYSecureInput.app"
    binary = app / "Contents/MacOS/EMORAPYSecureInput"
    binary.parent.mkdir(parents=True)
    info = {"CFBundleIdentifier": "com.emorapy.active054.native-input-qualification", "CFBundleName": "EMORAPY Secure Input", "CFBundleExecutable": binary.name, "CFBundleVersion": "1", "CFBundlePackageType": "APPL", "NSHighResolutionCapable": True, "NSPrincipalClass": "EMORAPYDirectEntryApplication"}
    scope = {"captureRunID": str(uuid.uuid4()), "slotID": str(uuid.uuid4()), "notBefore": int(time.time()), "operationRoot": str(out / "qualification-operations"),
             "httpRunIDs": [str(uuid.uuid4()) for _ in range(3)]}
    info["EMORAPYQualificationScope"] = scope
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    sources = [root / p for p in ["CaptureModel.swift", "BridgeModel.swift", "ConsumerBridge.swift", "BridgeApp.swift", "StrictJSON.swift", "HttpModel.swift", "HttpTransport.swift", "HttpApp.swift", "InputPolicy.swift", "KeychainStore.swift", "NativeApp.swift"]]
    subprocess.run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), *map(str, sources), "-framework", "AppKit", "-framework", "Security", "-framework", "Carbon", "-o", str(binary)], check=True)
    sink = app / "Contents/Helpers/QualificationSink"
    sink.parent.mkdir()
    subprocess.run(["/usr/bin/swiftc", "-module-cache-path", str(out / "swift-cache"), str(root / "CaptureModel.swift"), str(root / "BridgeModel.swift"), str(root / "QualificationSink.swift"), "-o", str(sink)], check=True)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--options", "runtime", "--timestamp=none", str(sink)], check=True)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--options", "runtime", "--timestamp=none", str(app)], check=True)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(app)], check=True)
    manifest = {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in root.iterdir() if p.is_file()}
    for p in app.rglob("*"):
        if p.is_file(): manifest["bundle/" + str(p.relative_to(app))] = hashlib.sha256(p.read_bytes()).hexdigest()
    (out / "build-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps({"qualificationBundle": str(app), "productionEnabled": False, "qualificationScope": scope}))


if __name__ == "__main__":
    main()
