import Foundation
import Darwin
import Security

// One content read; metadata-only revalidation, no token/config digest.
final class RecoveryFilePin {
    let path: URL
    let fingerprint: [Int64]
    let maximum: Int
    private let parents: [[Int64]]
    var identity: [[Int64]] { parents + [fingerprint] }
    private(set) var reads = 0
    private static func fingerprint(_ s: stat) -> [Int64] {
        [Int64(s.st_dev), Int64(s.st_ino), Int64(s.st_uid), Int64(s.st_mode), Int64(s.st_nlink), s.st_size,
         Int64(s.st_mtimespec.tv_sec), Int64(s.st_mtimespec.tv_nsec), Int64(s.st_ctimespec.tv_sec), Int64(s.st_ctimespec.tv_nsec)]
    }
    private static func fileOK(_ s: stat, maximum: Int) -> Bool {
        s.st_mode & S_IFMT == S_IFREG && s.st_uid == getuid() && s.st_nlink == 1
            && [0o400, 0o600].contains(Int(s.st_mode & 0o777)) && s.st_size > 0 && s.st_size <= maximum
    }
    private static func checkEntries(_ descriptors: [Int32], directory: URL) throws {
        let parts = directory.path.split(separator: "/").map(String.init)
        guard descriptors.count == parts.count + 1 else { throw CaptureError.unsafeFile }
        for index in parts.indices {
            var named = stat(), opened = stat()
            guard fstatat(descriptors[index], parts[index], &named, AT_SYMLINK_NOFOLLOW) == 0,
                  fstat(descriptors[index + 1], &opened) == 0,
                  named.st_mode & S_IFMT == S_IFDIR,
                  named.st_dev == opened.st_dev, named.st_ino == opened.st_ino,
                  named.st_uid == opened.st_uid, named.st_mode == opened.st_mode else { throw CaptureError.unsafeFile }
        }
    }
    private static func chain(_ directory: URL) throws -> ([Int32], [[Int64]]) {
        guard directory.path == directory.standardizedFileURL.path,
              directory.path == directory.resolvingSymlinksInPath().path else { throw CaptureError.unsafeFile }
        var descriptors: [Int32] = [], pins: [[Int64]] = []
        do {
            var fd = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard fd >= 0 else { throw CaptureError.unsafeFile }; descriptors.append(fd)
            var s = stat()
            guard fstat(fd, &s) == 0 else { throw CaptureError.unsafeFile }
            pins.append([Int64(s.st_dev), Int64(s.st_ino), Int64(s.st_uid), Int64(s.st_mode)])
            for part in directory.path.split(separator: "/") {
                fd = openat(fd, String(part), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                guard fd >= 0 else { throw CaptureError.unsafeFile }; descriptors.append(fd)
                guard fstat(fd, &s) == 0, s.st_mode & S_IFMT == S_IFDIR,
                      s.st_uid == 0 || s.st_uid == getuid(),
                      s.st_mode & 0o022 == 0 || s.st_uid == 0 && s.st_mode & S_ISVTX != 0 else { throw CaptureError.unsafeFile }
                pins.append([Int64(s.st_dev), Int64(s.st_ino), Int64(s.st_uid), Int64(s.st_mode)])
            }
            guard s.st_uid == getuid(), s.st_mode & 0o777 == 0o700 else { throw CaptureError.unsafeFile }
            try checkEntries(descriptors, directory: directory)
            return (descriptors, pins)
        } catch {
            descriptors.forEach { _ = close($0) }; throw error
        }
    }
    init(_ path: URL, maximum: Int = 16384) throws {
        guard [16384, 65536].contains(maximum) else { throw CaptureError.unsafeFile }
        self.maximum = maximum
        guard path.path == path.standardizedFileURL.path else { throw CaptureError.unsafeFile }
        self.path = path
        let (fds, pins) = try Self.chain(path.deletingLastPathComponent())
        defer { fds.forEach { _ = close($0) } }
        var s = stat()
        guard let fd = fds.last, fstatat(fd, path.lastPathComponent, &s, AT_SYMLINK_NOFOLLOW) == 0,
              Self.fileOK(s, maximum: maximum) else { throw CaptureError.unsafeFile }
        fingerprint = Self.fingerprint(s); parents = pins
    }
    func matches() -> Bool {
        guard let current = try? RecoveryFilePin(path, maximum: maximum) else { return false }
        return current.fingerprint == fingerprint && current.parents == parents
    }
    func read() throws -> Data {
        guard reads == 0 else { throw CaptureError.replay }
        let (fds, pins) = try Self.chain(path.deletingLastPathComponent())
        defer { fds.forEach { _ = close($0) } }
        guard pins == parents, let parent = fds.last else { throw CaptureError.unsafeFile }
        let fd = openat(parent, path.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw CaptureError.unsafeFile }; defer { _ = close(fd) }
        var s = stat()
        guard fstat(fd, &s) == 0, Self.fileOK(s, maximum: maximum), Self.fingerprint(s) == fingerprint, matches() else { throw CaptureError.unsafeFile }
        try Self.checkEntries(fds, directory: path.deletingLastPathComponent())
        var bytes = [UInt8](repeating: 0, count: Int(s.st_size))
        reads += 1
        let count = Darwin.read(fd, &bytes, bytes.count)
        defer { _ = bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        try Self.checkEntries(fds, directory: path.deletingLastPathComponent())
        guard count == bytes.count, fstat(fd, &s) == 0, Self.fingerprint(s) == fingerprint, matches() else { throw CaptureError.unsafeFile }
        return Data(bytes)
    }

    // Keep the complete directory chain open while creating a one-use public
    // record. A renamed/replaced parent cannot redirect the operation.
    static func directoryIdentity(_ path: URL) throws -> [Int64] {
        let (fds, pins) = try chain(path)
        defer { fds.forEach { _ = close($0) } }
        guard let identity = pins.last else { throw CaptureError.unsafeFile }
        return identity
    }
    static func writeExclusive(_ data: Data, to path: URL, expectedDirectory: [Int64]? = nil) throws {
        guard !data.isEmpty, data.count <= 16384,
              path.path == path.standardizedFileURL.path else { throw CaptureError.unsafeFile }
        let directory = path.deletingLastPathComponent()
        let (fds, _) = try chain(directory)
        defer { fds.forEach { _ = close($0) } }
        guard let parent = fds.last else { throw CaptureError.unsafeFile }
        if let expectedDirectory {
            var opened = stat()
            guard fstat(parent, &opened) == 0,
                  expectedDirectory == [Int64(opened.st_dev), Int64(opened.st_ino), Int64(opened.st_uid), Int64(opened.st_mode)] else { throw CaptureError.unsafeFile }
        }
        try checkEntries(fds, directory: directory)
        let fd = openat(parent, path.lastPathComponent, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else {
            if errno == EEXIST { throw CaptureError.replay }
            throw CaptureError.unsafeFile
        }
        defer { _ = close(fd) }
        let count = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!, $0.count) }
        var info = stat()
        guard count == data.count, fsync(fd) == 0, fstat(fd, &info) == 0,
              fileOK(info, maximum: 16384), fsync(parent) == 0 else { throw CaptureError.unsafeFile }
        try checkEntries(fds, directory: directory)
    }
}

enum RecoveryLateBinding {
    static let claimBytes = Data("One stage attempt consumed; no credentials.\n".utf8)
    static func rootIdentity(_ intent: RecoveryAuthorization) throws -> [Int64] {
        let identity = try RecoveryFilePin.directoryIdentity(URL(fileURLWithPath: intent.root))
        guard identity[0] == intent.rootDevice, identity[1] == intent.rootInode else { throw CaptureError.unsafeFile }
        return identity
    }
    static func load(intent: RecoveryAuthorization, codeHash: String, mode: RecoveryMode = .fixture,
                     requireCompletion: Bool = true) throws -> (RecoveryIDBinding, String) {
        let (binding, digest, _) = try pinned(intent: intent, codeHash: codeHash, mode: mode, requireCompletion: requireCompletion)
        return (binding, digest)
    }
    static func pinned(intent: RecoveryAuthorization, codeHash: String, mode: RecoveryMode = .fixture,
                       requireCompletion: Bool = true) throws -> (RecoveryIDBinding, String, [[Int64]]) {
        _ = try rootIdentity(intent)
        let pin = try RecoveryFilePin(URL(fileURLWithPath: intent.root).appendingPathComponent("provider-binding.json"))
        let bytes = try pin.read()
        let binding = try RecoveryIDBinding.decode(bytes, intent: intent, codeHash: codeHash)
        guard try binding.encode() == bytes, pin.matches() else { throw CaptureError.unsafeFile }
        var identity = pin.identity
        if requireCompletion {
            let claim = try RecoveryFilePin(URL(fileURLWithPath: intent.root).appendingPathComponent("bind.lifetime-attempt"))
            guard try claim.read() == claimBytes, claim.matches() else { throw CaptureError.invalidEnvelope }
            let complete = try RecoveryFilePin(URL(fileURLWithPath: intent.root).appendingPathComponent("bind.completion.json"))
            let object = try StrictJSON.object(complete.read())
            guard Set(object.keys) == ["version", "mode", "creationIntentID", "bindingSHA256", "codeHash", "confirmedAt", "rootDevice", "rootInode"],
                  StrictJSON.integer(object["version"]) == 1, object["mode"] as? String == mode.rawValue,
                  object["creationIntentID"] as? String == intent.creationIntentID,
                  object["bindingSHA256"] as? String == BridgeDigest.hex(bytes), object["codeHash"] as? String == codeHash,
                  StrictJSON.integer(object["rootDevice"]) == intent.rootDevice, StrictJSON.integer(object["rootInode"]) == intent.rootInode,
                  let confirmed = StrictJSON.integer(object["confirmedAt"]), confirmed >= binding.boundAt,
                  confirmed <= intent.captureDeadline, confirmed <= Int64(Date().timeIntervalSince1970),
                  complete.matches(), pin.matches() else { throw CaptureError.invalidEnvelope }
            identity += complete.identity + claim.identity
        }
        return (binding, BridgeDigest.hex(bytes), identity)
    }
    static func complete(intent: RecoveryAuthorization, codeHash: String, mode: RecoveryMode, now: Int64) throws {
        let claim = try RecoveryFilePin(URL(fileURLWithPath: intent.root).appendingPathComponent("bind.lifetime-attempt"))
        guard try claim.read() == claimBytes, claim.matches() else { throw CaptureError.invalidEnvelope }
        let (binding, digest) = try load(intent: intent, codeHash: codeHash, mode: mode, requireCompletion: false)
        guard now >= binding.boundAt, now <= intent.captureDeadline else { throw CaptureError.invalidEnvelope }
        let data = try JSONSerialization.data(withJSONObject: ["version": 1, "mode": mode.rawValue,
            "creationIntentID": intent.creationIntentID, "bindingSHA256": digest, "codeHash": codeHash,
            "confirmedAt": now, "rootDevice": intent.rootDevice, "rootInode": intent.rootInode], options: .sortedKeys)
        try RecoveryFilePin.writeExclusive(data,
            to: URL(fileURLWithPath: intent.root).appendingPathComponent("bind.completion.json"), expectedDirectory: rootIdentity(intent))
    }
    static func consume(_ stage: String, intent: RecoveryAuthorization) throws {
        guard ["bind", "capture", "adopt"].contains(stage) else { throw CaptureError.invalidEnvelope }
        try RecoveryFilePin.writeExclusive(claimBytes,
            to: URL(fileURLWithPath: intent.root).appendingPathComponent(stage + ".lifetime-attempt"), expectedDirectory: rootIdentity(intent))
    }
    static func save(_ binding: RecoveryIDBinding, intent: RecoveryAuthorization, codeHash: String) throws {
        let bytes = try binding.encode()
        _ = try RecoveryIDBinding.decode(bytes, intent: intent, codeHash: codeHash)
        try RecoveryFilePin.writeExclusive(bytes,
            to: URL(fileURLWithPath: intent.root).appendingPathComponent("provider-binding.json"), expectedDirectory: rootIdentity(intent))
    }
}

struct RecoveryStartupPins {
    let started: RecoveryFilePin, issued: RecoveryFilePin, operation: RecoveryFilePin
    let proof: RecoveryStartup
    static func open(intent: RecoveryAuthorization, action: RecoveryAction, mode: RecoveryMode,
                     codeHash: String, expectedNonce: String, now: Int64) throws -> RecoveryStartupPins {
        let root = URL(fileURLWithPath: intent.root)
        let run = action == .capture ? intent.captureRunID : intent.adoptRunID
        let directory = root.appendingPathComponent("op-" + run)
        let started = try RecoveryFilePin(root.appendingPathComponent("started-" + action.rawValue + ".json"))
        let issued = try RecoveryFilePin(directory.appendingPathComponent("operation.json.issued"))
        let operation = try RecoveryFilePin(directory.appendingPathComponent("operation.json"))
        let proof = try RecoveryStartup.validate(started: started.read(), issued: issued.read(), operation: operation.read(),
            mode: mode, action: action, runID: run, slotID: intent.slotID, codeHash: codeHash, expectedNonce: expectedNonce, now: now)
        guard started.matches(), issued.matches(), operation.matches() else { throw CaptureError.unsafeFile }
        return RecoveryStartupPins(started: started, issued: issued, operation: operation, proof: proof)
    }
    func matches() -> Bool { started.matches() && issued.matches() && operation.matches() }
    func admits(authority: RecoveryFilePin, bytes: Data) -> Bool {
        matches() && authority.identity == operation.identity && BridgeDigest.hex(bytes) == proof.operationSHA256
    }
}

struct RecoveryAdmission {
    let envelope: RecoveryEnvelope, scope: RecoveryScope, directory: URL
    let authority: RecoveryFilePin
    let auth: RecoveryFilePin?, ca: RecoveryFilePin?, receiptPin: RecoveryFilePin?, proofPin: RecoveryFilePin?
    let receipt: RecoveryReceipt?, creationWindow: ClosedRange<TimeInterval>?
    var completionPin: RecoveryFilePin? = nil
    var stageDeadline: Int64? = nil
    var startup: RecoveryStartupPins? = nil
    static func open(path: String, mode: RecoveryMode, action: RecoveryAction,
                     now: Int64, actualHash: String, scope: RecoveryScope, startup: RecoveryStartupPins? = nil) throws -> RecoveryAdmission {
        // Gate before URL/descriptor/auth/receipt/Keychain/network access.
        guard RecoveryReality.permits(mode) else { throw CaptureError.invalidEnvelope }
        let url = URL(fileURLWithPath: path), directory = url.deletingLastPathComponent()
        let run = String(directory.lastPathComponent.dropFirst(3))
        guard path == url.standardizedFileURL.path, url.lastPathComponent == "operation.json",
              directory.lastPathComponent == "op-" + run, scope.run(for: action, id: run),
              directory == scope.directory(run) else { throw CaptureError.invalidEnvelope }
        let authority = try RecoveryFilePin(url)
        let descriptor = try authority.read()
        let envelope = try RecoveryEnvelope.decode(descriptor, now: now, actualHash: actualHash, scope: scope, mode: mode, action: action)
        if let intent = scope.authorization {
            guard let startup, startup.admits(authority: authority, bytes: descriptor) else { throw CaptureError.invalidEnvelope }
            let (binding, digest, identity) = try RecoveryLateBinding.pinned(intent: intent, codeHash: actualHash, mode: mode)
            guard binding == scope.binding, digest == scope.bindingSHA256,
                  identity == scope.bindingIdentity, action != .duplicate else { throw CaptureError.invalidEnvelope }
            try RecoveryLateBinding.consume(action.rawValue, intent: intent)
        }
        guard run == envelope.runID, authority.matches() else { throw CaptureError.invalidEnvelope }
        try SafeMetadata.write(Data("One recovery operation attempt consumed. No credentials.\n".utf8),
            to: directory.appendingPathComponent("operation.attempt").path)
        var auth: RecoveryFilePin?, ca: RecoveryFilePin?, receiptPin: RecoveryFilePin?, proofPin: RecoveryFilePin?
        var receipt: RecoveryReceipt?, window: ClosedRange<TimeInterval>?
        var completionPin: RecoveryFilePin?, stageDeadline: Int64?
        if let intent = scope.authorization, action == .capture {
            guard let binding = scope.binding,
                  binding.admitsCapture(intent: intent, now: now, operationExpiry: envelope.expiresAt) else { throw CaptureError.invalidEnvelope }
            stageDeadline = intent.captureDeadline
        }
        if action == .adopt {
            let rp = try RecoveryFilePin(URL(fileURLWithPath: scope.root).appendingPathComponent("capture.receipt.json"))
            let pp = try RecoveryFilePin(URL(fileURLWithPath: scope.root).appendingPathComponent("capture.proof.json"))
            let rb = try rp.read(), pb = try pp.read(), r = try RecoveryReceipt.decode(rb)
            guard BridgeDigest.hex(rb) == envelope.receiptSHA256, BridgeDigest.hex(pb) == envelope.proofSHA256,
                  r.matches(envelope), r.savedAt >= scope.notBefore, r.savedAt <= now else { throw CaptureError.invalidEnvelope }
            let proof = try StrictJSON.object(pb)
            guard Set(proof.keys) == ["mode", "outcome", "secureInputObserved", "issuedAt", "expiresAt", "receiptSHA256"],
                  proof["mode"] as? String == mode.rawValue, proof["outcome"] as? String == "saved",
                  let secure = proof["secureInputObserved"] as? NSNumber, CFGetTypeID(secure) == CFBooleanGetTypeID(), secure.boolValue,
                  proof["receiptSHA256"] as? String == envelope.receiptSHA256,
                  let start = StrictJSON.integer(proof["issuedAt"]), let end = StrictJSON.integer(proof["expiresAt"]),
                  start >= scope.notBefore, start <= r.savedAt, end >= r.savedAt, end > start, end <= start + 300 else { throw CaptureError.invalidEnvelope }
            receiptPin = rp; proofPin = pp; receipt = r; window = Double(start)...Double(end)
            if let intent = scope.authorization, let binding = scope.binding {
                let cp = try RecoveryFilePin(URL(fileURLWithPath: scope.root).appendingPathComponent("capture.completion.json"))
                let cb = try cp.read(), completion = try StrictJSON.object(cb)
                guard BridgeDigest.hex(cb) == envelope.completionSHA256,
                      Set(completion.keys) == ["version", "captureRunID", "codeHash", "bindingSHA256", "receiptSHA256", "proofSHA256", "completedAt"],
                      StrictJSON.integer(completion["version"]) == 1,
                      completion["captureRunID"] as? String == scope.captureRunID,
                      completion["codeHash"] as? String == actualHash,
                      completion["bindingSHA256"] as? String == scope.bindingSHA256,
                      completion["receiptSHA256"] as? String == envelope.receiptSHA256,
                      completion["proofSHA256"] as? String == envelope.proofSHA256,
                      let completed = StrictJSON.integer(completion["completedAt"]), completed >= r.savedAt,
                      binding.admitsAdoption(intent: intent, captureCompletedAt: completed,
                    now: now, operationExpiry: envelope.expiresAt) else { throw CaptureError.invalidEnvelope }
                completionPin = cp
                stageDeadline = intent.adoptDeadline(captureCompletedAt: completed)
            }
            auth = try RecoveryFilePin(mode == .fixture ? directory.appendingPathComponent("synthetic-auth.json") : RecoveryReality.authPath(), maximum: 65536)
        }
        if mode == .fixture {
            let pin = try RecoveryFilePin(directory.appendingPathComponent("fixture-ca.pem"))
            let bytes = try pin.read()
            guard BridgeDigest.hex(bytes) == envelope.caSHA256, let text = String(data: bytes, encoding: .utf8) else { throw CaptureError.invalidEnvelope }
            let lines = text.split(whereSeparator: { $0.isNewline })
            guard lines.first == "-----BEGIN CERTIFICATE-----", lines.last == "-----END CERTIFICATE-----",
                  let der = Data(base64Encoded: lines.dropFirst().dropLast().joined()),
                  SecCertificateCreateWithData(nil, der as CFData) != nil else { throw CaptureError.invalidEnvelope }
            ca = pin
        }
        return RecoveryAdmission(envelope: envelope, scope: scope, directory: directory, authority: authority,
            auth: auth, ca: ca, receiptPin: receiptPin, proofPin: proofPin, receipt: receipt, creationWindow: window,
            completionPin: completionPin, stageDeadline: stageDeadline, startup: startup)
    }
    func revalidate(now: Int64) -> Bool {
        RecoveryReality.permits(envelope.mode) && envelope.active(at: now) && authority.matches()
            && (auth?.matches() ?? true) && (ca?.matches() ?? true) && (receiptPin?.matches() ?? true) && (proofPin?.matches() ?? true)
            && (completionPin?.matches() ?? true) && (stageDeadline.map { envelope.expiresAt + 30 <= $0 && now < $0 } ?? true)
            && (startup?.matches() ?? true)
            && (try? RecoveryScope.current(mode: envelope.mode)) == scope
            && (try? NativeIdentity.currentHash()) == envelope.codeHash
    }

