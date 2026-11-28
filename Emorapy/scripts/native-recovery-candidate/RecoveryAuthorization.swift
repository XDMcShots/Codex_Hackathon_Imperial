import Foundation
import CoreFoundation

// A single sealed creation intent. The descriptor is policy input, never an
// execution grant by itself; RecoveryReality.actual remains source-disabled.
struct RecoveryAuthorization: Equatable {
    static let organization = "org-9x4uYfvvTLaXREgLZMk9E5yc"
    static let providerProject = "proj_X1ft95CmDefkPHYJysDWBKBg"
    static let maximumCaptureWindow: Int64 = 1800
    static let maximumOverallWindow: Int64 = 3600
    static let maximumOperationWindow: Int64 = 300
    static let cleanupReserve: Int64 = 30

    let root: String
    let slotID: String
    let captureRunID: String
    let adoptRunID: String
    let creationIntentID: String
    let ownerID: String
    let organizationID: String
    let providerProjectID: String
    let rootDevice: Int64
    let rootInode: Int64
    let grantedAt: Int64
    let captureDeadline: Int64
    let overallDeadline: Int64

    private init(root: String, slotID: String, captureRunID: String, adoptRunID: String,
                 creationIntentID: String, ownerID: String, organizationID: String,
                 providerProjectID: String, rootDevice: Int64, rootInode: Int64,
                 grantedAt: Int64, captureDeadline: Int64, overallDeadline: Int64) {
        self.root = root
        self.slotID = slotID
        self.captureRunID = captureRunID
        self.adoptRunID = adoptRunID
        self.creationIntentID = creationIntentID
        self.ownerID = ownerID
        self.organizationID = organizationID
        self.providerProjectID = providerProjectID
        self.rootDevice = rootDevice
        self.rootInode = rootInode
        self.grantedAt = grantedAt
        self.captureDeadline = captureDeadline
        self.overallDeadline = overallDeadline
    }

