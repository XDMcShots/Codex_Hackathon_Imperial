import Foundation
import Security

struct KeychainStore {
    let envelope: Envelope
    func add(_ value: Data, receiptDirectory: URL) -> StoreOutcome {
        guard envelope.active(at: Int64(Date().timeIntervalSince1970)) else { return .denied }
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { return .denied }
        var keychain: SecKeychain?
        guard SecKeychainOpen(NSHomeDirectory() + "/Library/Keychains/login.keychain-db", &keychain) == errSecSuccess,
              let keychain else { return .denied }
        var trusted: SecTrustedApplication?
        guard SecTrustedApplicationCreateFromPath(nil, &trusted) == errSecSuccess, let trusted else { return .denied }
        var access: SecAccess?
        guard SecAccessCreate("EMORAPY synthetic native input" as CFString, [trusted] as CFArray, &access) == errSecSuccess,
              let access else { return .denied }
        // Recheck immediately before the only mutation, after all setup.
        guard envelope.active(at: Int64(Date().timeIntervalSince1970)) else { return .denied }
        let attrs: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: envelope.service, kSecAttrAccount as String: envelope.account,
            kSecAttrLabel as String: "EMORAPY SYNTHETIC INPUT " + envelope.runID,
            kSecUseKeychain as String: keychain, kSecAttrAccess as String: access,
            kSecValueData as String: value, kSecReturnRef as String: true]
        var created: CFTypeRef?
        let status = SecItemAdd(attrs as CFDictionary, &created)
        if status == errSecDuplicateItem { return .duplicate }
        guard status == errSecSuccess else { return .unknown }
        guard let created else { return .createdUnverified }
        // Read the exact returned item. Never re-query the service/account.
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecMatchItemList as String: [created], kSecReturnData as String: true]
        var stored: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &stored) == errSecSuccess,
              let bytes = stored as? Data, bytes == value else { return .createdUnverified }
        guard CFGetTypeID(created) == SecKeychainItemGetTypeID() else { return .createdUnverified }
        let item = unsafeBitCast(created, to: SecKeychainItem.self)
        var persistent: CFData?
        guard SecKeychainItemCreatePersistentReference(item, &persistent) == errSecSuccess,
              let persistent else { return .createdUnverified }
        let receipt = CustodyReceipt(captureRunID: envelope.runID, slotID: envelope.slotID, codeHash: envelope.codeHash,
            savedAt: Int64(Date().timeIntervalSince1970), persistentReference: persistent as Data)
        do {
            try SafeMetadata.write(receipt.encode(), to: receiptDirectory.appendingPathComponent("custody-" + envelope.runID + ".json").path)
        } catch { return .createdUnverified }
        return .createdVerified
    }

    static func readCreated(_ receipt: CustodyReceipt, envelope: BridgeEnvelope) -> Data? {
        readCreated(receipt, authorizationActive: { envelope.active(at: Int64(Date().timeIntervalSince1970)) })
    }
    static func readCreated(_ receipt: CustodyReceipt, authorizationActive: () -> Bool,
                            creationWindow: ClosedRange<TimeInterval>? = nil, onDataQuery: (() -> Void)? = nil) -> Data? {
        guard authorizationActive(),
              SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { return nil }
        var keychain: SecKeychain?
        guard SecKeychainOpen(NSHomeDirectory() + "/Library/Keychains/login.keychain-db", &keychain) == errSecSuccess, let keychain else { return nil }
        var status: SecKeychainStatus = 0
        guard SecKeychainGetStatus(keychain, &status) == errSecSuccess, status & SecKeychainStatus(kSecUnlockStateStatus) != 0 else { return nil }
        var item: SecKeychainItem?
        guard SecKeychainItemCopyFromPersistentReference(receipt.persistentReference as CFData, &item) == errSecSuccess, let item else { return nil }
        var owningKeychain: SecKeychain?
        guard SecKeychainItemCopyKeychain(item, &owningKeychain) == errSecSuccess, let owningKeychain,
              CFEqual(owningKeychain, keychain) else { return nil }
        // Attributes first; a wrong locator must not retrieve its data.
        let attributes: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [item], kSecReturnAttributes as String: true]
        var metadata: CFTypeRef?
        guard SecItemCopyMatching(attributes as CFDictionary, &metadata) == errSecSuccess,
              let values = metadata as? [String: Any], values[kSecAttrService as String] as? String == receipt.service,
              values[kSecAttrAccount as String] as? String == receipt.account,
              values[kSecAttrLabel as String] as? String == receipt.label else { return nil }
        if let window = creationWindow {
            guard let created = values[kSecAttrCreationDate as String] as? Date,
                  window.contains(created.timeIntervalSince1970) else { return nil }
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecUseKeychain as String: keychain,
            kSecMatchItemList as String: [item], kSecReturnData as String: true]
        var data: CFTypeRef?
        guard authorizationActive() else { return nil }
        onDataQuery?()
        guard SecItemCopyMatching(query as CFDictionary, &data) == errSecSuccess else { return nil }
        return data as? Data
    }
}
