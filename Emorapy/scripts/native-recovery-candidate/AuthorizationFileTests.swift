import Foundation
import Darwin

@main struct AuthorizationFileTests {
    static func main() throws {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--public-claim" {
            do {
                let intent = try RecoveryAuthorization.decode(RecoveryFilePin(URL(fileURLWithPath: CommandLine.arguments[2])).read())
                try RecoveryLateBinding.consume("adopt", intent: intent)
                exit(0)
            } catch { exit(11) }
        }
        guard CommandLine.arguments.count == 2 else { exit(2) }
        let parent = URL(fileURLWithPath: CommandLine.arguments[1])
        var count = 0
        func check(_ value: Bool, _ name: String) throws {
            guard value else { throw NSError(domain: name, code: 1) }; count += 1
        }
        func rejects(_ body: () throws -> Void) -> Bool { do { try body(); return false } catch { return true } }
        let now = Int64(Date().timeIntervalSince1970), hash = String(repeating: "a", count: 40)
        func intent(_ root: URL) throws -> RecoveryAuthorization {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            var metadata = stat(); guard lstat(root.path, &metadata) == 0 else { exit(5) }
            return try RecoveryAuthorization.decode(["version": 1, "root": root.path,
                "rootDevice": Int64(metadata.st_dev), "rootInode": Int64(metadata.st_ino),
                "slotID": UUID().uuidString.lowercased(), "captureRunID": UUID().uuidString.lowercased(),
                "adoptRunID": UUID().uuidString.lowercased(), "creationIntentID": UUID().uuidString.lowercased(),
                "ownerID": "user-PublicFixtureOwner01", "organizationID": "org-9x4uYfvvTLaXREgLZMk9E5yc",
                "providerProjectID": "proj_X1ft95CmDefkPHYJysDWBKBg", "grantedAt": now - 10,
                "captureDeadline": now + 1000, "overallDeadline": now + 3000])
        }
        let i = try intent(parent.appendingPathComponent("binding-" + UUID().uuidString.lowercased()))
        let b = try RecoveryIDBinding.create(providerKeyID: "key_PublicFixtureID01", operatorAttested: true,
            intent: i, codeHash: hash, now: now)
        try RecoveryLateBinding.consume("bind", intent: i)
        try RecoveryLateBinding.save(b, intent: i, codeHash: hash)
        try check(rejects { _ = try RecoveryLateBinding.load(intent: i, codeHash: hash) }, "preseeded binding without native completion refused")
        try RecoveryLateBinding.complete(intent: i, codeHash: hash, mode: .fixture, now: now)
        let loaded = try RecoveryLateBinding.load(intent: i, codeHash: hash)
        try check(loaded.0 == b && loaded.1 == BridgeDigest.hex(try b.encode()), "immutable binding round trip")
        try check(rejects { try RecoveryLateBinding.save(b, intent: i, codeHash: hash) }, "second identical bind rejected")
        let different = try RecoveryIDBinding.create(providerKeyID: "key_PublicFixtureID02", operatorAttested: true,
            intent: i, codeHash: hash, now: now)
        try check(rejects { try RecoveryLateBinding.save(different, intent: i, codeHash: hash) }, "different ID cannot replace binding")
        try check(rejects { _ = try RecoveryLateBinding.load(intent: i, codeHash: String(repeating: "b", count: 40)) }, "changed custodian rejected")
        try check(rejects { try RecoveryLateBinding.consume("bind", intent: i) }, "bind cancellation cannot restore claim")
        let scope = RecoveryScope(root: i.root, slotID: i.slotID, captureRunID: i.captureRunID,
            duplicateRunID: "", adoptRunIDs: [i.adoptRunID], providerKeyID: b.providerKeyID,
            notBefore: i.grantedAt, authorization: i, binding: b, bindingSHA256: loaded.1)
        try check(scope.run(for: .capture, id: i.captureRunID), "one capture admitted")
        try check(scope.run(for: .adopt, id: i.adoptRunID), "one adoption admitted")
        try check(!scope.run(for: .duplicate, id: ""), "duplicate cannot activate in single scope")
        try check(!scope.run(for: .adopt, id: UUID().uuidString.lowercased()), "alternate adoption rejected")
        try RecoveryLateBinding.consume("capture", intent: i)
        try check(rejects { try RecoveryLateBinding.consume("capture", intent: i) }, "capture replay rejected")
        // Two new processes share the same fixed root claim. Exactly one wins;
        // neither needs auth, Keychain, network or a resettable process counter.
        let intentURL = URL(fileURLWithPath: i.root).appendingPathComponent("public-intent.json")
        try RecoveryFilePin.writeExclusive(try i.encode(), to: intentURL)
        var children: [Process] = []
        for _ in 0..<2 {
            let child = Process()
            child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
            child.arguments = ["--public-claim", intentURL.path]
            child.environment = ["LANG": "C", "LC_ALL": "C"]
            child.standardOutput = FileHandle.nullDevice; child.standardError = FileHandle.nullDevice
            try child.run()
            children.append(child)
        }
        var outcomes: [Int32] = []
        for child in children { child.waitUntilExit(); outcomes.append(child.terminationStatus) }
        try check(outcomes.sorted() == [0, 11], "cross-process adopt claim has exactly one winner")
        try check(rejects { try RecoveryLateBinding.consume("adopt", intent: i) }, "restart cannot restore adoption")
        try check(rejects { try RecoveryLateBinding.consume("alternate", intent: i) }, "unknown stage cannot allocate budget")

