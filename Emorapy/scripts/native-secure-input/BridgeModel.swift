import Foundation
import CryptoKit
import CoreFoundation
import Darwin

enum BridgeDigest {
    static func hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
    static func valid(_ value: String, count: Int) -> Bool { value.count == count && value.allSatisfy { "0123456789abcdef".contains($0) } }
    static func uuid(_ value: String) -> Bool { UUID(uuidString: value)?.uuidString.lowercased() == value }
}

enum ConsumerTarget {
    static let projectID = "c16febcf-8284-4d25-9dbb-db62cdd1fe37"
    static let environmentID = "31279dae-117a-4875-ac3a-579a5dfc65d6"
    static let serviceID = "9a320755-a799-4ca4-b543-6d411fec75b8"
    static let arguments = ["variable", "set", "OPENAI_API_KEY", "--stdin", "--skip-deploys", "--json", "--project", projectID, "--environment", environmentID, "--service", serviceID]
}

struct BridgeEnvelope {
    let runID: String, captureRunID: String, slotID: String, codeHash: String
    let issuedAt: Int64, expiresAt: Int64
    let receiptSHA256: String, sinkSHA256: String, sinkCodeHash: String, sinkCase: String
    static let sinkCases = ["success", "echo", "extra", "false", "flood", "stderrFlood", "hang", "earlyExit", "invalidJSON"]

    static func decode(_ data: Data, now: Int64, actualHash: String) throws -> BridgeEnvelope {
        let keys: Set<String> = ["version", "mode", "runID", "captureRunID", "slotID", "codeHash", "issuedAt", "expiresAt", "receiptSHA256", "sinkSHA256", "sinkCodeHash", "sinkCase", "consumer", "projectID", "environmentID", "serviceID", "variable"]
        guard data.count <= 16384, let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any], Set(obj.keys) == keys,
              let version = obj["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1,
              obj["mode"] as? String == "qualification", obj["consumer"] as? String == "railway-production-openai-key",
              obj["projectID"] as? String == ConsumerTarget.projectID, obj["environmentID"] as? String == ConsumerTarget.environmentID,
              obj["serviceID"] as? String == ConsumerTarget.serviceID, obj["variable"] as? String == "OPENAI_API_KEY",
              let run = obj["runID"] as? String, BridgeDigest.uuid(run),
              let capture = obj["captureRunID"] as? String, BridgeDigest.uuid(capture), capture != run,
              let slot = obj["slotID"] as? String, BridgeDigest.uuid(slot),
              let hash = obj["codeHash"] as? String, BridgeDigest.valid(hash, count: 40), hash == actualHash,
              let issued = obj["issuedAt"] as? Int64, let expiry = obj["expiresAt"] as? Int64,
              issued <= now, issued >= now - 600, expiry > now, expiry <= issued + 600,
              let receipt = obj["receiptSHA256"] as? String, BridgeDigest.valid(receipt, count: 64),
              let sink = obj["sinkSHA256"] as? String, BridgeDigest.valid(sink, count: 64),
              let sinkCode = obj["sinkCodeHash"] as? String, BridgeDigest.valid(sinkCode, count: 40),
              let sinkCase = obj["sinkCase"] as? String, sinkCases.contains(sinkCase) else { throw CaptureError.invalidEnvelope }
        return BridgeEnvelope(runID: run, captureRunID: capture, slotID: slot, codeHash: hash, issuedAt: issued, expiresAt: expiry, receiptSHA256: receipt, sinkSHA256: sink, sinkCodeHash: sinkCode, sinkCase: sinkCase)
    }
    func active(at now: Int64) -> Bool { now >= issuedAt && now < expiresAt }
}