    var confirmationSummary: String {
        let e = envelope
        let receipt = RecoveryReceipt(mode: e.mode, captureRunID: e.captureRunID, slotID: e.slotID,
            providerKeyID: e.providerKeyID, codeHash: e.codeHash, savedAt: 1, persistentReference: Data([1]))
        let intent = scope.authorization
        let provider = intent.map { "Provider owner: \($0.ownerID)\nOrganization: \($0.organizationID)\nProvider project: \($0.providerProjectID)" }
            ?? "Historical synthetic fixture (no actual authority)"
        let expiry = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(e.expiresAt)))
        let budget = e.action == .capture
            ? "Budget: 1 add; 1 returned-reference comparison; 0 auth reads; 0 requests."
            : "Budget: 1 auth read; 1 exact reference/backend check; 1 attribute query; 1 data query; 3 requests; 1 upsert."
        return "Operation: \(e.action.rawValue.uppercased()) — \(e.mode.rawValue.uppercased())\n\(provider)\nPublic key ID: \(e.providerKeyID)\nKeychain backend: current OS user's login.keychain-db\nService: \(receipt.service)\nAccount: \(receipt.account)\nLabel: \(receipt.label)\nConsumer actor: \(AdoptionPolicy.actorID)\nConsumer project: \(ConsumerTarget.projectID)\nEnvironment: \(ConsumerTarget.environmentID)\nService ID: \(ConsumerTarget.serviceID)\nVariable: OPENAI_API_KEY (skipDeploys=true)\nExpires (UTC): \(expiry)\n\(budget)\n\(e.mode == .fixture ? "Public synthetic data only; loopback fixture endpoint." : "No deployment or model call is authorized.")"
    }
}