    static func validOwnerID(_ value: String) -> Bool {
        let prefix: String
        if value.hasPrefix("user-") { prefix = "user-" }
        else if value.hasPrefix("user_") { prefix = "user_" }
        else { return false }
        let suffix = value.dropFirst(prefix.count).utf8
        return (8...80).contains(suffix.count) && suffix.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
        }
    }

    static func decode(_ data: Data) throws -> RecoveryAuthorization {
        try decode(StrictJSON.object(data))
    }

    static func decode(_ object: [String: Any]) throws -> RecoveryAuthorization {
        let keys: Set<String> = [
            "version", "root", "slotID", "captureRunID", "adoptRunID", "creationIntentID",
            "ownerID", "organizationID", "providerProjectID", "rootDevice", "rootInode",
            "grantedAt", "captureDeadline", "overallDeadline"
        ]
        guard Set(object.keys) == keys,
              StrictJSON.integer(object["version"]) == 1,
              let root = object["root"] as? String,
              root.hasPrefix("/"), root != "/",
              URL(fileURLWithPath: root).standardizedFileURL.path == root,
              root.utf8.allSatisfy({ $0 >= 0x20 && $0 != 0x7f }),
              let slot = object["slotID"] as? String, BridgeDigest.uuid(slot),
              let capture = object["captureRunID"] as? String, BridgeDigest.uuid(capture),
              let adopt = object["adoptRunID"] as? String, BridgeDigest.uuid(adopt),
              let intent = object["creationIntentID"] as? String, BridgeDigest.uuid(intent),
              Set([slot, capture, adopt, intent]).count == 4,
              let owner = object["ownerID"] as? String, validOwnerID(owner),
              let organization = object["organizationID"] as? String, organization == Self.organization,
              let project = object["providerProjectID"] as? String, project == Self.providerProject,
              let rootDevice = StrictJSON.integer(object["rootDevice"]), rootDevice > 0,
              let rootInode = StrictJSON.integer(object["rootInode"]), rootInode > 0,
              let granted = StrictJSON.integer(object["grantedAt"]),
              granted > 0, granted <= Int64.max - maximumOverallWindow,
              let captureEnd = StrictJSON.integer(object["captureDeadline"]),
              captureEnd > granted, captureEnd <= granted + maximumCaptureWindow,
              let overallEnd = StrictJSON.integer(object["overallDeadline"]),
              overallEnd > captureEnd, overallEnd <= granted + maximumOverallWindow else {
            throw CaptureError.invalidEnvelope
        }
        return RecoveryAuthorization(root: root, slotID: slot, captureRunID: capture,
            adoptRunID: adopt, creationIntentID: intent, ownerID: owner,
            organizationID: organization, providerProjectID: project,
            rootDevice: rootDevice, rootInode: rootInode,
            grantedAt: granted, captureDeadline: captureEnd, overallDeadline: overallEnd)
    }

    func encode() throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "version": 1,
            "root": root,
            "slotID": slotID,
            "captureRunID": captureRunID,
            "adoptRunID": adoptRunID,
            "creationIntentID": creationIntentID,
            "ownerID": ownerID,
            "organizationID": organizationID,
            "providerProjectID": providerProjectID,
            "rootDevice": rootDevice,
            "rootInode": rootInode,
            "grantedAt": grantedAt,
            "captureDeadline": captureDeadline,
            "overallDeadline": overallDeadline
        ], options: [.sortedKeys, .withoutEscapingSlashes])
    }

    func digest() throws -> String { BridgeDigest.hex(try encode()) }

    func adoptDeadline(captureCompletedAt: Int64) -> Int64? {
        guard captureCompletedAt >= grantedAt, captureCompletedAt <= captureDeadline,
              captureCompletedAt <= Int64.max - Self.maximumCaptureWindow else { return nil }
        return min(captureCompletedAt + Self.maximumCaptureWindow, overallDeadline)
    }

    func latestCaptureStart() -> Int64? {
        guard captureDeadline >= Self.maximumOperationWindow + Self.cleanupReserve else { return nil }
        return captureDeadline - Self.maximumOperationWindow - Self.cleanupReserve
    }

    func latestAdoptStart(captureCompletedAt: Int64) -> Int64? {
        guard let deadline = adoptDeadline(captureCompletedAt: captureCompletedAt),
              deadline >= Self.maximumOperationWindow + Self.cleanupReserve else { return nil }
        let latest = deadline - Self.maximumOperationWindow - Self.cleanupReserve
        return latest >= captureCompletedAt ? latest : nil
    }

    func valid(at now: Int64, action: RecoveryAction, operationExpiry: Int64,
               captureCompletedAt: Int64? = nil) -> Bool {
        switch action {
        case .capture:
            guard now >= grantedAt, let latest = latestCaptureStart(), now <= latest else { return false }
            return operationFits(start: now, expiry: operationExpiry, deadline: captureDeadline)
        case .adopt:
            guard let completed = captureCompletedAt, now >= completed,
                  let deadline = adoptDeadline(captureCompletedAt: completed),
                  let latest = latestAdoptStart(captureCompletedAt: completed), now <= latest else { return false }
            return operationFits(start: now, expiry: operationExpiry, deadline: deadline)
        case .duplicate:
            return false
        }
    }

    private func operationFits(start: Int64, expiry: Int64, deadline: Int64) -> Bool {
        guard start > 0, start <= Int64.max - Self.maximumOperationWindow,
              deadline >= Self.cleanupReserve,
              expiry > start, expiry <= start + Self.maximumOperationWindow,
              expiry <= deadline - Self.cleanupReserve else { return false }
        return true
    }
}

// The binding records only public metadata. Its root-level persistence must be
// exclusive; this value type cannot turn a repeated write into a new grant.
struct RecoveryIDBinding: Equatable {
    let creationIntentID: String
    let intentDigest: String
    let codeHash: String
    let providerKeyID: String
    let boundAt: Int64
    let operatorAttested: Bool

    private init(creationIntentID: String, intentDigest: String, codeHash: String,
                 providerKeyID: String, boundAt: Int64, operatorAttested: Bool) {
        self.creationIntentID = creationIntentID
        self.intentDigest = intentDigest
        self.codeHash = codeHash
        self.providerKeyID = providerKeyID
        self.boundAt = boundAt
        self.operatorAttested = operatorAttested
    }

