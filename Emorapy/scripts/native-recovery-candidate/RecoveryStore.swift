import CoreFoundation
import Darwin
import Foundation
import Security

enum RecoverySaveState: String {
    case saved
    case duplicate
    case denied
    case unknown
}

struct RecoverySaveResult {
    let state: RecoverySaveState
    let receipt: RecoveryReceipt?
    let addAttempts: Int
    let dataAttempts: Int
    let dataReturns: Int
}

enum RecoveryStore {
    private struct Namespace {
        let service: String
        let account: String
        let label: String
    }

    private static func canonicalUUID(_ value: String) -> Bool {
        guard let parsed = UUID(uuidString: value) else { return false }
        return parsed.uuidString.lowercased() == value
    }

    private static func namespace(mode: RecoveryMode, slotID: String, captureRunID: String) -> Namespace? {
        guard canonicalUUID(slotID), canonicalUUID(captureRunID) else { return nil }
        switch mode {
        case .fixture:
            return Namespace(
                service: "emorapy.active054.recovery.fixture." + slotID,
                account: "fixture-" + slotID,
                label: "EMORAPY RECOVERY FIXTURE " + captureRunID
            )
        case .actual:
            return Namespace(
                service: "emorapy.active054.recovery.actual." + slotID,
                account: "openai-" + slotID,
                label: "EMORAPY RECOVERY ACTUAL " + captureRunID
            )
        }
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

    private static func interactionSuppressionReady() -> Bool {
        SecKeychainSetUserInteractionAllowed(false) == errSecSuccess
    }

    private static func permitted(_ mode: RecoveryMode, allowed: () -> Bool) -> Bool {
        RecoveryReality.permits(mode) && allowed()
    }

    private static func matchesCustodian(_ codeHash: String) -> Bool {
        (try? NativeIdentity.currentHash()) == codeHash
    }

    private static func saveResult(
        _ state: RecoverySaveState,
        receipt: RecoveryReceipt? = nil,
        addAttempts: Int = 0,
        dataAttempts: Int = 0,
        dataReturns: Int = 0
    ) -> RecoverySaveResult {
        RecoverySaveResult(
            state: state,
            receipt: receipt,
            addAttempts: addAttempts,
            dataAttempts: dataAttempts,
            dataReturns: dataReturns
        )
    }

    static func add(
        _ value: Data,
        envelope: RecoveryEnvelope,
        allowed: () -> Bool
    ) -> RecoverySaveResult {
        let mode = envelope.mode
        let isCapture = envelope.action == .capture && envelope.runID == envelope.captureRunID
        let isFixtureDuplicate = mode == .fixture && envelope.action == .duplicate
            && envelope.runID != envelope.captureRunID
        guard permitted(mode, allowed: allowed), (isCapture || isFixtureDuplicate),
              namespace(mode: mode, slotID: envelope.slotID, captureRunID: envelope.captureRunID) != nil,
              RecoveryInput.accepts(value, mode: mode, slotID: envelope.slotID),
              matchesCustodian(envelope.codeHash),
              envelope.active(at: Int64(Date().timeIntervalSince1970)) else {
            return saveResult(.denied)
        }

        guard interactionSuppressionReady(), let keychain = loginKeychain() else {
            return saveResult(.denied)
        }

        var trusted: SecTrustedApplication?
        guard SecTrustedApplicationCreateFromPath(nil, &trusted) == errSecSuccess, let trusted else {
            return saveResult(.denied)
        }
        var access: SecAccess?
        guard SecAccessCreate("EMORAPY recovery trusted-self" as CFString, [trusted] as CFArray, &access) == errSecSuccess,
              let access,
              permitted(mode, allowed: allowed),
              matchesCustodian(envelope.codeHash),
              envelope.active(at: Int64(Date().timeIntervalSince1970)),
              let itemNamespace = namespace(mode: mode, slotID: envelope.slotID, captureRunID: envelope.captureRunID) else {
            return saveResult(.denied)
        }

        var secretBytes = value
        defer { secretBytes.resetBytes(in: 0..<secretBytes.count) }
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: itemNamespace.service,
            kSecAttrAccount as String: itemNamespace.account,
            kSecAttrLabel as String: itemNamespace.label,
            kSecUseKeychain as String: keychain,
            kSecAttrAccess as String: access,
            kSecValueData as String: secretBytes,
            kSecReturnRef as String: true
        ]

        // A store call is the single add attempt for this operation. Any result
        // other than an explicit duplicate is terminal; never query by service.
        var created: CFTypeRef?
        let addStatus = SecItemAdd(attributes as CFDictionary, &created)
        guard addStatus != errSecDuplicateItem else { return saveResult(.duplicate, addAttempts: 1) }
        guard addStatus == errSecSuccess, let created else {
            return saveResult(.unknown, addAttempts: 1)
        }
        guard CFGetTypeID(created) == SecKeychainItemGetTypeID(),
              permitted(mode, allowed: allowed),
              matchesCustodian(envelope.codeHash),
              envelope.active(at: Int64(Date().timeIntervalSince1970)) else {
            return saveResult(.unknown, addAttempts: 1)
        }

        // Compare only the exact reference returned by this SecItemAdd.
        let comparison: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [created],
            kSecReturnData as String: true
        ]
        var stored: CFTypeRef?
        let readStatus = SecItemCopyMatching(comparison as CFDictionary, &stored)
        guard readStatus == errSecSuccess, var storedBytes = stored as? Data else {
            stored = nil
            return saveResult(.unknown, addAttempts: 1, dataAttempts: 1)
        }
        let valueMatches = storedBytes == value
        storedBytes.resetBytes(in: 0..<storedBytes.count)
        stored = nil
        guard valueMatches else {
            return saveResult(.unknown, addAttempts: 1, dataAttempts: 1, dataReturns: 1)
        }
        let item = unsafeBitCast(created, to: SecKeychainItem.self)

