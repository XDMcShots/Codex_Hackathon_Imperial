import Foundation
import CoreFoundation
import Darwin

enum CaptureError: Error { case invalidEnvelope, unsafeFile, replay }

struct Envelope {
    let runID: String
    let slotID: String
    let service: String
    let account: String
    let issuedAt: Int64
    let expiresAt: Int64
    let codeHash: String

    static func decode(_ data: Data, now: Int64, actualHash: String) throws -> Envelope {
        let keys: Set<String> = ["version", "mode", "runID", "slotID", "service", "account", "issuedAt", "expiresAt", "codeHash"]
        guard data.count <= 16384,
              let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(obj.keys) == keys,
              let version = obj["version"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1,
              obj["mode"] as? String == "qualification",
              let run = obj["runID"] as? String,
              let uuid = UUID(uuidString: run), uuid.uuidString.lowercased() == run,
              let slot = obj["slotID"] as? String, UUID(uuidString: slot)?.uuidString.lowercased() == slot,
              let service = obj["service"] as? String, service == "emorapy.active054.input.synthetic." + slot,
              let account = obj["account"] as? String, account == "synthetic-" + slot,
              let issued = obj["issuedAt"] as? Int64,
              let expiry = obj["expiresAt"] as? Int64,
              let hash = obj["codeHash"] as? String,
              hash.count == 40, hash.allSatisfy({ "0123456789abcdef".contains($0) }), hash == actualHash,
              issued <= now, issued >= now - 600,
              expiry > now, expiry <= issued + 600 else { throw CaptureError.invalidEnvelope }
        return Envelope(runID: run, slotID: slot, service: service, account: account, issuedAt: issued, expiresAt: expiry, codeHash: hash)
    }

    func active(at now: Int64) -> Bool { now >= issuedAt && now < expiresAt }
}

enum EnvelopeFile {
    static func load(_ path: String) throws -> Data {
        let url = URL(fileURLWithPath: path).standardizedFileURL
        guard url.pathExtension == "json", url.path == url.resolvingSymlinksInPath().path else { throw CaptureError.unsafeFile }
        var parent = stat()
        guard lstat(url.deletingLastPathComponent().path, &parent) == 0,
              parent.st_uid == getuid(), (parent.st_mode & 0o777) == 0o700 else { throw CaptureError.unsafeFile }
        let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw CaptureError.unsafeFile }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_uid == getuid(), [0o400, 0o600].contains(Int(info.st_mode & 0o777)),
              info.st_size > 0, info.st_size <= 16384 else { throw CaptureError.unsafeFile }
        var bytes = [UInt8](repeating: 0, count: Int(info.st_size))
        let count = read(fd, &bytes, bytes.count)
        guard count == bytes.count else { throw CaptureError.unsafeFile }
        return Data(bytes)
    }
}

enum OnceClaim {
    static func create(directory: URL, runID: String) throws {
        guard UUID(uuidString: runID)?.uuidString.lowercased() == runID else { throw CaptureError.invalidEnvelope }
        let path = directory.appendingPathComponent("capture-" + runID + ".attempt").path
        let fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CaptureError.replay }
        defer { close(fd) }
        let bytes = Array("Native synthetic operation opened; no credential data.\n".utf8)
        guard write(fd, bytes, bytes.count) == bytes.count, fsync(fd) == 0 else { throw CaptureError.replay }
    }
}

enum StoreOutcome { case createdVerified, createdUnverified, duplicate, denied, unknown }
enum Phase: String { case ready, storing, saved, savedUnverified, duplicate, denied, unknown, invalidInput, cancelled, expired, protectionUnavailable }

final class CaptureSession {
    let envelope: Envelope
    private(set) var state: Phase = .ready
    private(set) var attempted = false
    init(envelope: Envelope) { self.envelope = envelope }

    // AppKit invokes the session only on its main thread. Cross-process replay
    // is prevented by the atomic launch claim, not this in-memory state.
    func submit(_ value: String, now: Int64, store: (Data) -> StoreOutcome) {
        guard state == .ready else { return }
        guard envelope.active(at: now) else { state = .expired; return }
        guard value == "ACTIVE054_NON_SECRET_INPUT_" + envelope.slotID else { state = .invalidInput; return }
        state = .storing
        attempted = true
        var bytes = Data(value.utf8)
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        switch store(bytes) {
        case .createdVerified: state = .saved
        case .createdUnverified: state = .savedUnverified
        case .duplicate: state = .duplicate
        case .denied: state = .denied
        case .unknown: state = .unknown
        }
    }
    func focusLost(hadInput: Bool) { if hadInput { cancel() } }
    func protectionFailed() { if state == .ready { state = .protectionUnavailable } }
    func cancel() { if state == .ready { state = .cancelled } }
    func tick(now: Int64) { if state == .ready && !envelope.active(at: now) { state = .expired } }
}