        let bindingURL = URL(fileURLWithPath: i.root).appendingPathComponent("provider-binding.json")
        let pin = try RecoveryFilePin(bindingURL)
        let handle = try FileHandle(forWritingTo: bindingURL)
        _ = try handle.seekToEnd(); try handle.write(contentsOf: Data(" ".utf8)); try handle.close()
        try check(!pin.matches(), "receipt mutation changes the pinned identity")
        try check(rejects { _ = try RecoveryLateBinding.load(intent: i, codeHash: hash) }, "noncanonical receipt rejected")

        let partial = try intent(parent.appendingPathComponent("partial-" + UUID().uuidString.lowercased()))
        try RecoveryFilePin.writeExclusive(Data("{".utf8), to: URL(fileURLWithPath: partial.root).appendingPathComponent("provider-binding.json"))
        try check(rejects { _ = try RecoveryLateBinding.load(intent: partial, codeHash: hash) }, "partial binding remains terminal")
        try check(rejects { try RecoveryLateBinding.save(b, intent: partial, codeHash: hash) }, "partial receipt is never repaired or overwritten")
        try check(rejects { _ = try RecoveryAdmission.open(path: "/absent/operation.json", mode: .actual, action: .adopt,
            now: now, actualHash: hash, scope: scope) }, "actual-shaped scope still rejects before absent descriptor")
        let replacement = try intent(parent.appendingPathComponent("recreated-root-" + UUID().uuidString.lowercased()))
        let originalRoot = URL(fileURLWithPath: replacement.root)
        let retainedRoot = URL(fileURLWithPath: replacement.root + "-retained")
        let replacementBinding = try RecoveryIDBinding.create(providerKeyID: "key_PublicFixtureID04", operatorAttested: true,
            intent: replacement, codeHash: hash, now: now)
        try RecoveryLateBinding.save(replacementBinding, intent: replacement, codeHash: hash)
        try RecoveryLateBinding.consume("bind", intent: replacement)
        try RecoveryLateBinding.complete(intent: replacement, codeHash: hash, mode: .fixture, now: now)
        try RecoveryLateBinding.consume("adopt", intent: replacement)
        // Retain the task-created original directory and all claims. Create a
        // separate copy at its former path, deliberately without a stage claim.
        try FileManager.default.moveItem(at: originalRoot, to: retainedRoot)
        try FileManager.default.createDirectory(at: originalRoot, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        for filename in ["provider-binding.json", "bind.completion.json"] {
            try FileManager.default.copyItem(at: retainedRoot.appendingPathComponent(filename), to: originalRoot.appendingPathComponent(filename))
        }
        try check(rejects { _ = try RecoveryLateBinding.load(intent: replacement, codeHash: hash) }, "recreated root cannot reuse copied binding")
        try check(rejects { try RecoveryLateBinding.consume("adopt", intent: replacement) }, "recreated root cannot reset lifetime allowance")
        try check(!FileManager.default.fileExists(atPath: originalRoot.appendingPathComponent("adopt.lifetime-attempt").path), "root mismatch stops before new claim")
        for name in ["binding-digest", "completion-digest", "completion-before-binding", "completion-after-deadline"] {
            let j = try intent(parent.appendingPathComponent(name + "-" + UUID().uuidString.lowercased()))
            let root = URL(fileURLWithPath: j.root)
            let bound = try RecoveryIDBinding.create(providerKeyID: "key_PublicFixtureID03", operatorAttested: true,
                intent: j, codeHash: hash, now: now)
            try RecoveryLateBinding.save(bound, intent: j, codeHash: hash)
            try RecoveryLateBinding.consume("bind", intent: j)
            try RecoveryLateBinding.complete(intent: j, codeHash: hash, mode: .fixture, now: now)
            let bindingDigest = try RecoveryLateBinding.load(intent: j, codeHash: hash).1
            let bindingIdentity = try RecoveryLateBinding.pinned(intent: j, codeHash: hash).2
            let selected = RecoveryScope(root: j.root, slotID: j.slotID, captureRunID: j.captureRunID,
                duplicateRunID: "", adoptRunIDs: [j.adoptRunID], providerKeyID: bound.providerKeyID,
                notBefore: j.grantedAt, authorization: j, binding: bound, bindingSHA256: bindingDigest, bindingIdentity: bindingIdentity)
            let receipt = RecoveryReceipt(mode: .fixture, captureRunID: j.captureRunID, slotID: j.slotID,
                providerKeyID: bound.providerKeyID, codeHash: hash, savedAt: now, persistentReference: Data([1]))
            let rb = try receipt.encode()
            let pb = try JSONSerialization.data(withJSONObject: ["mode": "fixture", "outcome": "saved",
                "secureInputObserved": true, "issuedAt": now, "expiresAt": now + 300,
                "receiptSHA256": BridgeDigest.hex(rb)])
            let cb = try JSONSerialization.data(withJSONObject: ["version": 1, "captureRunID": j.captureRunID,
                "codeHash": hash, "bindingSHA256": bindingDigest, "receiptSHA256": BridgeDigest.hex(rb),
                "proofSHA256": BridgeDigest.hex(pb), "completedAt": name == "completion-before-binding" ? now - 1
                    : name == "completion-after-deadline" ? j.captureDeadline + 1 : now])
            try RecoveryFilePin.writeExclusive(rb, to: root.appendingPathComponent("capture.receipt.json"))
            try RecoveryFilePin.writeExclusive(pb, to: root.appendingPathComponent("capture.proof.json"))
            try RecoveryFilePin.writeExclusive(cb, to: root.appendingPathComponent("capture.completion.json"))
            let directory = root.appendingPathComponent("op-" + j.adoptRunID)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            let nonce = UUID().uuidString.lowercased()
            let operation: [String: Any] = ["version": 1, "mode": "fixture", "action": "adopt", "runID": j.adoptRunID,
                "startupNonce": nonce,
                "captureRunID": j.captureRunID, "slotID": j.slotID, "providerKeyID": bound.providerKeyID,
                "codeHash": hash, "issuedAt": now, "expiresAt": now + 299, "endpoint": "https://127.0.0.1:45678/graphql/v2",
                "caSHA256": String(repeating: "a", count: 64), "curlSHA256": String(repeating: "b", count: 64),
                "curlCodeHash": String(repeating: "c", count: 40), "receiptSHA256": BridgeDigest.hex(rb), "proofSHA256": BridgeDigest.hex(pb),
                "bindingSHA256": name == "binding-digest" ? String(repeating: "f", count: 64) : bindingDigest,
                "completionSHA256": name == "completion-digest" ? String(repeating: "f", count: 64) : BridgeDigest.hex(cb),
                "actorID": AdoptionPolicy.actorID, "projectID": ConsumerTarget.projectID,
                "environmentID": ConsumerTarget.environmentID, "serviceID": ConsumerTarget.serviceID, "variable": "OPENAI_API_KEY"]
            let path = directory.appendingPathComponent("operation.json")
            let operationBytes = try JSONSerialization.data(withJSONObject: operation)
            try RecoveryFilePin.writeExclusive(operationBytes, to: path)
            let started: [String: Any] = ["version": 1, "mode": "fixture", "action": "adopt", "runID": j.adoptRunID,
                "slotID": j.slotID, "codeHash": hash, "startupNonce": nonce, "startedAt": now]
            let startedBytes = try JSONSerialization.data(withJSONObject: started)
            try RecoveryFilePin.writeExclusive(startedBytes, to: root.appendingPathComponent("started-adopt.json"))
            let issued: [String: Any] = ["version": 1, "mode": "fixture", "action": "adopt", "runID": j.adoptRunID,
                "slotID": j.slotID, "codeHash": hash, "startupNonce": nonce, "startedSHA256": BridgeDigest.hex(startedBytes),
                "operationSHA256": BridgeDigest.hex(operationBytes), "issuedAt": now]
            try RecoveryFilePin.writeExclusive(try JSONSerialization.data(withJSONObject: issued), to: directory.appendingPathComponent("operation.json.issued"))
            let startup = try RecoveryStartupPins.open(intent: j, action: .adopt, mode: .fixture, codeHash: hash,
                expectedNonce: nonce, now: now)
            var invalid = false
            do { _ = try RecoveryAdmission.open(path: path.path, mode: .fixture, action: .adopt, now: now,
                actualHash: hash, scope: selected, startup: startup) }
            catch CaptureError.invalidEnvelope { invalid = true }
            catch { }
            try check(invalid, name + " refused before missing auth or CA files")
            try check(!FileManager.default.fileExists(atPath: directory.appendingPathComponent("child-actor.attempt").path),
                name + " never claims a transport child")
        }
        print("Authorization file/claim checks passed: \(count)")
    }
}