        var persistentReference: CFData?
        guard SecKeychainItemCreatePersistentReference(item, &persistentReference) == errSecSuccess,
              let persistentReference, CFDataGetLength(persistentReference) > 0,
              permitted(mode, allowed: allowed),
              envelope.active(at: Int64(Date().timeIntervalSince1970)) else {
            return saveResult(.unknown, addAttempts: 1, dataAttempts: 1, dataReturns: 1)
        }

        let receipt = RecoveryReceipt(
            mode: mode,
            captureRunID: envelope.captureRunID,
            slotID: envelope.slotID,
            providerKeyID: envelope.providerKeyID,
            codeHash: envelope.codeHash,
            savedAt: Int64(Date().timeIntervalSince1970),
            persistentReference: persistentReference as Data
        )
        return saveResult(.saved, receipt: receipt, addAttempts: 1, dataAttempts: 1, dataReturns: 1)
    }

    static func read(
        _ receipt: RecoveryReceipt,
        creationWindow: ClosedRange<TimeInterval>,
        allowed: () -> Bool,
        onReference: () -> Void = {},
        onBackend: () -> Void = {},
        onAttributes: () -> Void,
        onDataAttempt: () -> Void,
        onDataReturn: () -> Void
    ) -> Data? {
        let mode = receipt.mode
        guard permitted(mode, allowed: allowed),
              creationWindow.lowerBound <= creationWindow.upperBound,
              creationWindow.contains(TimeInterval(receipt.savedAt)),
              let expected = namespace(mode: mode, slotID: receipt.slotID, captureRunID: receipt.captureRunID),
              receipt.service == expected.service, receipt.account == expected.account, receipt.label == expected.label,
              !receipt.persistentReference.isEmpty,
              (try? NativeIdentity.currentHash()) == receipt.codeHash else { return nil }

        guard interactionSuppressionReady(), let keychain = loginKeychain() else { return nil }
        guard permitted(mode, allowed: allowed),
              (try? NativeIdentity.currentHash()) == receipt.codeHash else { return nil }

        var item: SecKeychainItem?
        onReference()
        guard SecKeychainItemCopyFromPersistentReference(receipt.persistentReference as CFData, &item) == errSecSuccess,
              let item else { return nil }
        var owningKeychain: SecKeychain?
        onBackend()
        guard SecKeychainItemCopyKeychain(item, &owningKeychain) == errSecSuccess,
              let owningKeychain, CFEqual(owningKeychain, keychain) else { return nil }

        let attributeQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [item],
            kSecReturnAttributes as String: true
        ]
        var metadata: CFTypeRef?
        onAttributes()
        guard SecItemCopyMatching(attributeQuery as CFDictionary, &metadata) == errSecSuccess,
              let attributes = metadata as? [String: Any],
              attributes[kSecAttrService as String] as? String == expected.service,
              attributes[kSecAttrAccount as String] as? String == expected.account,
              attributes[kSecAttrLabel as String] as? String == expected.label,
              let created = attributes[kSecAttrCreationDate as String] as? Date,
              creationWindow.contains(created.timeIntervalSince1970) else { return nil }
        metadata = nil

        guard permitted(mode, allowed: allowed),
              (try? NativeIdentity.currentHash()) == receipt.codeHash else { return nil }
        let dataQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [item],
            kSecReturnData as String: true
        ]
        var data: CFTypeRef?
        onDataAttempt()
        guard SecItemCopyMatching(dataQuery as CFDictionary, &data) == errSecSuccess,
              let bytes = data as? Data else {
            data = nil
            return nil
        }
        onDataReturn()
        return bytes
    }
}
