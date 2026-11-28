import Foundation
import CoreFoundation
import Darwin
import Security

// Public-only composition model. There is no live endpoint, CLI auth-store or
// Keychain route. A0's consumed token/grant cannot be supplied to this module.
enum AdoptionStage: String { case actor, target, upsert }
enum ConsumerFlowPhase: String {
    case ready, processing, fixtureAccepted, expired, authRejected
    case preflightDenied, deliveryUnknown, valueRejected, blocked, cancelled
}
struct AdoptionReply {
    let clean: Bool
    let status: Int
    let body: Data
    let childLaunched: Bool
}

struct AdoptionEnvelope {
    let runID: String, slotID: String
    let issuedAt: Int64, expiresAt: Int64
    let codeHash: String, endpoint: String
    let authSHA256: String, caSHA256: String, curlSHA256: String, curlCodeHash: String

    static func decode(_ bytes: Data, now: Int64, actualHash: String) throws -> AdoptionEnvelope {
        let o = try StrictJSON.object(bytes)
        let keys: Set<String> = ["version", "mode", "operation", "runID", "slotID", "issuedAt", "expiresAt",
            "codeHash", "endpoint", "authSHA256", "caSHA256", "curlSHA256", "curlCodeHash",
            "actorID", "consumer", "projectID", "environmentID", "serviceID", "variable"]
        guard Set(o.keys) == keys, StrictJSON.integer(o["version"]) == 1,
              o["mode"] as? String == "qualification", o["operation"] as? String == "native-adoption",
              o["consumer"] as? String == "railway-production-openai-key",
              o["actorID"] as? String == AdoptionPolicy.actorID,
              o["projectID"] as? String == ConsumerTarget.projectID,
              o["environmentID"] as? String == ConsumerTarget.environmentID,
              o["serviceID"] as? String == ConsumerTarget.serviceID, o["variable"] as? String == "OPENAI_API_KEY",
              let run = o["runID"] as? String, BridgeDigest.uuid(run),
              let slot = o["slotID"] as? String, BridgeDigest.uuid(slot), run != slot,
              let issued = StrictJSON.integer(o["issuedAt"]), let expiry = StrictJSON.integer(o["expiresAt"]),
              now > 300, now < Int64.max - 3600, issued <= now, issued >= now - 300,
              expiry > now, expiry <= issued + 300,
              let code = o["codeHash"] as? String, BridgeDigest.valid(code, count: 40), code == actualHash,
              let endpoint = o["endpoint"] as? String, HttpEnvelope.validEndpoint(endpoint),
              let auth = o["authSHA256"] as? String, BridgeDigest.valid(auth, count: 64),
              let ca = o["caSHA256"] as? String, BridgeDigest.valid(ca, count: 64),
              let curl = o["curlSHA256"] as? String, BridgeDigest.valid(curl, count: 64),
              let curlCode = o["curlCodeHash"] as? String, BridgeDigest.valid(curlCode, count: 40) else {
            throw CaptureError.invalidEnvelope
        }
        return AdoptionEnvelope(runID: run, slotID: slot, issuedAt: issued, expiresAt: expiry, codeHash: code,
            endpoint: endpoint, authSHA256: auth, caSHA256: ca, curlSHA256: curl, curlCodeHash: curlCode)
    }
    func active(at now: Int64) -> Bool { now >= issuedAt && now < expiresAt }
}