struct CustodyReceipt {
    let captureRunID: String, slotID: String, codeHash: String
    let savedAt: Int64
    let persistentReference: Data
    var service: String { "emorapy.active054.input.synthetic." + slotID }
    var account: String { "synthetic-" + slotID }
    var label: String { "EMORAPY SYNTHETIC INPUT " + captureRunID }
    func encode() throws -> Data {
        try JSONSerialization.data(withJSONObject: ["version": 1, "mode": "qualification", "captureRunID": captureRunID, "slotID": slotID, "codeHash": codeHash, "savedAt": savedAt, "persistentReference": persistentReference.base64EncodedString()], options: [.sortedKeys])
    }
    static func decode(_ data: Data, envelope: BridgeEnvelope) throws -> CustodyReceipt {
        try decode(data, captureRunID: envelope.captureRunID, slotID: envelope.slotID, codeHash: envelope.codeHash, issuedAt: envelope.issuedAt)
    }
    static func decode(_ data: Data, captureRunID: String, slotID: String, codeHash: String, issuedAt: Int64) throws -> CustodyReceipt {
        guard data.count <= 16384, let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(obj.keys) == Set(["version", "mode", "captureRunID", "slotID", "codeHash", "savedAt", "persistentReference"]),
              let version = obj["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1,
              obj["mode"] as? String == "qualification", obj["captureRunID"] as? String == captureRunID,
              obj["slotID"] as? String == slotID, obj["codeHash"] as? String == codeHash,
              let saved = obj["savedAt"] as? Int64, saved > 0, saved <= issuedAt,
              let text = obj["persistentReference"] as? String, let reference = Data(base64Encoded: text), !reference.isEmpty,
              reference.count <= 4096, reference.base64EncodedString() == text else { throw CaptureError.invalidEnvelope }
        return CustodyReceipt(captureRunID: captureRunID, slotID: slotID, codeHash: codeHash, savedAt: saved, persistentReference: reference)
    }
}

enum SafeMetadata {
    static func write(_ data: Data, to path: String) throws {
        guard !data.isEmpty, data.count <= 16384 else { throw CaptureError.unsafeFile }
        let url = URL(fileURLWithPath: path).standardizedFileURL
        guard url.path == url.resolvingSymlinksInPath().path else { throw CaptureError.unsafeFile }
        var info = stat()
        guard lstat(url.deletingLastPathComponent().path, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o777 == 0o700 else { throw CaptureError.unsafeFile }
        let fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CaptureError.unsafeFile }
        defer { close(fd) }
        let count = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!, $0.count) }
        guard count == data.count, fsync(fd) == 0 else { throw CaptureError.unsafeFile }
    }
}

enum CaptureEvidence {
    static func accepts(_ data: Data) -> Bool {
        guard data.count <= 16384, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(obj.keys) == Set(["mode", "outcome", "attempted", "secureInputObserved"]),
              obj["mode"] as? String == "qualification", obj["outcome"] as? String == "saved",
              let attempted = obj["attempted"] as? NSNumber, CFGetTypeID(attempted) == CFBooleanGetTypeID(), attempted.boolValue,
              let protected = obj["secureInputObserved"] as? NSNumber, CFGetTypeID(protected) == CFBooleanGetTypeID(), protected.boolValue else { return false }
        return true
    }
}

enum AdoptionPhase: String { case ready, reading, forwarded, receiptRejected, readDenied, valueMismatch, consumerFailed, cancelled, expired, protectionUnavailable }
final class AdoptionSession {
    let envelope: BridgeEnvelope
    private(set) var state: AdoptionPhase = .ready
    private(set) var readerAttempted = false
    private(set) var consumerAttempted = false
    init(envelope: BridgeEnvelope) { self.envelope = envelope }
    func run(receiptData: Data, now: () -> Int64, read: (CustodyReceipt) -> Data?, consume: (Data) -> Bool) {
        guard state == .ready else { return }
        guard envelope.active(at: now()) else { state = .expired; return }
        guard BridgeDigest.hex(receiptData) == envelope.receiptSHA256,
              let receipt = try? CustodyReceipt.decode(receiptData, envelope: envelope) else { state = .receiptRejected; return }
        state = .reading; readerAttempted = true
        guard var value = read(receipt) else { state = .readDenied; return }
        defer { value.resetBytes(in: 0..<value.count) }
        guard value == Data(("ACTIVE054_NON_SECRET_INPUT_" + envelope.slotID).utf8) else { state = .valueMismatch; return }
        guard envelope.active(at: now()) else { state = .expired; return }
        consumerAttempted = true
        state = consume(value) ? .forwarded : .consumerFailed
    }
    func cancel() { if state == .ready { state = .cancelled } }
    func expire(now: Int64) { if state == .ready && !envelope.active(at: now) { state = .expired } }
    func protectionFailed() { if state == .ready { state = .protectionUnavailable } }
}
