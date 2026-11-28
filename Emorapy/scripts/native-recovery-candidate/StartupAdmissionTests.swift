import Foundation
import Darwin

@main struct StartupAdmissionTests {
    static func main() throws {
        guard CommandLine.arguments.count == 2 else { exit(2) }
        let root = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("public-no-startup")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var s = stat(); guard lstat(root.path, &s) == 0 else { exit(3) }
        let now = Int64(Date().timeIntervalSince1970), hash = String(repeating: "a", count: 40)
        let intent = try RecoveryAuthorization.decode(["version": 1, "root": root.path,
            "rootDevice": Int64(s.st_dev), "rootInode": Int64(s.st_ino), "slotID": UUID().uuidString.lowercased(),
            "captureRunID": UUID().uuidString.lowercased(), "adoptRunID": UUID().uuidString.lowercased(),
            "creationIntentID": UUID().uuidString.lowercased(), "ownerID": "user-PublicFixtureOwner01",
            "organizationID": "org-9x4uYfvvTLaXREgLZMk9E5yc", "providerProjectID": "proj_X1ft95CmDefkPHYJysDWBKBg",
            "grantedAt": now - 10, "captureDeadline": now + 1000, "overallDeadline": now + 3000])
        let binding = try RecoveryIDBinding.create(providerKeyID: "key_PublicFixtureStartup01", operatorAttested: true,
            intent: intent, codeHash: hash, now: now)
        try RecoveryLateBinding.consume("bind", intent: intent)
        try RecoveryLateBinding.save(binding, intent: intent, codeHash: hash)
        try RecoveryLateBinding.complete(intent: intent, codeHash: hash, mode: .fixture, now: now)
        let pinned = try RecoveryLateBinding.pinned(intent: intent, codeHash: hash)
        let scope = RecoveryScope(root: intent.root, slotID: intent.slotID, captureRunID: intent.captureRunID,
            duplicateRunID: "", adoptRunIDs: [intent.adoptRunID], providerKeyID: binding.providerKeyID,
            notBefore: intent.grantedAt, authorization: intent, binding: binding, bindingSHA256: pinned.1, bindingIdentity: pinned.2)
        let directory = root.appendingPathComponent("op-" + intent.captureRunID)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let object: [String: Any] = ["version": 1, "mode": "fixture", "action": "capture", "runID": intent.captureRunID,
            "captureRunID": intent.captureRunID, "slotID": intent.slotID, "providerKeyID": binding.providerKeyID,
            "codeHash": hash, "issuedAt": now, "expiresAt": now + 299, "endpoint": "https://127.0.0.1:45678/graphql/v2",
            "caSHA256": String(repeating: "b", count: 64), "curlSHA256": String(repeating: "c", count: 64),
            "curlCodeHash": String(repeating: "d", count: 40), "receiptSHA256": "", "proofSHA256": "",
            "bindingSHA256": pinned.1, "completionSHA256": "", "actorID": AdoptionPolicy.actorID,
            "projectID": ConsumerTarget.projectID, "environmentID": ConsumerTarget.environmentID,
            "serviceID": ConsumerTarget.serviceID, "variable": "OPENAI_API_KEY"]
        let path = directory.appendingPathComponent("operation.json")
        try RecoveryFilePin.writeExclusive(try JSONSerialization.data(withJSONObject: object), to: path)
        do { _ = try RecoveryAdmission.open(path: path.path, mode: .fixture, action: .capture,
            now: now, actualHash: hash, scope: scope) } catch { }
        guard !FileManager.default.fileExists(atPath: root.appendingPathComponent("capture.lifetime-attempt").path) else {
            print("FAIL: missing startup receipt consumed a stage claim"); exit(1)
        }
        print("Missing startup receipt refused before stage claim/UI/protected callbacks")
    }
}