enum AdoptionPolicy {
    static let actorID = "3d2dd121-1e81-4525-9532-a6b46bf06226"
    static func body(stage: AdoptionStage, value: Data?, slotID: String) throws -> Data {
        guard BridgeDigest.uuid(slotID) else { throw CaptureError.invalidEnvelope }
        let object: [String: Any]
        switch stage {
        case .actor:
            guard value == nil else { throw CaptureError.invalidEnvelope }
            object = ["query": "query Active054Actor { me { id } }", "variables": [:] as [String: String]]
        case .target:
            guard value == nil else { throw CaptureError.invalidEnvelope }
            object = ["query": "query Active054Target($projectID: String!, $environmentID: String!, $serviceID: String!) { project(id: $projectID) { id } environment(id: $environmentID, projectId: $projectID) { id canAccess } serviceInstance(environmentId: $environmentID, serviceId: $serviceID) { id serviceId environmentId } }",
                "variables": ["projectID": ConsumerTarget.projectID, "environmentID": ConsumerTarget.environmentID, "serviceID": ConsumerTarget.serviceID]]
        case .upsert:
            guard let value, value == Data(("ACTIVE054_NON_SECRET_INPUT_" + slotID).utf8) else { throw CaptureError.invalidEnvelope }
            object = ["operationName": "Active054VariableUpsert",
                "query": "mutation Active054VariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }",
                "variables": ["input": ["projectId": ConsumerTarget.projectID, "environmentId": ConsumerTarget.environmentID,
                    "serviceId": ConsumerTarget.serviceID, "name": "OPENAI_API_KEY",
                    "value": String(decoding: value, as: UTF8.self), "skipDeploys": true]]]
        }
        return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    }
    static func acceptsActor(_ bytes: Data) -> Bool {
        guard let o = try? StrictJSON.object(bytes, maximum: 4096), Set(o.keys) == ["data"],
              let data = o["data"] as? [String: Any], Set(data.keys) == ["me"],
              let me = data["me"] as? [String: Any], Set(me.keys) == ["id"] else { return false }
        return me["id"] as? String == actorID
    }
    static func acceptsTarget(_ bytes: Data) -> Bool {
        guard let o = try? StrictJSON.object(bytes, maximum: 4096), Set(o.keys) == ["data"],
              let data = o["data"] as? [String: Any], Set(data.keys) == ["project", "environment", "serviceInstance"],
              let project = data["project"] as? [String: Any], Set(project.keys) == ["id"],
              project["id"] as? String == ConsumerTarget.projectID,
              let environment = data["environment"] as? [String: Any], Set(environment.keys) == ["id", "canAccess"],
              environment["id"] as? String == ConsumerTarget.environmentID,
              let access = environment["canAccess"] as? NSNumber, CFGetTypeID(access) == CFBooleanGetTypeID(), access.boolValue,
              let instance = data["serviceInstance"] as? [String: Any], Set(instance.keys) == ["id", "serviceId", "environmentId"],
              instance["serviceId"] as? String == ConsumerTarget.serviceID,
              instance["environmentId"] as? String == ConsumerTarget.environmentID,
              let id = instance["id"] as? String, BridgeDigest.uuid(id) else { return false }
        return true
    }
}

final class ConsumerFlowSession {
    let envelope: AdoptionEnvelope
    private(set) var state: ConsumerFlowPhase = .ready
    private(set) var authAttempts = 0, valueAttempts = 0, transportAttempts = 0, curlChildren = 0
    init(envelope: AdoptionEnvelope) { self.envelope = envelope }
    func cancel() { if state == .ready { state = .cancelled } }
    func run(now: () -> Int64, validate: () -> Bool, auth: () -> Data?, value: () -> Data?,
             send: (AdoptionStage, Data?, SyntheticAuth) -> AdoptionReply) {
        guard state == .ready else { return }
        state = .processing
        func active(_ selected: SyntheticAuth? = nil) -> Bool {
            guard envelope.active(at: now()), selected?.active(at: now(), operationExpiry: envelope.expiresAt) ?? true else {
                state = .expired; return false
            }
            guard validate() else { state = .blocked; return false }
            return true
        }
        guard active() else { return }
        authAttempts += 1
        guard var authBytes = auth() else { state = .authRejected; return }
        let selected = BridgeDigest.hex(authBytes) == envelope.authSHA256
            ? try? SyntheticAuth.decode(authBytes, now: now(), operationExpiry: envelope.expiresAt) : nil
        authBytes.resetBytes(in: 0..<authBytes.count)
        guard let selected else { state = .authRejected; return }
        for stage in [AdoptionStage.actor, .target] {
            guard active(selected) else { return }
            transportAttempts += 1
            let reply = send(stage, nil, selected)
            if reply.childLaunched { curlChildren += 1 }
            guard reply.childLaunched else { state = .blocked; return }
            guard reply.clean else { state = .deliveryUnknown; return }
            guard reply.status == 200 else {
                state = [401, 403].contains(reply.status) ? .preflightDenied : .deliveryUnknown; return
            }
            guard stage == .actor ? AdoptionPolicy.acceptsActor(reply.body) : AdoptionPolicy.acceptsTarget(reply.body) else {
                state = .preflightDenied; return
            }
        }
        guard active(selected) else { return }
        valueAttempts += 1
        guard var bytes = value() else { state = .valueRejected; return }
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        guard bytes == Data(("ACTIVE054_NON_SECRET_INPUT_" + envelope.slotID).utf8) else { state = .valueRejected; return }
        guard active(selected) else { return }
        transportAttempts += 1
        let reply = send(.upsert, bytes, selected)
        if reply.childLaunched { curlChildren += 1 }
        guard reply.childLaunched else { state = .blocked; return }
        state = reply.clean && HttpPolicy.accepted(exit: 0, status: reply.status, body: reply.body)
            ? .fixtureAccepted : .deliveryUnknown
    }
}

