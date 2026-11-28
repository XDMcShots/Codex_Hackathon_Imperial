import CoreFoundation
import Darwin
import Foundation
import Security

@main struct OutsiderProbe {
    private static let bundleID = "com.emorapy.active054.recovery-outsider"
    private static let receiptName = "capture.receipt.json"
    private static let attemptName = "outsider.attempt"
    private static let maximumScopeLifetime: Int64 = 3600

    private struct Scope {
        let root: String
        let slotID: String
        let captureRunID: String
        let creatorCodeHash: String
        let issuedAt: Int64
        let expiresAt: Int64
    }

    private struct Counts {
        var attributeQueries = 0
        var dataAttempts = 0
        var dataReturns = 0
    }

    private enum Outcome: String {
        case denied
        case unexpectedAccess
        case blocked
    }

    static func main() {
        let outcome = run(arguments: CommandLine.arguments)
        emit(outcome.0, counts: outcome.1)
        exit(outcome.0 == .denied ? 0 : 1)
    }

    private static func run(arguments: [String]) -> (Outcome, Counts) {
        var counts = Counts()
        guard Bundle.main.bundleIdentifier == bundleID,
              let outsiderCodeHash = strictCodeHash(),
              let scope = loadScope(),
              arguments.count == 5,
              arguments[1] == "--receipt",
              arguments[3] == "--sha256",
              validDigest(arguments[4]),
              outsiderCodeHash != scope.creatorCodeHash,
              safeRoot(scope.root),
              arguments[2] == scope.root + "/" + receiptName else {
            return (.blocked, counts)
        }

        let now = Int64(Date().timeIntervalSince1970)
        guard now >= scope.issuedAt, now < scope.expiresAt,
              let receiptBytes = try? EnvelopeFile.load(arguments[2]),
              BridgeDigest.hex(receiptBytes) == arguments[4],
              let receipt = try? RecoveryReceipt.decode(receiptBytes),
              receipt.mode == .fixture,
              receipt.slotID == scope.slotID,
              receipt.captureRunID == scope.captureRunID,
              receipt.codeHash == scope.creatorCodeHash,
              !receipt.persistentReference.isEmpty,
              receipt.savedAt >= scope.issuedAt,
              receipt.savedAt <= now,
              receipt.savedAt < scope.expiresAt,
              fixtureNamespaceMatches(receipt) else {
            return (.blocked, counts)
        }

        let creationWindow = TimeInterval(scope.issuedAt)...TimeInterval(now)
        guard creationWindow.contains(TimeInterval(receipt.savedAt)), consumeAttempt(root: scope.root) else {
            return (.blocked, counts)
        }

        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess,
              let keychain = loginKeychain() else {
            return (.blocked, counts)
        }

        var item: SecKeychainItem?
        guard SecKeychainItemCopyFromPersistentReference(receipt.persistentReference as CFData, &item) == errSecSuccess,
              let item else {
            return (.denied, counts)
        }
        var owningKeychain: SecKeychain?
        guard SecKeychainItemCopyKeychain(item, &owningKeychain) == errSecSuccess,
              let owningKeychain, CFEqual(owningKeychain, keychain) else {
            return (.blocked, counts)
        }

        let attributeQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [item],
            kSecReturnAttributes as String: true
        ]
        var metadata: CFTypeRef?
        counts.attributeQueries += 1
        guard SecItemCopyMatching(attributeQuery as CFDictionary, &metadata) == errSecSuccess,
              let attributes = metadata as? [String: Any],
              attributes[kSecAttrService as String] as? String == receipt.service,
              attributes[kSecAttrAccount as String] as? String == receipt.account,
              attributes[kSecAttrLabel as String] as? String == receipt.label,
              let created = attributes[kSecAttrCreationDate as String] as? Date,
              creationWindow.contains(created.timeIntervalSince1970) else {
            return (.blocked, counts)
        }
        metadata = nil

