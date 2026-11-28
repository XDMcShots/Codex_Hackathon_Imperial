import Foundation
import CoreFoundation
import Darwin

@main
struct NativeRecoveryCandidateTests {
    static func main() throws {
        var assertions = 0
        func check(_ condition: @autoclosure () throws -> Bool, _ name: String) throws {
            guard try condition() else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: name])
            }
            assertions += 1
        }
        func rejectsInvalid(_ body: () throws -> Void) -> Bool {
            do { try body(); return false }
            catch CaptureError.invalidEnvelope { return true }
            catch { return false }
        }
        func rejectsUnsafeFile(_ body: () throws -> Void) -> Bool {
            do { try body(); return false }
            catch CaptureError.unsafeFile { return true }
            catch { return false }
        }
        func rejectsReplay(_ body: () throws -> Void) -> Bool {
            do { try body(); return false }
            catch CaptureError.replay { return true }
            catch { return false }
        }
        func json(_ value: Any) throws -> Data {
            try JSONSerialization.data(withJSONObject: value,
                options: [.sortedKeys, .withoutEscapingSlashes])
        }

        let now: Int64 = 2_000_000_000
        let slotID = "22222222-2222-4222-8222-222222222222"
        let captureRunID = "11111111-1111-4111-8111-111111111111"
        let duplicateRunID = "33333333-3333-4333-8333-333333333333"
        let adoptRunIDs = [
            "44444444-4444-4444-8444-444444444444",
            "55555555-5555-4555-8555-555555555555",
            "66666666-6666-4666-8666-666666666666",
            "77777777-7777-4777-8777-777777777777",
            "88888888-8888-4888-8888-888888888888"
        ]
        let root = "/private/tmp/active054-recovery-public-fixtures"
        let providerKeyID = "fixture-key-" + slotID
        let codeHash = String(repeating: "a", count: 40)
        let digestB = String(repeating: "b", count: 64)
        let digestC = String(repeating: "c", count: 64)
        let digestD = String(repeating: "d", count: 40)
        let fixtureEndpoint = "https://127.0.0.1:45678/graphql/v2"
        let publicValue = Data(("ACTIVE054_NON_SECRET_INPUT_" + slotID).utf8)
        let operationExpiry = now + 299

        func scopeObject() -> [String: Any] {
            [
                "root": root,
                "slotID": slotID,
                "captureRunID": captureRunID,
                "duplicateRunID": duplicateRunID,
                "adoptRunIDs": adoptRunIDs,
                "providerKeyID": providerKeyID,
                "notBefore": now - 100
            ]
        }
        let scope: RecoveryScope
        do { scope = try RecoveryScope.decode(scopeObject()) }
        catch {
            FileHandle.standardError.write(Data("Public scope fixture was rejected: \(error)\n".utf8))
            throw error
        }

        func envelopeObject(
            mode: RecoveryMode = .fixture,
            action: RecoveryAction = .capture,
            runID: String? = nil,
            providerKeyID selectedProviderKeyID: String? = nil,
            issuedAt: Int64 = now - 1,
            expiresAt: Int64 = operationExpiry,
            endpoint: String? = nil,
            caSHA256: String? = nil
        ) -> [String: Any] {
            let selectedRun: String
            if let runID { selectedRun = runID }
            else {
                switch action {
                case .capture: selectedRun = captureRunID
                case .duplicate: selectedRun = duplicateRunID
                case .adopt: selectedRun = adoptRunIDs[0]
                }
            }
            return [
                "version": 1,
                "mode": mode.rawValue,
                "action": action.rawValue,
                "runID": selectedRun,
                "captureRunID": captureRunID,
                "slotID": slotID,
                "providerKeyID": selectedProviderKeyID ?? providerKeyID,
                "codeHash": codeHash,
                "issuedAt": issuedAt,
                "expiresAt": expiresAt,
                "endpoint": endpoint ?? (mode == .fixture ? fixtureEndpoint : RecoveryReality.endpoint),
                "caSHA256": caSHA256 ?? (mode == .fixture ? digestB : ""),
                "curlSHA256": digestC,
                "curlCodeHash": digestD,
                "receiptSHA256": action == .adopt ? digestB : "",
                "proofSHA256": action == .adopt ? digestC : "",
                "actorID": AdoptionPolicy.actorID,
                "projectID": ConsumerTarget.projectID,
                "environmentID": ConsumerTarget.environmentID,
                "serviceID": ConsumerTarget.serviceID,
                "variable": "OPENAI_API_KEY"
            ]
        }
        func decodeEnvelope(
            _ object: [String: Any],
            at time: Int64 = now,
            mode: RecoveryMode = .fixture,
            action: RecoveryAction = .capture,
            using selectedScope: RecoveryScope = scope,
            actualHash: String = codeHash
        ) throws -> RecoveryEnvelope {
            try RecoveryEnvelope.decode(try json(object), now: time, actualHash: actualHash,
                scope: selectedScope, mode: mode, action: action)
        }
        func authData(
            accessToken: Any? = RecoveryAuth.publicToken,
            legacyToken: Any? = nil,
            refreshToken: Any? = nil,
            expiry: Any = now + 600,
            extraUser: [String: Any] = [:],
            extraRoot: [String: Any] = [:]
        ) throws -> Data {
            var user: [String: Any] = ["tokenExpiresAt": expiry]
            if let accessToken { user["accessToken"] = accessToken }
            if let legacyToken { user["token"] = legacyToken }
            if let refreshToken { user["refreshToken"] = refreshToken }
            for (key, value) in extraUser { user[key] = value }
            var object: [String: Any] = ["user": user]
            for (key, value) in extraRoot { object[key] = value }
            return try json(object)
        }
        func actorResponse(id: Any = AdoptionPolicy.actorID) throws -> Data {
            try json(["data": ["me": ["id": id]]])
        }
        func targetResponse(
            projectID: Any = ConsumerTarget.projectID,
            environmentID: Any = ConsumerTarget.environmentID,
            serviceID: Any = ConsumerTarget.serviceID,
            canAccess: Any = true,
            instanceID: Any = "99999999-9999-4999-8999-999999999999"
        ) throws -> Data {
            try json(["data": [
                "project": ["id": projectID],
                "environment": ["id": environmentID, "canAccess": canAccess],
                "serviceInstance": [
                    "id": instanceID,
                    "serviceId": serviceID,
                    "environmentId": environmentID
                ]
            ]])
        }

        // Scope is an exact, finite map from one slot to one capture, one
        // deliberate duplicate, and five adoption runs.
        try check(scope.root == root && scope.slotID == slotID, "scope retains the canonical fixture root and slot")
        try check(scope.captureRunID == captureRunID && scope.duplicateRunID == duplicateRunID,
            "scope retains its single capture and duplicate run")
        try check(scope.adoptRunIDs == adoptRunIDs && scope.notBefore == now - 100,
            "scope retains its bounded adoption run list and start time")
        try check(scope.run(for: .capture, id: captureRunID), "scope admits its capture run")
        try check(!scope.run(for: .capture, id: duplicateRunID), "scope does not reuse the duplicate run as capture")
        try check(scope.run(for: .duplicate, id: duplicateRunID), "scope admits its deliberate duplicate run")
        try check(scope.run(for: .adopt, id: adoptRunIDs[4]), "scope admits a listed adoption run")
        try check(!scope.run(for: .adopt, id: captureRunID), "scope does not reuse the capture run for adoption")
        try check(scope.directory(captureRunID).path == root + "/op-" + captureRunID,
            "scope derives only its fixed operation directory")
        var extraScope = scopeObject(); extraScope["arbitraryRoot"] = root
        try check(rejectsInvalid { _ = try RecoveryScope.decode(extraScope) }, "scope rejects unknown descriptor fields")
        var missingScope = scopeObject(); missingScope.removeValue(forKey: "providerKeyID")
        try check(rejectsInvalid { _ = try RecoveryScope.decode(missingScope) }, "scope rejects a missing descriptor field")
        var badScope = scopeObject(); badScope["root"] = "relative/recovery"
        try check(rejectsInvalid { _ = try RecoveryScope.decode(badScope) }, "scope rejects a relative operation root")
        badScope = scopeObject(); badScope["notBefore"] = true
        try check(rejectsInvalid { _ = try RecoveryScope.decode(badScope) }, "scope rejects Boolean timestamps")
        badScope = scopeObject(); badScope["adoptRunIDs"] = Array(adoptRunIDs.dropLast())
        try check(rejectsInvalid { _ = try RecoveryScope.decode(badScope) }, "scope rejects a shortened run list")
        badScope = scopeObject(); badScope["adoptRunIDs"] = [captureRunID] + Array(adoptRunIDs.dropFirst())
        try check(rejectsInvalid { _ = try RecoveryScope.decode(badScope) }, "scope rejects run IDs reused across actions")
        badScope = scopeObject(); badScope["providerKeyID"] = String(repeating: "x", count: 129)
        try check(rejectsInvalid { _ = try RecoveryScope.decode(badScope) }, "scope bounds the public provider identity")

        let fixtureEnvelope = try decodeEnvelope(envelopeObject())
        try check(fixtureEnvelope.mode == .fixture && fixtureEnvelope.action == .capture,
            "fixture capture descriptor decodes with its explicit mode and action")
        try check(fixtureEnvelope.active(at: fixtureEnvelope.issuedAt) && fixtureEnvelope.active(at: now),
            "envelope is active at its inclusive issue time and before expiry")
        try check(!fixtureEnvelope.active(at: fixtureEnvelope.issuedAt - 1)
            && !fixtureEnvelope.active(at: fixtureEnvelope.expiresAt),
            "envelope is inactive before issue and at its exclusive expiry")
        let adoptEnvelope = try decodeEnvelope(envelopeObject(action: .adopt), action: .adopt)
        try check(adoptEnvelope.runID == adoptRunIDs[0] && adoptEnvelope.receiptSHA256 == digestB
            && adoptEnvelope.proofSHA256 == digestC, "adoption descriptor binds a listed run and both public evidence digests")
        let duplicateEnvelope = try decodeEnvelope(envelopeObject(action: .duplicate), action: .duplicate)
        try check(duplicateEnvelope.runID == duplicateRunID && duplicateEnvelope.receiptSHA256.isEmpty
            && duplicateEnvelope.proofSHA256.isEmpty, "fixture duplicate descriptor is distinct and has no adoption receipts")
        var actualScopeObject = scopeObject(); actualScopeObject["providerKeyID"] = "public-provider-id"
        let actualScope = try RecoveryScope.decode(actualScopeObject)
        let actualDescriptor = try decodeEnvelope(envelopeObject(mode: .actual, providerKeyID: "public-provider-id"),
            mode: .actual, using: actualScope)
        try check(actualDescriptor.endpoint == RecoveryReality.endpoint && actualDescriptor.caSHA256.isEmpty
            && actualDescriptor.providerKeyID == "public-provider-id",
            "pure actual descriptor parsing requires its public provider ID, fixed endpoint, and no fixture CA")
        try check(RecoveryReality.actual == nil && RecoveryReality.permits(.fixture)
            && !RecoveryReality.permits(.actual), "actual execution remains disabled while fixture parsing is available")
        try check(rejectsInvalid { _ = try RecoveryScope.current(mode: .actual) },
            "actual scope admission stops before bundle inspection while its binding is nil")

        try check(rejectsInvalid {
            _ = try decodeEnvelope(envelopeObject(mode: .actual, action: .duplicate), mode: .actual, action: .duplicate)
        }, "actual mode cannot describe a duplicate-key operation")
        var invalidEnvelope = envelopeObject(); invalidEnvelope["extra"] = "target"
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope rejects unknown descriptor fields")
        invalidEnvelope = envelopeObject(); invalidEnvelope.removeValue(forKey: "proofSHA256")
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope rejects missing descriptor fields")
        invalidEnvelope = envelopeObject(); invalidEnvelope["runID"] = adoptRunIDs[0]
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "capture descriptor rejects an adoption run")
        invalidEnvelope = envelopeObject(); invalidEnvelope["providerKeyID"] = "other-public-provider"
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope binds the scoped provider identity")
        invalidEnvelope = envelopeObject(); invalidEnvelope["codeHash"] = String(repeating: "f", count: 40)
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope binds the current native source hash")
        try check(rejectsInvalid { _ = try decodeEnvelope(envelopeObject(), actualHash: String(repeating: "f", count: 40)) },
            "envelope rejects a different native source hash")
        invalidEnvelope = envelopeObject(); invalidEnvelope["issuedAt"] = now + 1
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope rejects a future issue time")
        invalidEnvelope = envelopeObject(); invalidEnvelope["issuedAt"] = now - 301
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope rejects an issue time older than five minutes")
        invalidEnvelope = envelopeObject(); invalidEnvelope["issuedAt"] = now - 101
        let lateScopeObject = {
            var object = scopeObject(); object["notBefore"] = now - 100; return object
        }()
        let lateScope = try RecoveryScope.decode(lateScopeObject)
        try check(rejectsInvalid {
            _ = try decodeEnvelope(invalidEnvelope, using: lateScope)
        }, "envelope rejects issue time before the sealed scope start")
        var boundedScopeObject = scopeObject(); boundedScopeObject["notBefore"] = now - 3599
        let boundedScope = try RecoveryScope.decode(boundedScopeObject)
        let exactScopeExpiry = try decodeEnvelope(envelopeObject(expiresAt: now + 1), using: boundedScope)
        try check(exactScopeExpiry.expiresAt == boundedScope.notBefore + 3600,
            "descriptor accepts the exact one-hour scope-expiry boundary")
        try check(rejectsInvalid {
            _ = try decodeEnvelope(envelopeObject(expiresAt: now + 2), using: boundedScope)
        }, "descriptor expiry cannot exceed the sealed scope lifetime")
        invalidEnvelope = envelopeObject(); invalidEnvelope["expiresAt"] = now
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope rejects an expired descriptor")
        invalidEnvelope = envelopeObject(); invalidEnvelope["expiresAt"] = now + 300
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope rejects lifetime beyond five minutes")
        try check(rejectsInvalid { _ = try decodeEnvelope(envelopeObject(), at: operationExpiry) },
            "decoder rejects a descriptor at its exclusive expiry")
        invalidEnvelope = envelopeObject(); invalidEnvelope["endpoint"] = "https://example.com/graphql/v2"
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "fixture descriptor rejects a non-loopback endpoint")
        invalidEnvelope = envelopeObject(); invalidEnvelope["caSHA256"] = ""
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "fixture descriptor requires its CA digest")
        invalidEnvelope = envelopeObject(mode: .actual); invalidEnvelope["caSHA256"] = digestB
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope, mode: .actual) },
            "actual descriptor rejects a fixture CA digest")
        invalidEnvelope = envelopeObject(action: .adopt); invalidEnvelope["receiptSHA256"] = ""
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope, action: .adopt) },
            "adoption descriptor requires receipt and proof digests")
        invalidEnvelope = envelopeObject(); invalidEnvelope["receiptSHA256"] = digestB
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "capture descriptor rejects adoption-only receipt data")
        invalidEnvelope = envelopeObject(); invalidEnvelope["serviceID"] = "wrong-service"
        try check(rejectsInvalid { _ = try decodeEnvelope(invalidEnvelope) }, "envelope binds the exact consumer service")

        try check(HttpEnvelope.validEndpoint("https://127.0.0.1:1024/graphql/v2"), "fixture endpoint accepts its minimum high port")
        try check(HttpEnvelope.validEndpoint("https://127.0.0.1:65535/graphql/v2"), "fixture endpoint accepts its maximum port")
        for endpoint in [
            "http://127.0.0.1:45678/graphql/v2",
            "https://127.0.0.1:1023/graphql/v2",
            "https://127.0.0.1:65536/graphql/v2",
            "https://127.0.0.1:045678/graphql/v2",
            "https://localhost:45678/graphql/v2",
            "https://user@127.0.0.1:45678/graphql/v2",
            "https://127.0.0.1:45678/other",
            RecoveryReality.endpoint
        ] {
            try check(!HttpEnvelope.validEndpoint(endpoint), "fixture endpoint rejects a non-loopback or noncanonical URL")
        }

        // Recovery input is opaque printable ASCII in actual-mode parsing and
        // remains the one exact public sentinel in fixture mode.
        let opaquePublicValue = Data("opaque.PUBLIC-fixture-123".utf8)
        try check(RecoveryInput.accepts(publicValue, mode: .fixture, slotID: slotID),
            "fixture accepts its exact slot-bound public sentinel")
        try check(!RecoveryInput.accepts(opaquePublicValue, mode: .fixture, slotID: slotID),
            "fixture rejects arbitrary printable input")
        try check(RecoveryInput.accepts(opaquePublicValue, mode: .actual, slotID: slotID),
            "pure actual syntax accepts an opaque public ASCII fixture")
        try check(RecoveryInput.accepts(Data(repeating: 0x78, count: 512), mode: .actual, slotID: slotID),
            "actual syntax accepts exactly 512 printable ASCII bytes")
        try check(!RecoveryInput.accepts(Data(repeating: 0x78, count: 513), mode: .actual, slotID: slotID),
            "actual syntax rejects input over 512 bytes")
        try check(!RecoveryInput.accepts(Data("has space".utf8), mode: .actual, slotID: slotID),
            "actual syntax rejects whitespace")
        try check(!RecoveryInput.accepts(Data([0x78, 0x0a]), mode: .actual, slotID: slotID),
            "actual syntax rejects line breaks")
        try check(!RecoveryInput.accepts(Data([0x78, 0xc3, 0xa9]), mode: .actual, slotID: slotID),
            "actual syntax rejects non-ASCII bytes")
        try check(!RecoveryInput.accepts(Data(), mode: .actual, slotID: slotID), "input rejects empty bytes")
        try check(!RecoveryInput.accepts(opaquePublicValue, mode: .actual, slotID: "not-a-uuid"),
            "input rejects a value without its canonical slot ID")

        let fixtureReceipt = RecoveryReceipt(mode: .fixture, captureRunID: captureRunID,
            slotID: slotID, providerKeyID: providerKeyID, codeHash: codeHash,
            savedAt: now, persistentReference: Data([0x50, 0x55, 0x42]))
        let fixtureReceiptData = try fixtureReceipt.encode()
        let fixtureReceiptObject = try StrictJSON.object(fixtureReceiptData)
        try check(Set(fixtureReceiptObject.keys) == Set([
            "version", "mode", "captureRunID", "slotID", "providerKeyID", "codeHash", "savedAt", "persistentReference"
        ]), "receipt encodes only its exact public fields")
        let decodedFixtureReceipt = try RecoveryReceipt.decode(fixtureReceiptData)
        try check(decodedFixtureReceipt.matches(fixtureEnvelope), "receipt binds fixture mode, capture, slot, provider and source")
        try check(decodedFixtureReceipt.matches(adoptEnvelope), "capture receipt matches its listed adoption descriptor")
        let changedSourceReceipt = RecoveryReceipt(mode: .fixture, captureRunID: captureRunID,
            slotID: slotID, providerKeyID: providerKeyID, codeHash: String(repeating: "e", count: 40),
            savedAt: now, persistentReference: Data([0x50, 0x55, 0x42]))
        let changedRunReceipt = RecoveryReceipt(mode: .fixture, captureRunID: duplicateRunID,
            slotID: slotID, providerKeyID: providerKeyID, codeHash: codeHash,
            savedAt: now, persistentReference: Data([0x50, 0x55, 0x42]))
        let changedSlotReceipt = RecoveryReceipt(mode: .fixture, captureRunID: captureRunID,
            slotID: adoptRunIDs[1], providerKeyID: providerKeyID, codeHash: codeHash,
            savedAt: now, persistentReference: Data([0x50, 0x55, 0x42]))
        let changedProviderReceipt = RecoveryReceipt(mode: .fixture, captureRunID: captureRunID,
            slotID: slotID, providerKeyID: "fixture-key-other-public-slot", codeHash: codeHash,
            savedAt: now, persistentReference: Data([0x50, 0x55, 0x42]))
        try check(!changedSourceReceipt.matches(fixtureEnvelope), "receipt cannot match a descriptor with a different source hash")
        try check(!changedRunReceipt.matches(fixtureEnvelope), "receipt cannot match a descriptor with a different capture run")
        try check(!changedSlotReceipt.matches(fixtureEnvelope), "receipt cannot match a descriptor with a different slot")
        try check(!changedProviderReceipt.matches(fixtureEnvelope), "receipt cannot match a descriptor with a different provider ID")
        try check(!decodedFixtureReceipt.matches(actualDescriptor), "fixture receipt cannot match an actual-mode descriptor")
        try check(decodedFixtureReceipt.service == "emorapy.active054.recovery.fixture." + slotID
            && decodedFixtureReceipt.account == "fixture-" + slotID
            && decodedFixtureReceipt.label == "EMORAPY RECOVERY FIXTURE " + captureRunID,
            "fixture receipt uses its isolated slot-bound namespace")
        let actualReceipt = RecoveryReceipt(mode: .actual, captureRunID: captureRunID,
            slotID: slotID, providerKeyID: "public-provider-id", codeHash: codeHash,
            savedAt: now, persistentReference: Data([0x52, 0x45, 0x46]))
        let decodedActualReceipt = try RecoveryReceipt.decode(try actualReceipt.encode())
        try check(decodedActualReceipt.service == "emorapy.active054.recovery.actual." + slotID
            && decodedActualReceipt.account == "openai-" + slotID
            && decodedActualReceipt.label == "EMORAPY RECOVERY ACTUAL " + captureRunID,
            "actual receipt parser derives a separate public namespace without enabling actual execution")
        try check(decodedFixtureReceipt.service != decodedActualReceipt.service
            && decodedFixtureReceipt.account != decodedActualReceipt.account,
            "fixture and actual receipt namespaces cannot collide")
        var invalidReceipt = fixtureReceiptObject; invalidReceipt["extra"] = "unexpected"
        try check(rejectsInvalid { _ = try RecoveryReceipt.decode(try json(invalidReceipt)) },
            "receipt decoder rejects unknown fields")
        invalidReceipt = fixtureReceiptObject; invalidReceipt.removeValue(forKey: "savedAt")
        try check(rejectsInvalid { _ = try RecoveryReceipt.decode(try json(invalidReceipt)) },
            "receipt decoder rejects missing fields")
        invalidReceipt = fixtureReceiptObject; invalidReceipt["persistentReference"] = "!!!!"
        try check(rejectsInvalid { _ = try RecoveryReceipt.decode(try json(invalidReceipt)) },
            "receipt decoder rejects invalid persistent-reference encoding")
        invalidReceipt = fixtureReceiptObject; invalidReceipt["persistentReference"] = ""
        try check(rejectsInvalid { _ = try RecoveryReceipt.decode(try json(invalidReceipt)) },
            "receipt decoder rejects an empty persistent reference")
        invalidReceipt = fixtureReceiptObject; invalidReceipt["providerKeyID"] = "wrong-provider"
        try check(rejectsInvalid { _ = try RecoveryReceipt.decode(try json(invalidReceipt)) },
            "fixture receipt decoder requires its fixture provider identity")
        invalidReceipt = fixtureReceiptObject; invalidReceipt["savedAt"] = 0
        try check(rejectsInvalid { _ = try RecoveryReceipt.decode(try json(invalidReceipt)) },
            "receipt decoder rejects a nonpositive creation time")

        // Strict parsing rejects duplicate decoded keys and excessive nesting,
        // including when the same structure is embedded in auth metadata.
        try check(rejectsInvalid { _ = try StrictJSON.object(Data("{\"user\":{},\"user\":{}}".utf8)) },
            "strict JSON rejects duplicate object members")
        try check(rejectsInvalid { _ = try StrictJSON.object(Data("{\"a\":1,\"\\u0061\":2}".utf8)) },
            "strict JSON rejects duplicate keys after escape decoding")
        let depth16 = Data(("{\"nested\":" + String(repeating: "[", count: 15)
            + "0" + String(repeating: "]", count: 15) + "}").utf8)
        let depth17 = Data(("{\"nested\":" + String(repeating: "[", count: 16)
            + "0" + String(repeating: "]", count: 16) + "}").utf8)
        try check((try StrictJSON.object(depth16))["nested"] != nil, "strict JSON accepts a leaf at its maximum supported depth")
        try check(rejectsInvalid { _ = try StrictJSON.object(depth17) }, "strict JSON rejects a leaf beyond its depth limit")
        try check(StrictJSON.integer(true) == nil && StrictJSON.integer(1.5) == nil,
            "strict JSON integer parsing rejects Boolean and fractional values")

        let fixtureAuthData = try authData(
            legacyToken: "PUBLIC_LEGACY_UNUSED",
            refreshToken: "PUBLIC_REFRESH_UNUSED",
            extraUser: ["account": "public-fixture-account"],
            extraRoot: ["projects": ["fixture-project"]]
        )
        let fixtureAuth = try RecoveryAuth.decode(fixtureAuthData, mode: .fixture,
            now: now, operationExpiry: operationExpiry)
        try check(fixtureAuth.token == RecoveryAuth.publicToken && fixtureAuth.expiresAt == now + 600,
            "fixture auth selects accessToken while ignoring public legacy and project metadata")
        try check(fixtureAuth.active(at: now, operationExpiry: operationExpiry), "fresh fixture auth covers the operation")
        try check(!fixtureAuth.active(at: now + 540, operationExpiry: operationExpiry),
            "auth becomes inactive at its strict sixty-second safety margin")
        let actualPublicAuth = try RecoveryAuth.decode(
            authData(accessToken: "opaque.PUBLIC-auth-fixture", expiry: now + 600),
            mode: .actual, now: now, operationExpiry: operationExpiry)
        try check(actualPublicAuth.token == "opaque.PUBLIC-auth-fixture",
            "actual-mode pure parsing accepts a public opaque token without reading a config file")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(accessToken: "opaque.PUBLIC-auth-fixture"),
                mode: .fixture, now: now, operationExpiry: operationExpiry)
        }, "fixture auth admits only its designated public token")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(accessToken: nil, legacyToken: RecoveryAuth.publicToken),
                mode: .fixture, now: now, operationExpiry: operationExpiry)
        }, "legacy token is not a fallback when accessToken is missing")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(accessToken: "wrong-public-token", legacyToken: RecoveryAuth.publicToken),
                mode: .fixture, now: now, operationExpiry: operationExpiry)
        }, "legacy token cannot replace a mismatched accessToken")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(expiry: now + 60), mode: .fixture,
                now: now, operationExpiry: operationExpiry)
        }, "auth rejects a token at the sixty-second expiry boundary")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(expiry: operationExpiry - 1), mode: .fixture,
                now: now, operationExpiry: operationExpiry)
        }, "auth rejects a token that expires before the operation")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(expiry: now + 3601), mode: .fixture,
                now: now, operationExpiry: operationExpiry)
        }, "auth rejects a token expiry beyond its one-hour bound")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(authData(accessToken: "contains space"), mode: .actual,
                now: now, operationExpiry: operationExpiry)
        }, "auth rejects whitespace in the selected opaque token")
        try check(rejectsInvalid {
            _ = try RecoveryAuth.decode(Data("{\"user\":{\"accessToken\":\"ACTIVE054_PUBLIC_AUTH\",\"accessToken\":\"other\",\"tokenExpiresAt\":2000000600}}".utf8),
                mode: .fixture, now: now, operationExpiry: operationExpiry)
        }, "auth parser rejects duplicate accessToken members")

        let actorRequest = try StrictJSON.object(
            RecoveryRequest.body(stage: .actor, value: nil, mode: .fixture, slotID: slotID))
        try check(Set(actorRequest.keys) == Set(["query", "variables"])
            && actorRequest["query"] as? String == "query Active054Actor { me { id } }",
            "actor preflight is the exact actor-ID query")
        try check((actorRequest["variables"] as? [String: Any])?.isEmpty == true,
            "actor preflight has no variable or value input")
        let targetRequest = try StrictJSON.object(
            RecoveryRequest.body(stage: .target, value: nil, mode: .fixture, slotID: slotID))
        let targetVariables = targetRequest["variables"] as? [String: Any] ?? [:]
        try check(Set(targetRequest.keys) == Set(["query", "variables"])
            && targetRequest["query"] as? String == "query Active054Target($projectID: String!, $environmentID: String!, $serviceID: String!) { project(id: $projectID) { id } environment(id: $environmentID, projectId: $projectID) { id canAccess } serviceInstance(environmentId: $environmentID, serviceId: $serviceID) { id serviceId environmentId } }",
            "target preflight is the exact project, environment, and service metadata query")
        try check(Set(targetVariables.keys) == Set(["projectID", "environmentID", "serviceID"])
            && targetVariables["projectID"] as? String == ConsumerTarget.projectID
            && targetVariables["environmentID"] as? String == ConsumerTarget.environmentID
            && targetVariables["serviceID"] as? String == ConsumerTarget.serviceID,
            "target preflight uses exactly the three pinned target IDs")
        let mutationRequest = try StrictJSON.object(
            RecoveryRequest.body(stage: .upsert, value: publicValue, mode: .fixture, slotID: slotID))
        let mutationVariables = mutationRequest["variables"] as? [String: Any] ?? [:]
        let mutationInput = mutationVariables["input"] as? [String: Any] ?? [:]
        let skipDeploys = mutationInput["skipDeploys"] as? NSNumber
        try check(Set(mutationRequest.keys) == Set(["operationName", "query", "variables"])
            && mutationRequest["operationName"] as? String == "Active054VariableUpsert"
            && mutationRequest["query"] as? String == "mutation Active054VariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }",
            "upsert is the named singleton variable mutation")
        try check(Set(mutationVariables.keys) == Set(["input"])
            && Set(mutationInput.keys) == Set(["projectId", "environmentId", "serviceId", "name", "value", "skipDeploys"]),
            "upsert has exactly one input and the six fixed singleton fields")
        try check(mutationInput["projectId"] as? String == ConsumerTarget.projectID
            && mutationInput["environmentId"] as? String == ConsumerTarget.environmentID
            && mutationInput["serviceId"] as? String == ConsumerTarget.serviceID
            && mutationInput["name"] as? String == "OPENAI_API_KEY",
            "upsert binds the approved project, environment, service, and variable")
        try check(mutationInput["value"] as? String == String(decoding: publicValue, as: UTF8.self)
            && skipDeploys.map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } == true,
            "upsert carries only the public sentinel and skipDeploys true")
        try check(rejectsInvalid {
            _ = try RecoveryRequest.body(stage: .upsert, value: Data("other".utf8), mode: .fixture, slotID: slotID)
        }, "fixture upsert rejects values outside its exact sentinel")
        let actualOpaqueMutation = try StrictJSON.object(
            RecoveryRequest.body(stage: .upsert, value: opaquePublicValue, mode: .actual, slotID: slotID))
        try check((((actualOpaqueMutation["variables"] as? [String: Any])?["input"] as? [String: Any])?["value"] as? String)
            == String(decoding: opaquePublicValue, as: UTF8.self),
            "actual-mode pure request parsing preserves bounded opaque public bytes unchanged")

        let goodActor = try actorResponse()
        let goodTarget = try targetResponse()
        let wrongActorBody = try actorResponse(id: "wrong-actor")
        let deniedTargetBody = try targetResponse(canAccess: false)
        let goodMutation = try json(["data": ["variableUpsert": true]])
        let flow = RecoveryFlow(fixtureEnvelope)
        var timeline: [String] = []
        var validations = 0, authReads = 0, valueReads = 0
        var sentStages: [AdoptionStage] = []
        var sentValues: [String?] = []
        var selectedTokens: [String] = []
        func successfulReply(_ stage: AdoptionStage) -> AdoptionReply {
            switch stage {
            case .actor: return AdoptionReply(clean: true, status: 200, body: goodActor, childLaunched: true)
            case .target: return AdoptionReply(clean: true, status: 200, body: goodTarget, childLaunched: true)
            case .upsert: return AdoptionReply(clean: true, status: 200, body: goodMutation, childLaunched: true)
            }
        }
        flow.run(confirmed: true, now: { now }, validate: {
            validations += 1; timeline.append("validate"); return true
        }, auth: {
            authReads += 1; timeline.append("auth"); return fixtureAuthData
        }, value: {
            valueReads += 1; timeline.append("value"); return publicValue
        }, send: { stage, value, auth in
            timeline.append("send-" + stage.rawValue)
            sentStages.append(stage)
            sentValues.append(value.map { String(decoding: $0, as: UTF8.self) })
            selectedTokens.append(auth.token)
            return successfulReply(stage)
        })
        try check(flow.state == .fixtureAccepted, "happy injected flow accepts only the public fixture response")
        try check(sentStages == [.actor, .target, .upsert], "flow performs actor, target, then one upsert in order")
        try check(sentValues == [nil, nil, String(decoding: publicValue, as: UTF8.self)],
            "flow withholds the delayed value from both preflights")
        try check(valueReads == 1 && flow.valueAttempts == 1 && flow.authAttempts == 1,
            "flow reads auth once and the public value once after both preflights")
        try check(validations == 5 && flow.transportAttempts == 3 && flow.curlChildren == 3,
            "flow validates each stage and accounts for exactly three injected child launches")
        try check(selectedTokens == Array(repeating: RecoveryAuth.publicToken, count: 3),
            "each injected request receives only the selected public auth fixture")
        if let actorIndex = timeline.firstIndex(of: "send-actor"),
           let targetIndex = timeline.firstIndex(of: "send-target"),
           let valueIndex = timeline.firstIndex(of: "value"),
           let upsertIndex = timeline.firstIndex(of: "send-upsert") {
            try check(actorIndex < targetIndex && targetIndex < valueIndex && valueIndex < upsertIndex,
                "value callback occurs only after exact actor and target responses")
        } else {
            try check(false, "successful flow records all preflight and delayed-value events")
        }
        let acceptedTimeline = timeline
        flow.run(confirmed: true, now: { now }, validate: { validations += 1; return true },
            auth: { authReads += 1; return fixtureAuthData },
            value: { valueReads += 1; return publicValue },
            send: { stage, _, _ in sentStages.append(stage); return successfulReply(stage) })
        try check(timeline == acceptedTimeline && authReads == 1 && valueReads == 1
            && flow.transportAttempts == 3, "terminal flow replay cannot invoke additional callbacks")

        let wrongActorFlow = RecoveryFlow(fixtureEnvelope)
        var wrongActorValueReads = 0, wrongActorStages: [AdoptionStage] = []
        wrongActorFlow.run(confirmed: true, now: { now }, validate: { true }, auth: { fixtureAuthData },
            value: { wrongActorValueReads += 1; return publicValue },
            send: { stage, _, _ in
                wrongActorStages.append(stage)
                return AdoptionReply(clean: true, status: 200,
                    body: wrongActorBody, childLaunched: true)
            })
        try check(wrongActorFlow.state == .preflightDenied && wrongActorStages == [.actor],
            "wrong actor response stops before target or mutation")
        try check(wrongActorValueReads == 0 && wrongActorFlow.valueAttempts == 0,
            "wrong actor response cannot access the delayed value")

        let wrongTargetFlow = RecoveryFlow(fixtureEnvelope)
        var wrongTargetValueReads = 0, wrongTargetStages: [AdoptionStage] = []
        wrongTargetFlow.run(confirmed: true, now: { now }, validate: { true }, auth: { fixtureAuthData },
            value: { wrongTargetValueReads += 1; return publicValue },
            send: { stage, _, _ in
                wrongTargetStages.append(stage)
                return AdoptionReply(clean: true, status: 200,
                    body: stage == .actor ? goodActor : deniedTargetBody, childLaunched: true)
            })
        try check(wrongTargetFlow.state == .preflightDenied && wrongTargetStages == [.actor, .target],
            "target access denial stops before mutation")
        try check(wrongTargetValueReads == 0 && wrongTargetFlow.valueAttempts == 0,
            "target access denial cannot access the delayed value")

        var clock = now
        let expiryFlow = RecoveryFlow(fixtureEnvelope)
        var expiryStages: [AdoptionStage] = [], expiryValueReads = 0
        expiryFlow.run(confirmed: true, now: { clock }, validate: { true }, auth: { fixtureAuthData },
            value: { expiryValueReads += 1; return publicValue },
            send: { stage, _, _ in
                expiryStages.append(stage)
                clock = fixtureEnvelope.expiresAt
                return AdoptionReply(clean: true, status: 200, body: goodActor, childLaunched: true)
            })
        try check(expiryFlow.state == .expired && expiryStages == [.actor],
            "expiry immediately after actor preflight blocks the next stage")
        try check(expiryValueReads == 0 && expiryFlow.valueAttempts == 0,
            "expiry between preflight phases prevents value access")

        let unknownFlow = RecoveryFlow(fixtureEnvelope)
        var unknownAuthReads = 0, unknownValueReads = 0, unknownStages: [AdoptionStage] = []
        unknownFlow.run(confirmed: true, now: { now }, validate: { true },
            auth: { unknownAuthReads += 1; return fixtureAuthData },
            value: { unknownValueReads += 1; return publicValue },
            send: { stage, _, _ in
                unknownStages.append(stage)
                if stage == .actor { return AdoptionReply(clean: true, status: 200, body: goodActor, childLaunched: true) }
                if stage == .target { return AdoptionReply(clean: true, status: 200, body: goodTarget, childLaunched: true) }
                return AdoptionReply(clean: false, status: 0, body: Data(), childLaunched: true)
            })
        try check(unknownFlow.state == .deliveryUnknown && unknownStages == [.actor, .target, .upsert],
            "launched uncertain upsert produces a terminal unknown result")
        try check(unknownAuthReads == 1 && unknownValueReads == 1
            && unknownFlow.transportAttempts == 3 && unknownFlow.curlChildren == 3,
            "unknown upsert consumes one value read and does not retry")
        unknownFlow.run(confirmed: true, now: { now }, validate: { true }, auth: { unknownAuthReads += 1; return fixtureAuthData },
            value: { unknownValueReads += 1; return publicValue },
            send: { stage, _, _ in unknownStages.append(stage); return successfulReply(stage) })
        try check(unknownAuthReads == 1 && unknownValueReads == 1 && unknownStages.count == 3,
            "unknown delivery replay cannot reread or resend")

        let authRejectedFlow = RecoveryFlow(fixtureEnvelope)
        var rejectedValueReads = 0, rejectedSends = 0
        authRejectedFlow.run(confirmed: true, now: { now }, validate: { true },
            auth: { try? authData(accessToken: nil, legacyToken: RecoveryAuth.publicToken) },
            value: { rejectedValueReads += 1; return publicValue },
            send: { _, _, _ in rejectedSends += 1; return successfulReply(.actor) })
        try check(authRejectedFlow.state == .authRejected && authRejectedFlow.authAttempts == 1,
            "missing accessToken produces explicit auth rejection")
        try check(rejectedValueReads == 0 && rejectedSends == 0,
            "auth rejection blocks value access and all transport callbacks")

        let validationFlow = RecoveryFlow(fixtureEnvelope)
        var validationAuthReads = 0, validationValueReads = 0, validationSends = 0
        validationFlow.run(confirmed: true, now: { now }, validate: { false },
            auth: { validationAuthReads += 1; return fixtureAuthData },
            value: { validationValueReads += 1; return publicValue },
            send: { _, _, _ in validationSends += 1; return successfulReply(.actor) })
        try check(validationFlow.state == .blocked && validationFlow.authAttempts == 0,
            "source or descriptor validation failure blocks auth access")
        try check(validationAuthReads == 0 && validationValueReads == 0 && validationSends == 0,
            "validation failure blocks auth, value, and transport callbacks")

        let actualFlow = RecoveryFlow(actualDescriptor)
        var actualValidationCalls = 0, actualAuthReads = 0, actualValueReads = 0, actualSends = 0
        actualFlow.run(confirmed: true, now: { now }, validate: { actualValidationCalls += 1; return true },
            auth: { actualAuthReads += 1; return fixtureAuthData },
            value: { actualValueReads += 1; return opaquePublicValue },
            send: { _, _, _ in actualSends += 1; return successfulReply(.actor) })
        try check(actualFlow.state == .blocked && actualFlow.authAttempts == 0,
            "actual flow remains blocked when its reviewed binding is nil")
        try check(actualValidationCalls == 0 && actualAuthReads == 0 && actualValueReads == 0 && actualSends == 0,
            "nil actual binding blocks validation, auth, value, and transport callbacks")

        // FilePin reads only a new public fixture in the private Q directory.
        // Every created fixture is retained; no credential or user config path
        // is constructed or read by this suite.
        guard CommandLine.arguments.count == 2 else {
            throw NSError(domain: "NativeRecoveryCandidateTests", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Pass the private Q directory as the sole test argument"])
        }
        let privateQ = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
        var privateQInfo = stat()
        guard privateQ.lastPathComponent.hasPrefix("active054-"),
              privateQ.path == privateQ.resolvingSymlinksInPath().path,
              lstat(privateQ.path, &privateQInfo) == 0,
              privateQInfo.st_uid == getuid(), privateQInfo.st_mode & S_IFMT == S_IFDIR,
              privateQInfo.st_mode & 0o777 == 0o700 else {
            throw NSError(domain: "NativeRecoveryCandidateTests", code: 3,
                userInfo: [NSLocalizedDescriptionKey: "Private Q directory must be canonical, user-owned, and mode 0700"])
        }
        let fileRoot = privateQ.appendingPathComponent("public-file-pin-" + UUID().uuidString.lowercased())
        guard fileRoot.path.withCString({ Darwin.mkdir($0, 0o700) }) == 0,
              fileRoot.path.withCString({ Darwin.chmod($0, 0o700) }) == 0 else {
            throw NSError(domain: "NativeRecoveryCandidateTests", code: 4,
                userInfo: [NSLocalizedDescriptionKey: "Could not create a retained private public-fixture directory"])
        }
        func writeFixture(_ bytes: Data, to url: URL, mode: mode_t = 0o600) throws {
            let fd = url.path.withCString {
                Darwin.open($0, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode)
            }
            guard fd >= 0 else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 5,
                    userInfo: [NSLocalizedDescriptionKey: "Could not create a new retained public fixture"])
            }
            defer { _ = Darwin.close(fd) }
            guard Darwin.fchmod(fd, mode) == 0 else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 6,
                    userInfo: [NSLocalizedDescriptionKey: "Could not set public fixture permissions"])
            }
            let written = bytes.withUnsafeBytes { raw in
                Darwin.write(fd, raw.baseAddress!, raw.count)
            }
            guard written == bytes.count, Darwin.fsync(fd) == 0 else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 7,
                    userInfo: [NSLocalizedDescriptionKey: "Could not write the public fixture"])
            }
        }
        func appendFixture(_ bytes: Data, to url: URL) throws {
            let fd = url.path.withCString { Darwin.open($0, O_WRONLY | O_APPEND | O_NOFOLLOW | O_CLOEXEC) }
            guard fd >= 0 else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 8,
                    userInfo: [NSLocalizedDescriptionKey: "Could not open the task-owned public fixture for append"])
            }
            defer { _ = Darwin.close(fd) }
            let written = bytes.withUnsafeBytes { raw in Darwin.write(fd, raw.baseAddress!, raw.count) }
            guard written == bytes.count, Darwin.fsync(fd) == 0 else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 9,
                    userInfo: [NSLocalizedDescriptionKey: "Could not append to the public fixture"])
            }
        }
        func createPrivateDirectory(_ url: URL) throws {
            guard url.path.withCString({ Darwin.mkdir($0, 0o700) }) == 0,
                  url.path.withCString({ Darwin.chmod($0, 0o700) }) == 0 else {
                throw NSError(domain: "NativeRecoveryCandidateTests", code: 11,
                    userInfo: [NSLocalizedDescriptionKey: "Could not create a new retained private test directory"])
            }
        }

        let pinnedURL = fileRoot.appendingPathComponent("synthetic-auth.json")
        try writeFixture(fixtureAuthData, to: pinnedURL)
        let authPin = try RecoveryFilePin(pinnedURL, maximum: 65536)
        try check(authPin.reads == 0 && authPin.matches(), "new public auth fixture is pinned without reading its content")
        try check(try authPin.read() == fixtureAuthData && authPin.reads == 1,
            "file pin returns the public fixture on its single content read")
        try check(authPin.matches() && authPin.reads == 1,
            "metadata revalidation confirms the pin without another content read")
        try check(rejectsReplay { _ = try authPin.read() } && authPin.reads == 1,
            "file pin refuses a second content read")

        let symlinkURL = fileRoot.appendingPathComponent("public-symlink.json")
        try FileManager.default.createSymbolicLink(at: symlinkURL, withDestinationURL: pinnedURL)
        try check(rejectsUnsafeFile { _ = try RecoveryFilePin(symlinkURL) },
            "file pin rejects a symlink instead of following its public fixture target")
        let hardlinkURL = fileRoot.appendingPathComponent("public-hardlink.json")
        guard Darwin.link(pinnedURL.path, hardlinkURL.path) == 0 else {
            throw NSError(domain: "NativeRecoveryCandidateTests", code: 10,
                userInfo: [NSLocalizedDescriptionKey: "Could not create a retained public hardlink fixture"])
        }
        try check(rejectsUnsafeFile { _ = try RecoveryFilePin(hardlinkURL) },
            "file pin rejects a hardlinked public fixture")
        let broadModeURL = fileRoot.appendingPathComponent("public-broad-mode.json")
        try writeFixture(fixtureAuthData, to: broadModeURL, mode: 0o644)
        try check(rejectsUnsafeFile { _ = try RecoveryFilePin(broadModeURL) },
            "file pin rejects a public fixture with group or other access")
        try check(rejectsUnsafeFile { _ = try RecoveryFilePin(pinnedURL, maximum: 512) },
            "file pin accepts only its two reviewed maximum-size profiles")
        let oversizedURL = fileRoot.appendingPathComponent("public-oversized.json")
        try writeFixture(Data(repeating: 0x78, count: 16385), to: oversizedURL)
        try check(rejectsUnsafeFile { _ = try RecoveryFilePin(oversizedURL) },
            "file pin rejects a public fixture larger than its default bound")
        let driftURL = fileRoot.appendingPathComponent("public-drift.json")
        try writeFixture(fixtureAuthData, to: driftURL)
        let driftPin = try RecoveryFilePin(driftURL)
        try appendFixture(Data("-changed".utf8), to: driftURL)
        try check(!driftPin.matches(), "file pin detects public fixture mutation through metadata")
        try check(rejectsUnsafeFile { _ = try driftPin.read() } && driftPin.reads == 0,
            "file pin refuses content after pre-read drift without consuming a read")

        let absentOperation = privateQ.appendingPathComponent("absent-public-operation-" + UUID().uuidString.lowercased())
            .appendingPathComponent("operation.json")
        try check(rejectsInvalid {
            _ = try RecoveryAdmission.open(path: absentOperation.path, mode: .actual, action: .capture,
                now: now, actualHash: codeHash, scope: scope)
        }, "nil actual binding rejects admission before touching a nonexistent operation path")

        func rejectBeforeAuth(
            _ label: String,
            receiptMode: RecoveryMode = .fixture,
            receiptCodeHash: String = codeHash,
            wrongReceiptHash: Bool = false,
            wrongProofHash: Bool = false
        ) throws {
            let caseRoot = privateQ.appendingPathComponent("admission-" + label + "-" + UUID().uuidString.lowercased())
            let runID = adoptRunIDs[0]
            let operationDirectory = caseRoot.appendingPathComponent("op-" + runID)
            try createPrivateDirectory(caseRoot)
            try createPrivateDirectory(operationDirectory)
            var caseScopeObject = scopeObject(); caseScopeObject["root"] = caseRoot.path
            let caseScope = try RecoveryScope.decode(caseScopeObject)
            let receipt = RecoveryReceipt(mode: receiptMode, captureRunID: captureRunID,
                slotID: slotID, providerKeyID: receiptMode == .fixture ? providerKeyID : "public-provider-id",
                codeHash: receiptCodeHash, savedAt: now - 20,
                persistentReference: Data([0x50, 0x55, 0x42]))
            let receiptBytes = try receipt.encode()
            let proofBytes = try json([
                "mode": "fixture",
                "outcome": "saved",
                "secureInputObserved": true,
                "issuedAt": now - 50,
                "expiresAt": now + 60,
                "receiptSHA256": BridgeDigest.hex(receiptBytes)
            ])
            var operation = envelopeObject(action: .adopt, runID: runID)
            operation["receiptSHA256"] = wrongReceiptHash ? digestB : BridgeDigest.hex(receiptBytes)
            operation["proofSHA256"] = wrongProofHash ? digestC : BridgeDigest.hex(proofBytes)
            try writeFixture(try json(operation), to: operationDirectory.appendingPathComponent("operation.json"))
            try writeFixture(receiptBytes, to: caseRoot.appendingPathComponent("capture.receipt.json"))
            try writeFixture(proofBytes, to: caseRoot.appendingPathComponent("capture.proof.json"))

            var rejectedAsInvalidEnvelope = false
            do {
                _ = try RecoveryAdmission.open(path: operationDirectory.appendingPathComponent("operation.json").path,
                    mode: .fixture, action: .adopt, now: now, actualHash: codeHash, scope: caseScope)
            } catch CaptureError.invalidEnvelope {
                rejectedAsInvalidEnvelope = true
            } catch { }
            try check(rejectedAsInvalidEnvelope,
                "admission rejects \(label) as invalid before it can reach missing auth or CA fixtures")
            var claimInfo = stat()
            try check(operationDirectory.appendingPathComponent("operation.attempt").path.withCString {
                lstat($0, &claimInfo) == 0 && claimInfo.st_uid == getuid()
                    && claimInfo.st_mode & S_IFMT == S_IFREG && claimInfo.st_mode & 0o777 == 0o600
            }, "admission consumes only its owned public operation claim for \(label)")
            var absentInfo = stat()
            try check(operationDirectory.appendingPathComponent("synthetic-auth.json").path.withCString {
                lstat($0, &absentInfo) != 0
            }, "admission does not create or read auth fixture for \(label)")
            var childInfo = stat()
            try check(operationDirectory.appendingPathComponent("child-upsert.attempt").path.withCString {
                lstat($0, &childInfo) != 0
            }, "admission does not launch or claim a child for \(label)")
        }
        try rejectBeforeAuth("receipt-hash", wrongReceiptHash: true)
        try rejectBeforeAuth("proof-hash", wrongProofHash: true)
        try rejectBeforeAuth("receipt-mode", receiptMode: .actual)
        try rejectBeforeAuth("receipt-source", receiptCodeHash: String(repeating: "e", count: 40))

        print("Native recovery public model checks passed: \(assertions)")
    }
}