    static func validProviderKeyID(_ value: String) -> Bool {
        let prefix = "key_"
        guard value.hasPrefix(prefix) else { return false }
        let suffix = value.dropFirst(prefix.count).utf8
        return (8...80).contains(suffix.count) && suffix.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
        }
    }

    static func create(providerKeyID: String, operatorAttested: Bool,
                       intent: RecoveryAuthorization, codeHash: String, now: Int64) throws -> RecoveryIDBinding {
        guard operatorAttested, validProviderKeyID(providerKeyID), BridgeDigest.valid(codeHash, count: 40),
              now >= intent.grantedAt, now <= intent.captureDeadline,
              let latestCapture = intent.latestCaptureStart(), now <= latestCapture else {
            throw CaptureError.invalidEnvelope
        }
        return RecoveryIDBinding(creationIntentID: intent.creationIntentID,
            intentDigest: try intent.digest(), codeHash: codeHash, providerKeyID: providerKeyID,
            boundAt: now, operatorAttested: true)
    }

    static func decode(_ data: Data, intent: RecoveryAuthorization, codeHash: String) throws -> RecoveryIDBinding {
        try decode(StrictJSON.object(data), intent: intent, codeHash: codeHash)
    }

    static func decode(_ object: [String: Any], intent: RecoveryAuthorization,
                       codeHash expectedCodeHash: String) throws -> RecoveryIDBinding {
        let keys: Set<String> = [
            "version", "creationIntentID", "intentDigest", "codeHash", "providerKeyID", "boundAt", "operatorAttested"
        ]
        guard Set(object.keys) == keys,
              StrictJSON.integer(object["version"]) == 1,
              let creationIntentID = object["creationIntentID"] as? String,
              creationIntentID == intent.creationIntentID,
              let intentDigest = object["intentDigest"] as? String,
              BridgeDigest.valid(intentDigest, count: 64), intentDigest == (try intent.digest()),
              let codeHash = object["codeHash"] as? String,
              BridgeDigest.valid(codeHash, count: 40), codeHash == expectedCodeHash,
              let providerKeyID = object["providerKeyID"] as? String, validProviderKeyID(providerKeyID),
              let boundAt = StrictJSON.integer(object["boundAt"]),
              boundAt >= intent.grantedAt,
              let latestCapture = intent.latestCaptureStart(), boundAt <= latestCapture,
              let attestedNumber = object["operatorAttested"] as? NSNumber,
              CFGetTypeID(attestedNumber) == CFBooleanGetTypeID(), attestedNumber.boolValue else {
            throw CaptureError.invalidEnvelope
        }
        return RecoveryIDBinding(creationIntentID: creationIntentID, intentDigest: intentDigest,
            codeHash: codeHash, providerKeyID: providerKeyID, boundAt: boundAt, operatorAttested: true)
    }

    func encode() throws -> Data {
        guard BridgeDigest.uuid(creationIntentID), BridgeDigest.valid(intentDigest, count: 64),
              BridgeDigest.valid(codeHash, count: 40), Self.validProviderKeyID(providerKeyID),
              boundAt > 0, operatorAttested else { throw CaptureError.invalidEnvelope }
        return try JSONSerialization.data(withJSONObject: [
            "version": 1,
            "creationIntentID": creationIntentID,
            "intentDigest": intentDigest,
            "codeHash": codeHash,
            "providerKeyID": providerKeyID,
            "boundAt": boundAt,
            "operatorAttested": true
        ], options: [.sortedKeys, .withoutEscapingSlashes])
    }

    func digest() throws -> String { BridgeDigest.hex(try encode()) }

    func matches(intent: RecoveryAuthorization, codeHash expectedCodeHash: String) -> Bool {
        creationIntentID == intent.creationIntentID
            && (try? intent.digest()) == intentDigest
            && codeHash == expectedCodeHash
            && BridgeDigest.valid(codeHash, count: 40)
            && Self.validProviderKeyID(providerKeyID)
            && boundAt >= intent.grantedAt
            && intent.latestCaptureStart().map { boundAt <= $0 } == true
            && operatorAttested
    }

    func admitsCapture(intent: RecoveryAuthorization, now: Int64, operationExpiry: Int64) -> Bool {
        matches(intent: intent, codeHash: codeHash)
            && now >= boundAt
            && intent.valid(at: now, action: .capture, operationExpiry: operationExpiry)
    }

    func admitsAdoption(intent: RecoveryAuthorization, captureCompletedAt: Int64,
                        now: Int64, operationExpiry: Int64) -> Bool {
        matches(intent: intent, codeHash: codeHash)
            && captureCompletedAt >= boundAt
            && captureCompletedAt <= intent.captureDeadline
            && now >= captureCompletedAt
            && intent.valid(at: now, action: .adopt, operationExpiry: operationExpiry,
                captureCompletedAt: captureCompletedAt)
    }
}

