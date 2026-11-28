import Foundation
import CryptoKit

@main struct BridgeTests {
    static func main() throws {
        var cases = 0
        func check(_ value: Bool, _ name: String) throws {
            guard value else { throw NSError(domain: "BridgeTest", code: 1, userInfo: [NSLocalizedDescriptionKey: name]) }
            cases += 1
        }
        let now: Int64 = 2_000_000_000
        let run = UUID().uuidString.lowercased(), capture = UUID().uuidString.lowercased(), slot = UUID().uuidString.lowercased()
        let hash = String(repeating: "a", count: 40), sinkHash = String(repeating: "b", count: 64)
        let receipt = CustodyReceipt(captureRunID: capture, slotID: slot, codeHash: hash, savedAt: now - 2, persistentReference: Data([1, 2, 3]))
        let receiptData = try receipt.encode()
        let receiptHash = BridgeDigest.hex(receiptData)
        let base: [String: Any] = ["version": 1, "mode": "qualification", "runID": run, "captureRunID": capture, "slotID": slot,
            "codeHash": hash, "issuedAt": now - 1, "expiresAt": now + 100, "receiptSHA256": receiptHash,
            "sinkSHA256": sinkHash, "sinkCodeHash": hash, "sinkCase": "success", "consumer": "railway-production-openai-key",
            "projectID": ConsumerTarget.projectID, "environmentID": ConsumerTarget.environmentID,
            "serviceID": ConsumerTarget.serviceID, "variable": "OPENAI_API_KEY"]
        func authority(_ edit: [String: Any] = [:]) throws -> BridgeEnvelope {
            var obj = base; for (k, v) in edit { obj[k] = v }
            return try BridgeEnvelope.decode(JSONSerialization.data(withJSONObject: obj), now: now, actualHash: hash)
        }
        let env = try authority()
        try check(env.runID == run, "valid authority")
        let captureResult: [String: Any] = ["mode": "qualification", "outcome": "saved", "attempted": true, "secureInputObserved": true]
        try check(CaptureEvidence.accepts(JSONSerialization.data(withJSONObject: captureResult)), "successful capture required")
        for (key, value): (String, Any) in [("outcome", "savedUnverified"), ("mode", "production"), ("attempted", false), ("secureInputObserved", false), ("attempted", 1)] {
            var obj = captureResult; obj[key] = value
            try check(!CaptureEvidence.accepts(JSONSerialization.data(withJSONObject: obj)), "partial capture refused")
        }
        for change: [String: Any] in [["mode": "production"], ["version": true], ["projectID": "wrong"], ["environmentID": "wrong"], ["serviceID": "wrong"], ["variable": "OTHER"], ["consumer": "arbitrary"], ["codeHash": String(repeating: "c", count: 40)], ["sinkSHA256": "bad"], ["expiresAt": now], ["issuedAt": now + 1], ["expiresAt": now + 900], ["sinkCase": "shell"], ["captureRunID": "bad"], ["extra": "field"]] {
            var refused = false; do { _ = try authority(change) } catch { refused = true }
            try check(refused, "invalid authority refused")
        }
        let value = Data(("ACTIVE054_NON_SECRET_INPUT_" + slot).utf8)
        var reads = 0, sends = 0
        let success = AdoptionSession(envelope: env)
        success.run(receiptData: receiptData, now: { now }, read: { _ in reads += 1; return value }, consume: { bytes in sends += 1; return bytes == value })
        success.run(receiptData: receiptData, now: { now }, read: { _ in reads += 1; return value }, consume: { _ in sends += 1; return true })
        try check(success.state == .forwarded && reads == 1 && sends == 1, "one read one send no replay")
        let badReceipt = AdoptionSession(envelope: env)
        badReceipt.run(receiptData: receiptData + Data([0]), now: { now }, read: { _ in reads += 1; return value }, consume: { _ in sends += 1; return true })
        try check(badReceipt.state == .receiptRejected && reads == 1, "changed receipt before read")
        let denied = AdoptionSession(envelope: env)
        denied.run(receiptData: receiptData, now: { now }, read: { _ in nil }, consume: { _ in sends += 1; return true })
        try check(denied.state == .readDenied && !denied.consumerAttempted, "read denial no child")
        let wrong = AdoptionSession(envelope: env)
        wrong.run(receiptData: receiptData, now: { now }, read: { _ in Data("wrong".utf8) }, consume: { _ in sends += 1; return true })
        try check(wrong.state == .valueMismatch && !wrong.consumerAttempted, "wrong bytes no child")
        let expired = AdoptionSession(envelope: env)
        var ticks = 0
        expired.run(receiptData: receiptData, now: { ticks += 1; return ticks == 1 ? now : now + 101 }, read: { _ in value }, consume: { _ in sends += 1; return true })
        try check(expired.state == .expired && !expired.consumerAttempted, "expires before consumer")
        let failed = AdoptionSession(envelope: env)
        var attempts = 0
        failed.run(receiptData: receiptData, now: { now }, read: { _ in value }, consume: { _ in attempts += 1; return false })
        failed.run(receiptData: receiptData, now: { now }, read: { _ in value }, consume: { _ in attempts += 1; return true })
        try check(failed.state == .consumerFailed && attempts == 1, "unknown consumer terminal")
        let cancelled = AdoptionSession(envelope: env); cancelled.cancel()
        cancelled.run(receiptData: receiptData, now: { now }, read: { _ in reads += 1; return value }, consume: { _ in true })
        try check(cancelled.state == .cancelled && !cancelled.readerAttempted, "cancel no read")
        for change: [String: Any] in [["captureRunID": UUID().uuidString.lowercased()], ["slotID": UUID().uuidString.lowercased()], ["codeHash": String(repeating: "d", count: 40)], ["savedAt": now + 1], ["persistentReference": ""], ["version": true], ["extra": "field"]] {
            var obj = try JSONSerialization.jsonObject(with: receiptData) as! [String: Any]
            for (k, v) in change { obj[k] = v }
            var refused = false; do { _ = try CustodyReceipt.decode(JSONSerialization.data(withJSONObject: obj), envelope: env) } catch { refused = true }
            try check(refused, "wrong custody binding refused")
        }
        if CommandLine.arguments.count >= 4 {
            let sink = URL(fileURLWithPath: CommandLine.arguments[1]), digest = CommandLine.arguments[2], code = CommandLine.arguments[3]
            for kind in BridgeEnvelope.sinkCases {
                var obj = base
                let current = Int64(Date().timeIntervalSince1970)
                obj["issuedAt"] = current - 1; obj["expiresAt"] = current + 100
                obj["sinkSHA256"] = digest; obj["sinkCodeHash"] = code; obj["sinkCase"] = kind
                let actual = try BridgeEnvelope.decode(JSONSerialization.data(withJSONObject: obj), now: current, actualHash: hash)
                let result = ConsumerBridge.forward(value, envelope: actual, sink: sink)
                try check(result == (kind == "success"), "real child boundary " + kind)
            }
            var obj = base; let current = Int64(Date().timeIntervalSince1970)
            obj["issuedAt"] = current - 1; obj["expiresAt"] = current + 100; obj["sinkCodeHash"] = code
            let wrongHash = try BridgeEnvelope.decode(JSONSerialization.data(withJSONObject: obj), now: current, actualHash: hash)
            try check(!ConsumerBridge.forward(value, envelope: wrongHash, sink: sink), "wrong pinned binary refused")
        }
        if CommandLine.arguments.count == 5 {
            let folder = URL(fileURLWithPath: CommandLine.arguments[4]), fm = FileManager.default
            try fm.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            let file = folder.appendingPathComponent("metadata.json"), publicData = Data("public metadata".utf8)
            try SafeMetadata.write(publicData, to: file.path)
            try check(try EnvelopeFile.load(file.path) == publicData, "exclusive private metadata")
            var collision = false; do { try SafeMetadata.write(Data("other".utf8), to: file.path) } catch { collision = true }
            try check(collision && (try Data(contentsOf: file)) == publicData, "metadata collision preserves original")
            let link = folder.appendingPathComponent("alias.json"); try fm.createSymbolicLink(at: link, withDestinationURL: file)
            var symlink = false; do { try SafeMetadata.write(publicData, to: link.path) } catch { symlink = true }
            try check(symlink, "metadata symlink refused")
            let empty = folder.appendingPathComponent("empty.json")
            var emptyRefused = false; do { try SafeMetadata.write(Data(), to: empty.path) } catch { emptyRefused = true }
            try check(emptyRefused && !fm.fileExists(atPath: empty.path), "empty metadata no file")
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.path)
            var unsafe = false; do { try SafeMetadata.write(publicData, to: folder.appendingPathComponent("unsafe.json").path) } catch { unsafe = true }
            try check(unsafe, "unsafe metadata parent refused")
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
        }
        print("PASS: \(cases) bridge model/process cases; no Keychain; local child fixtures only when supplied")
    }
}