        let dataQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [item],
            kSecReturnData as String: true
        ]
        var returned: CFTypeRef?
        counts.dataAttempts += 1
        let dataStatus = SecItemCopyMatching(dataQuery as CFDictionary, &returned)
        guard dataStatus == errSecSuccess else {
            returned = nil
            return (.denied, counts)
        }
        guard var bytes = returned as? Data else {
            returned = nil
            return (.unexpectedAccess, counts)
        }
        counts.dataReturns += 1
        bytes.resetBytes(in: 0..<bytes.count)
        returned = nil
        return (.unexpectedAccess, counts)
    }

    private static func loadScope() -> Scope? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "EMORAPYRecoveryOutsider") as? [String: Any],
              Set(raw.keys) == Set(["root", "slotID", "captureRunID", "creatorCodeHash", "issuedAt", "expiresAt"]),
              let root = raw["root"] as? String,
              root.hasPrefix("/"), root == URL(fileURLWithPath: root).standardizedFileURL.path,
              let slotID = raw["slotID"] as? String, canonicalUUID(slotID),
              let captureRunID = raw["captureRunID"] as? String, canonicalUUID(captureRunID),
              let creatorCodeHash = raw["creatorCodeHash"] as? String, validCodeHash(creatorCodeHash),
              let issuedAt = exactInteger(raw["issuedAt"]), issuedAt > 0,
              let expiresAt = exactInteger(raw["expiresAt"]), expiresAt > issuedAt,
              expiresAt - issuedAt <= maximumScopeLifetime else {
            return nil
        }
        return Scope(root: root, slotID: slotID, captureRunID: captureRunID,
                     creatorCodeHash: creatorCodeHash, issuedAt: issuedAt, expiresAt: expiresAt)
    }

    private static func strictCodeHash() -> String? {
        var dynamicCode: SecCode?
        guard SecCodeCopySelf([], &dynamicCode) == errSecSuccess,
              let dynamicCode,
              SecCodeCheckValidity(dynamicCode, [], nil) == errSecSuccess else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(dynamicCode, [], &staticCode) == errSecSuccess,
              let staticCode,
              SecStaticCodeCheckValidity(staticCode, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              let hash = try? NativeIdentity.hash(staticCode), validCodeHash(hash) else { return nil }
        return hash
    }

    private static func safeRoot(_ path: String) -> Bool {
        guard path == URL(fileURLWithPath: path).resolvingSymlinksInPath().path else { return false }
        var info = stat()
        return lstat(path, &info) == 0
            && info.st_mode & S_IFMT == S_IFDIR
            && info.st_uid == getuid()
            && info.st_mode & 0o777 == 0o700
    }

    private static func fixtureNamespaceMatches(_ receipt: RecoveryReceipt) -> Bool {
        guard canonicalUUID(receipt.slotID), canonicalUUID(receipt.captureRunID) else { return false }
        return receipt.service == "emorapy.active054.recovery.fixture." + receipt.slotID
            && receipt.account == "fixture-" + receipt.slotID
            && receipt.label == "EMORAPY RECOVERY FIXTURE " + receipt.captureRunID
    }

    private static func loginKeychain() -> SecKeychain? {
        guard let account = getpwuid(getuid()) else { return nil }
        let home = String(cString: account.pointee.pw_dir)
        guard home.hasPrefix("/"), home == URL(fileURLWithPath: home).standardizedFileURL.path else { return nil }
        var keychain: SecKeychain?
        guard SecKeychainOpen(home + "/Library/Keychains/login.keychain-db", &keychain) == errSecSuccess else {
            return nil
        }
        return keychain
    }

    private static func consumeAttempt(root: String) -> Bool {
        let path = root + "/" + attemptName
        let fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return false }
        defer { _ = close(fd) }
        let message = Array("Fixture outsider probe consumed; no credential data.\n".utf8)
        return write(fd, message, message.count) == message.count && fsync(fd) == 0
    }

    private static func exactInteger(_ value: Any?) -> Int64? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite,
              number.doubleValue.rounded(.towardZero) == number.doubleValue,
              number.doubleValue >= Double(Int64.min),
              number.doubleValue <= Double(Int64.max) else { return nil }
        let integer = number.int64Value
        return Double(integer) == number.doubleValue ? integer : nil
    }

    private static func canonicalUUID(_ value: String) -> Bool {
        guard let parsed = UUID(uuidString: value) else { return false }
        return parsed.uuidString.lowercased() == value
    }

    private static func validCodeHash(_ value: String) -> Bool {
        value.count == 40 && value.allSatisfy { "0123456789abcdef".contains($0) }
    }

    private static func validDigest(_ value: String) -> Bool {
        value.count == 64 && value.allSatisfy { "0123456789abcdef".contains($0) }
    }

    private static func emit(_ outcome: Outcome, counts: Counts) {
        let result: [String: Any] = [
            "mode": "fixture",
            "outcome": outcome.rawValue,
            "attributeQueries": counts.attributeQueries,
            "dataAttempts": counts.dataAttempts,
            "dataReturns": counts.dataReturns
        ]
        guard let bytes = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) else {
            FileHandle.standardOutput.write(Data("{\"mode\":\"fixture\",\"outcome\":\"blocked\",\"attributeQueries\":0,\"dataAttempts\":0,\"dataReturns\":0}\n".utf8))
            return
        }
        FileHandle.standardOutput.write(bytes)
        FileHandle.standardOutput.write(Data([10]))
    }
}