enum RecoveryConsentState: String { case awaiting, confirmed, cancelled, expired }

// Public startup metadata binds the first descriptor to the process that
// acknowledged this desktop launch. It grants no auth or item access itself.
struct RecoveryStartup {
    let nonce: String, operationSHA256: String
    static func validate(started: Data, issued: Data, operation: Data,
                         mode: RecoveryMode, action: RecoveryAction, runID: String,
                         slotID: String, codeHash: String, expectedNonce: String,
                         now: Int64) throws -> RecoveryStartup {
        let s = try StrictJSON.object(started), i = try StrictJSON.object(issued), o = try StrictJSON.object(operation)
        let base: Set<String> = ["version", "mode", "action", "runID", "slotID", "codeHash"]
        guard action != .duplicate, BridgeDigest.uuid(expectedNonce), BridgeDigest.uuid(runID), BridgeDigest.uuid(slotID),
              BridgeDigest.valid(codeHash, count: 40),
              Set(s.keys) == base.union(["startedAt", "startupNonce"]),
              Set(i.keys) == base.union(["startupNonce", "startedSHA256", "operationSHA256", "issuedAt"]),
              [s,i,o].allSatisfy({ object in
                  StrictJSON.integer(object["version"]) == 1 && object["mode"] as? String == mode.rawValue
                    && object["action"] as? String == action.rawValue && object["runID"] as? String == runID
                    && object["slotID"] as? String == slotID && object["codeHash"] as? String == codeHash
                    && object["startupNonce"] as? String == expectedNonce
              }),
              let start = StrictJSON.integer(s["startedAt"]), start > 0, now >= start, now - start <= 5,
              let issuedAt = StrictJSON.integer(i["issuedAt"]), issuedAt >= start, issuedAt <= now,
              StrictJSON.integer(o["issuedAt"]) == issuedAt,
              i["startedSHA256"] as? String == BridgeDigest.hex(started),
              i["operationSHA256"] as? String == BridgeDigest.hex(operation) else { throw CaptureError.invalidEnvelope }
        return RecoveryStartup(nonce: expectedNonce, operationSHA256: BridgeDigest.hex(operation))
    }
}

struct RecoveryConsent: Equatable {
    private(set) var state: RecoveryConsentState = .awaiting
    private(set) var expiresAt: Int64?

    init(expiresAt: Int64? = nil) { self.expiresAt = expiresAt }

    mutating func confirm(now: Int64, expiresAt: Int64) -> Bool {
        guard state == .awaiting else { return false }
        if let fixedExpiry = self.expiresAt, fixedExpiry != expiresAt {
            state = .expired
            return false
        }
        guard now > 0, expiresAt > now else {
            self.expiresAt = expiresAt
            state = .expired
            return false
        }
        self.expiresAt = expiresAt
        state = .confirmed
        return true
    }

    mutating func cancel() {
        guard state == .awaiting || state == .confirmed else { return }
        state = .cancelled
    }

    mutating func expire(now: Int64) {
        guard state == .awaiting || state == .confirmed,
              let expiresAt, now >= expiresAt else { return }
        state = .expired
    }

    func admits(now: Int64) -> Bool {
        state == .confirmed && expiresAt.map { now > 0 && now < $0 } == true
    }
}