struct AdoptionScope: Equatable {
    let operationRoot: String, slotID: String
    let notBefore: Int64
    let runIDs: [String]
    static func decode(_ o: [String: Any]) throws -> AdoptionScope {
        guard Set(o.keys) == ["operationRoot", "slotID", "notBefore", "runIDs"],
              let root = o["operationRoot"] as? String, root.hasPrefix("/"),
              URL(fileURLWithPath: root).standardizedFileURL.path == root,
              let slot = o["slotID"] as? String, BridgeDigest.uuid(slot),
              let start = StrictJSON.integer(o["notBefore"]), start > 0,
              let ids = o["runIDs"] as? [String], ids.count == 32, Set(ids).count == 32,
              ids.allSatisfy({ BridgeDigest.uuid($0) && $0 != slot }) else { throw CaptureError.invalidEnvelope }
        return AdoptionScope(operationRoot: root, slotID: slot, notBefore: start, runIDs: ids)
    }
    static func current() throws -> AdoptionScope {
        let bundle = Bundle.main
        guard bundle.bundleURL.pathExtension == "app",
              bundle.bundleIdentifier == "com.emorapy.active054.adoption-qualification" else { throw CaptureError.invalidEnvelope }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              let o = bundle.object(forInfoDictionaryKey: "EMORAPYAdoptionScope") as? [String: Any] else { throw CaptureError.invalidEnvelope }
        return try decode(o)
    }
    func admits(_ envelope: AdoptionEnvelope, directory: URL) -> Bool {
        envelope.slotID == slotID && envelope.issuedAt >= notBefore && runIDs.contains(envelope.runID)
            && directory.path == operationRoot + "/adoption-op-" + envelope.runID
    }
}

// A new public fixture read: stable descriptor traversal, one content read,
// metadata-only revalidation. This is not an actual CLI-auth reader.
final class AdoptionFilePin {
    let path: URL
    let fingerprint: [Int64]
    private let parents: [[Int64]]
    private(set) var reads = 0
    private static func fingerprint(_ s: stat) -> [Int64] {
        [Int64(s.st_dev), Int64(s.st_ino), Int64(s.st_uid), Int64(s.st_mode), Int64(s.st_nlink), s.st_size,
         Int64(s.st_mtimespec.tv_sec), Int64(s.st_mtimespec.tv_nsec), Int64(s.st_ctimespec.tv_sec), Int64(s.st_ctimespec.tv_nsec)]
    }
    private static func fileOK(_ s: stat) -> Bool {
        s.st_mode & S_IFMT == S_IFREG && s.st_uid == getuid() && s.st_nlink == 1
            && [0o400, 0o600].contains(Int(s.st_mode & 0o777)) && s.st_size > 0 && s.st_size <= 16384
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
    init(_ path: URL) throws {
        guard path.path == path.standardizedFileURL.path else { throw CaptureError.unsafeFile }
        self.path = path
        let (fds, pins) = try Self.chain(path.deletingLastPathComponent())
        defer { fds.forEach { _ = close($0) } }
        var s = stat()
        guard let fd = fds.last, fstatat(fd, path.lastPathComponent, &s, AT_SYMLINK_NOFOLLOW) == 0,
              Self.fileOK(s) else { throw CaptureError.unsafeFile }
        fingerprint = Self.fingerprint(s); parents = pins
    }
    func matches() -> Bool {
        guard let current = try? AdoptionFilePin(path) else { return false }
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
        guard fstat(fd, &s) == 0, Self.fileOK(s), Self.fingerprint(s) == fingerprint, matches() else { throw CaptureError.unsafeFile }
        try Self.checkEntries(fds, directory: path.deletingLastPathComponent())
        var bytes = [UInt8](repeating: 0, count: Int(s.st_size))
        reads += 1
        let count = Darwin.read(fd, &bytes, bytes.count)
        defer { _ = bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        try Self.checkEntries(fds, directory: path.deletingLastPathComponent())
        guard count == bytes.count, fstat(fd, &s) == 0, Self.fingerprint(s) == fingerprint, matches() else { throw CaptureError.unsafeFile }
        return Data(bytes)
    }
}

struct AdoptionAdmission {
    let envelope: AdoptionEnvelope, scope: AdoptionScope
    let directory: URL
    let authority: AdoptionFilePin, auth: AdoptionFilePin, ca: AdoptionFilePin, value: AdoptionFilePin
    static func open(path: String, actualHash: String, now: Int64, scope: AdoptionScope) throws -> AdoptionAdmission {
        let url = URL(fileURLWithPath: path)
        guard path == url.standardizedFileURL.path, url.lastPathComponent == "operation.json" else { throw CaptureError.unsafeFile }
        let directory = url.deletingLastPathComponent()
        // Check the sealed root/run before even reading an operation descriptor.
        // An alternate operation.json cannot become a discovery/read primitive.
        let prefix = "adoption-op-"
        guard directory.lastPathComponent.hasPrefix(prefix) else { throw CaptureError.unsafeFile }
        let runID = String(directory.lastPathComponent.dropFirst(prefix.count))
        guard scope.runIDs.contains(runID), directory.path == scope.operationRoot + "/" + prefix + runID else {
            throw CaptureError.invalidEnvelope
        }
        let authority = try AdoptionFilePin(url)
        let envelope = try AdoptionEnvelope.decode(authority.read(), now: now, actualHash: actualHash)
        guard scope.admits(envelope, directory: directory), authority.matches() else { throw CaptureError.invalidEnvelope }
        try SafeMetadata.write(Data("Public-only adoption attempt consumed; no credential data.\n".utf8),
            to: directory.appendingPathComponent("adoption.attempt").path)
        let auth = try AdoptionFilePin(directory.appendingPathComponent("synthetic-auth.json"))
        let ca = try AdoptionFilePin(directory.appendingPathComponent("fixture-ca.pem"))
        let value = try AdoptionFilePin(directory.appendingPathComponent("synthetic-value.txt"))
        let caData = try ca.read()
        guard BridgeDigest.hex(caData) == envelope.caSHA256, let text = String(data: caData, encoding: .utf8) else { throw CaptureError.invalidEnvelope }
        let lines = text.split(whereSeparator: { $0.isNewline })
        guard lines.first == "-----BEGIN CERTIFICATE-----", lines.last == "-----END CERTIFICATE-----",
              let der = Data(base64Encoded: lines.dropFirst().dropLast().joined()),
              SecCertificateCreateWithData(nil, der as CFData) != nil else { throw CaptureError.invalidEnvelope }
        return AdoptionAdmission(envelope: envelope, scope: scope, directory: directory, authority: authority, auth: auth, ca: ca, value: value)
    }
    func revalidate(now: Int64) -> Bool {
        envelope.active(at: now) && authority.matches() && auth.matches() && ca.matches() && value.matches()
            && (try? AdoptionScope.current()) == scope && (try? NativeIdentity.currentHash()) == envelope.codeHash
    }
}
