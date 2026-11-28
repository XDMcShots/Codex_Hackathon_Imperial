import Foundation
import CoreFoundation
import Darwin

@main struct NativeAdoptionQualificationTests {
    struct Trace {
        var validationCalls = 0
        var authCalls = 0
        var valueCalls = 0
        var stages = [String]()
        var values = [Data?]()
        var authTokens = [String]()
        var events = [String]()
        var childLaunches = 0
        var sawProcessing = false
    }

    static func main() throws {
        var cases = 0
        func check(_ condition: @autoclosure () throws -> Bool, _ name: String) throws {
            guard try condition() else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: name])
            }
            cases += 1
        }
        func rejects(_ body: () throws -> Void) -> Bool {
            do { try body(); return false } catch { return true }
        }
        func rejectsInvalidEnvelope(_ body: () throws -> Void) -> Bool {
            do { try body(); return false }
            catch CaptureError.invalidEnvelope { return true }
            catch { return false }
        }
        func json(_ value: Any) throws -> Data {
            try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        }

        let now: Int64 = 2_000_000_000
        let runID = "11111111-1111-4111-8111-111111111111"
        let slotID = "22222222-2222-4222-8222-222222222222"
        let actorID = "3d2dd121-1e81-4525-9532-a6b46bf06226"
        let instanceID = "abcdefab-cdef-4abc-8def-abcdefabcdef"
        let codeHash = String(repeating: "a", count: 40)
        let caHash = String(repeating: "b", count: 64)
        let curlHash = String(repeating: "c", count: 64)
        let curlCodeHash = String(repeating: "d", count: 40)
        let endpoint = "https://127.0.0.1:45678/graphql/v2"
        let publicValue = Data(("ACTIVE054_NON_SECRET_INPUT_" + slotID).utf8)
        let publicAuth = "ACTIVE054_PUBLIC_AUTH"

        func authData(token: Any = "ACTIVE054_PUBLIC_AUTH", expiry: Any = now + 3600,
                      extraUser: [String: Any] = [:], extraRoot: [String: Any] = [:]) throws -> Data {
            var user: [String: Any] = ["accessToken": token, "tokenExpiresAt": expiry]
            for (key, value) in extraUser { user[key] = value }
            var root: [String: Any] = ["user": user]
            for (key, value) in extraRoot { root[key] = value }
            return try json(root)
        }

        let goodAuth = try authData()
        func envelopeObject(auth: Data = goodAuth, issuedAt: Any = now - 1,
                            expiresAt: Any = now + 299) -> [String: Any] {
            [
                "version": 1,
                "mode": "qualification",
                "operation": "native-adoption",
                "runID": runID,
                "slotID": slotID,
                "issuedAt": issuedAt,
                "expiresAt": expiresAt,
                "codeHash": codeHash,
                "endpoint": endpoint,
                "authSHA256": BridgeDigest.hex(auth),
                "caSHA256": caHash,
                "curlSHA256": curlHash,
                "curlCodeHash": curlCodeHash,
                "actorID": actorID,
                "consumer": "railway-production-openai-key",
                "projectID": ConsumerTarget.projectID,
                "environmentID": ConsumerTarget.environmentID,
                "serviceID": ConsumerTarget.serviceID,
                "variable": "OPENAI_API_KEY"
            ]
        }
        func encodedEnvelope(_ object: [String: Any]) throws -> Data { try json(object) }
        func decodeEnvelope(_ object: [String: Any], at time: Int64 = now,
                            actualHash: String = codeHash) throws -> AdoptionEnvelope {
            try AdoptionEnvelope.decode(encodedEnvelope(object), now: time, actualHash: actualHash)
        }
        let envelope = try decodeEnvelope(envelopeObject())

        func actorResponse(_ id: Any = "3d2dd121-1e81-4525-9532-a6b46bf06226",
                           meExtras: [String: Any] = [:], dataExtras: [String: Any] = [:],
                           rootExtras: [String: Any] = [:]) throws -> Data {
            var me: [String: Any] = ["id": id]
            for (key, value) in meExtras { me[key] = value }
            var data: [String: Any] = ["me": me]
            for (key, value) in dataExtras { data[key] = value }
            var root: [String: Any] = ["data": data]
            for (key, value) in rootExtras { root[key] = value }
            return try json(root)
        }
        func targetResponse(projectID: Any = ConsumerTarget.projectID,
                            environmentID: Any = ConsumerTarget.environmentID,
                            canAccess: Any = true,
                            instance: [String: Any] = [
                                "id": "abcdefab-cdef-4abc-8def-abcdefabcdef",
                                "serviceId": ConsumerTarget.serviceID,
                                "environmentId": ConsumerTarget.environmentID
                            ],
                            projectExtras: [String: Any] = [:],
                            environmentExtras: [String: Any] = [:],
                            dataExtras: [String: Any] = [:],
                            rootExtras: [String: Any] = [:]) throws -> Data {
            var project: [String: Any] = ["id": projectID]
            for (key, value) in projectExtras { project[key] = value }
            var environment: [String: Any] = ["id": environmentID, "canAccess": canAccess]
            for (key, value) in environmentExtras { environment[key] = value }
            var data: [String: Any] = ["project": project, "environment": environment, "serviceInstance": instance]
            for (key, value) in dataExtras { data[key] = value }
            var root: [String: Any] = ["data": data]
            for (key, value) in rootExtras { root[key] = value }
            return try json(root)
        }
        let goodActor = try actorResponse()
        let goodTarget = try targetResponse()
        let goodMutation = try json(["data": ["variableUpsert": true]])

        // The envelope is an exact, short-lived descriptor bound to this native
        // executable, one local HTTPS endpoint, one actor, and one variable.
        try check(envelope.runID == runID && envelope.slotID == slotID, "valid envelope retains its run and slot")
        try check(envelope.issuedAt == now - 1 && envelope.expiresAt == now + 299, "valid envelope retains its operation window")
        try check(envelope.codeHash == codeHash && envelope.authSHA256 == BridgeDigest.hex(goodAuth), "valid envelope binds source and public auth fixture hashes")
        try check(envelope.endpoint == endpoint && envelope.active(at: envelope.issuedAt), "envelope is active at its inclusive issue time")
        try check(envelope.active(at: now) && !envelope.active(at: envelope.expiresAt), "envelope expires at its exclusive deadline")
        try check(!envelope.active(at: envelope.issuedAt - 1), "envelope is inactive before issue time")
        try check(rejects { _ = try AdoptionEnvelope.decode(Data("not-json".utf8), now: now, actualHash: codeHash) }, "malformed envelope is rejected")
        let duplicateEnvelope = Data("{\"version\":1,\"version\":1}".utf8)
        try check(rejects { _ = try AdoptionEnvelope.decode(duplicateEnvelope, now: now, actualHash: codeHash) }, "duplicate envelope members are rejected")
        var missingEnvelopeField = envelopeObject(); missingEnvelopeField.removeValue(forKey: "authSHA256")
        try check(rejects { _ = try decodeEnvelope(missingEnvelopeField) }, "missing envelope field is rejected")
        var extraEnvelopeField = envelopeObject(); extraEnvelopeField["arbitraryTarget"] = "production"
        try check(rejects { _ = try decodeEnvelope(extraEnvelopeField) }, "unknown envelope field is rejected")
        let invalidEnvelopeValues: [(String, Any)] = [
            ("version", true), ("mode", "production"), ("operation", "live-adoption"),
            ("runID", "not-a-uuid"), ("slotID", "not-a-uuid"),
            ("codeHash", String(repeating: "e", count: 40)),
            ("endpoint", "http://127.0.0.1:45678/graphql/v2"),
            ("endpoint", "https://localhost:45678/graphql/v2"),
            ("endpoint", "https://127.0.0.1:1023/graphql/v2"),
            ("endpoint", "https://127.0.0.1:65536/graphql/v2"),
            ("endpoint", "https://127.0.0.1:45678/other"),
            ("endpoint", "https://user@127.0.0.1:45678/graphql/v2"),
            ("endpoint", "https://example.com:45678/graphql/v2"),
            ("authSHA256", "bad"), ("caSHA256", "bad"),
            ("curlSHA256", "bad"), ("curlCodeHash", "bad"),
            ("actorID", "wrong"), ("consumer", "arbitrary"),
            ("projectID", "wrong"), ("environmentID", "wrong"),
            ("serviceID", "wrong"), ("variable", "OTHER_SECRET")
        ]
        for (name, value) in invalidEnvelopeValues {
            var object = envelopeObject(); object[name] = value
            try check(rejects { _ = try decodeEnvelope(object) }, "envelope rejects invalid \(name)")
        }
        try check(rejects { _ = try decodeEnvelope(envelopeObject(), actualHash: String(repeating: "f", count: 40)) }, "envelope rejects a different native code identity")
        try check(rejects { _ = try decodeEnvelope(envelopeObject(issuedAt: now + 1)) }, "future-issued envelope is rejected")
        try check(rejects { _ = try decodeEnvelope(envelopeObject(issuedAt: now - 301)) }, "envelope older than five minutes is rejected")
        try check(rejects { _ = try decodeEnvelope(envelopeObject(expiresAt: now)) }, "already-expired envelope is rejected")
        try check(rejects { _ = try decodeEnvelope(envelopeObject(expiresAt: now + 301)) }, "envelope lifetime over five minutes is rejected")
        try check(rejects { _ = try decodeEnvelope(envelopeObject(), at: now + 300) }, "envelope is rejected after expiration")

        // The request builders have fixed operation text and IDs. Only the
        // final mutation receives the delayed, slot-bound public value.
        let actorRequest = try StrictJSON.object(AdoptionPolicy.body(stage: .actor, value: nil, slotID: slotID))
        try check(Set(actorRequest.keys) == Set(["query", "variables"]), "actor request has only query and variables")
        try check(actorRequest["query"] as? String == "query Active054Actor { me { id } }", "actor request selects only the current actor ID")
        try check((actorRequest["variables"] as? [String: Any])?.isEmpty == true, "actor request has no caller-controlled variables")
        let targetRequest = try StrictJSON.object(AdoptionPolicy.body(stage: .target, value: nil, slotID: slotID))
        let expectedTargetQuery = "query Active054Target($projectID: String!, $environmentID: String!, $serviceID: String!) { project(id: $projectID) { id } environment(id: $environmentID, projectId: $projectID) { id canAccess } serviceInstance(environmentId: $environmentID, serviceId: $serviceID) { id serviceId environmentId } }"
        try check(Set(targetRequest.keys) == Set(["query", "variables"]), "target request has only query and variables")
        try check(targetRequest["query"] as? String == expectedTargetQuery, "target request uses the approved exact metadata query")
        let expectedVariables: [String: Any] = ["projectID": ConsumerTarget.projectID,
            "environmentID": ConsumerTarget.environmentID, "serviceID": ConsumerTarget.serviceID]
        let actualVariables = targetRequest["variables"] as? [String: Any] ?? [:]
        try check(Set(actualVariables.keys) == Set(expectedVariables.keys), "target request has exactly three fixed IDs")
        try check(actualVariables["projectID"] as? String == ConsumerTarget.projectID, "target request pins the project ID")
        try check(actualVariables["environmentID"] as? String == ConsumerTarget.environmentID, "target request pins the Production environment ID")
        try check(actualVariables["serviceID"] as? String == ConsumerTarget.serviceID, "target request pins the service ID")

        let mutationRequest = try StrictJSON.object(AdoptionPolicy.body(stage: .upsert, value: publicValue, slotID: slotID))
        try check(Set(mutationRequest.keys) == Set(["operationName", "query", "variables"]), "mutation request has only the fixed GraphQL fields")
        try check(mutationRequest["operationName"] as? String == "Active054VariableUpsert", "mutation operation name is fixed")
        try check(mutationRequest["query"] as? String == "mutation Active054VariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }", "mutation is the singleton variableUpsert")
        let mutationVariables = mutationRequest["variables"] as? [String: Any] ?? [:]
        try check(Set(mutationVariables.keys) == Set(["input"]), "mutation has exactly one input object")
        let input = mutationVariables["input"] as? [String: Any] ?? [:]
        try check(Set(input.keys) == Set(["projectId", "environmentId", "serviceId", "name", "value", "skipDeploys"]), "mutation input has only fixed singleton fields")
        try check(input["projectId"] as? String == ConsumerTarget.projectID, "mutation pins the project")
        try check(input["environmentId"] as? String == ConsumerTarget.environmentID, "mutation pins the environment")
        try check(input["serviceId"] as? String == ConsumerTarget.serviceID, "mutation pins the service")
        try check(input["name"] as? String == "OPENAI_API_KEY", "mutation pins the variable name")
        try check(input["value"] as? String == String(decoding: publicValue, as: UTF8.self), "mutation carries only the slot-bound public sentinel")
        let skipDeploys = input["skipDeploys"] as? NSNumber
        try check(skipDeploys.map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } == true, "mutation requires Boolean skipDeploys true")
        for (stage, value) in [(AdoptionStage.actor, publicValue), (.target, publicValue), (.upsert, nil)] as [(AdoptionStage, Data?)] {
            try check(rejects { _ = try AdoptionPolicy.body(stage: stage, value: value, slotID: slotID) }, "\(stage.rawValue) rejects a missing or premature value")
        }
        try check(rejects { _ = try AdoptionPolicy.body(stage: .upsert, value: Data("REAL_OR_UNKNOWN_VALUE".utf8), slotID: slotID) }, "mutation builder rejects any non-sentinel value")
        try check(rejects { _ = try AdoptionPolicy.body(stage: .upsert, value: publicValue, slotID: "not-a-uuid") }, "mutation builder rejects an invalid slot ID")

        // Response admission requires exact JSON shapes, exact IDs, and JSON
        // Booleans. A successful HTTP status alone is insufficient.
        try check(AdoptionPolicy.acceptsActor(goodActor), "exact current actor response is accepted")
        try check(!AdoptionPolicy.acceptsActor(try actorResponse("00000000-0000-4000-8000-000000000000")), "different actor response is refused")
        try check(!AdoptionPolicy.acceptsActor(try actorResponse(42)), "numeric actor ID is refused")
        try check(!AdoptionPolicy.acceptsActor(Data("not-json".utf8)), "malformed actor response is refused")
        try check(!AdoptionPolicy.acceptsActor(Data("{}".utf8)), "missing actor response is refused")
        try check(!AdoptionPolicy.acceptsActor(try actorResponse(meExtras: ["name": "unexpected"])), "extra actor field is refused")
        try check(!AdoptionPolicy.acceptsActor(try actorResponse(dataExtras: ["project": [:]])), "partial actor shape is refused")
        try check(!AdoptionPolicy.acceptsActor(try actorResponse(rootExtras: ["errors": []])), "actor GraphQL errors are refused")
        try check(!AdoptionPolicy.acceptsActor(Data("{\"data\":{\"me\":{\"id\":\"\(actorID)\",\"id\":\"other\"}}}".utf8)), "duplicate actor ID is refused")

        try check(AdoptionPolicy.acceptsTarget(goodTarget), "exact project environment and service instance response is accepted")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(projectID: "wrong")), "wrong project ID is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(environmentID: "wrong")), "wrong environment ID is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(canAccess: false)), "canAccess false is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(canAccess: 1)), "numeric one is not Boolean canAccess true")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(instance: ["id": instanceID,
            "serviceId": "wrong", "environmentId": ConsumerTarget.environmentID])), "wrong instance service ID is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(instance: ["id": instanceID,
            "serviceId": ConsumerTarget.serviceID, "environmentId": "wrong"])), "wrong instance environment ID is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(instance: ["id": "not-a-uuid",
            "serviceId": ConsumerTarget.serviceID, "environmentId": ConsumerTarget.environmentID])), "malformed instance ID is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(instance: ["id": instanceID.uppercased(),
            "serviceId": ConsumerTarget.serviceID, "environmentId": ConsumerTarget.environmentID])), "noncanonical instance UUID is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(instance: ["id": instanceID,
            "serviceId": ConsumerTarget.serviceID, "environmentId": ConsumerTarget.environmentID, "name": "extra"])), "extra instance field is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(projectExtras: ["name": "extra"])), "extra project field is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(environmentExtras: ["name": "extra"])), "extra environment field is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(dataExtras: ["extra": true])), "extra target data field is refused")
        try check(!AdoptionPolicy.acceptsTarget(try targetResponse(rootExtras: ["errors": []])), "target GraphQL errors are refused")
        try check(!AdoptionPolicy.acceptsTarget(Data("not-json".utf8)), "malformed target response is refused")
        try check(!AdoptionPolicy.acceptsTarget(Data("{}".utf8)), "missing target response is refused")
        try check(!AdoptionPolicy.acceptsTarget(Data("{\"data\":{\"project\":{\"id\":\"\(ConsumerTarget.projectID)\",\"id\":\"wrong\"},\"environment\":{},\"serviceInstance\":{}}}".utf8)), "duplicate target member is refused")

        func reply(_ body: Data, clean: Bool = true, status: Int = 200,
                   childLaunched: Bool = true) -> AdoptionReply {
            AdoptionReply(clean: clean, status: status, body: body, childLaunched: childLaunched)
        }
        func normalReply(_ stage: AdoptionStage) -> AdoptionReply {
            switch stage {
            case .actor: return reply(goodActor)
            case .target: return reply(goodTarget)
            case .upsert: return reply(goodMutation)
            }
        }
        func execute(_ session: ConsumerFlowSession, auth: Data?, value: Data?,
                     clock: @escaping () -> Int64,
                     validate: @escaping (Trace) -> Bool,
                     response: (AdoptionStage) -> AdoptionReply,
                     afterValue: (() -> Void)? = nil,
                     afterSend: ((AdoptionStage) -> Void)? = nil) -> Trace {
            var trace = Trace()
            session.run(now: clock,
                validate: {
                    trace.validationCalls += 1
                    trace.events.append("validate")
                    return validate(trace)
                },
                auth: {
                    trace.authCalls += 1
                    trace.events.append("auth")
                    return auth
                },
                value: {
                    trace.valueCalls += 1
                    trace.events.append("value")
                    afterValue?()
                    return value
                },
                send: { stage, sentValue, syntheticAuth in
                    trace.stages.append(stage.rawValue)
                    trace.values.append(sentValue)
                    trace.authTokens.append(syntheticAuth.token)
                    trace.events.append("send-" + stage.rawValue)
                    trace.sawProcessing = trace.sawProcessing || session.state.rawValue == "processing"
                    let result = response(stage)
                    if result.childLaunched { trace.childLaunches += 1 }
                    afterSend?(stage)
                    return result
                })
            return trace
        }
        func validEnvelope(for auth: Data = goodAuth, expiresAt: Int64 = now + 299) throws -> AdoptionEnvelope {
            try decodeEnvelope(envelopeObject(auth: auth, expiresAt: expiresAt))
        }
        func session(for auth: Data = goodAuth, expiresAt: Int64 = now + 299) throws -> ConsumerFlowSession {
            ConsumerFlowSession(envelope: try validEnvelope(for: auth, expiresAt: expiresAt))
        }

        // Happy path proves auth once, validates every boundary, and delays
        // the value callback until both read preflights have passed.
        let success = try session()
        let successTrace = execute(success, auth: goodAuth, value: publicValue,
            clock: { now }, validate: { _ in true }, response: normalReply)
        try check(success.state.rawValue == "fixtureAccepted", "all three exact fixture stages produce fixtureAccepted")
        try check(successTrace.authCalls == 1 && success.authAttempts == 1, "successful sequence reads synthetic auth exactly once")
        try check(successTrace.valueCalls == 1 && success.valueAttempts == 1, "successful sequence reads the public value exactly once")
        try check(successTrace.stages == ["actor", "target", "upsert"], "successful sequence sends actor then target then one mutation")
        try check(success.transportAttempts == 3 && successTrace.childLaunches == 3 && success.curlChildren == 3, "transport and launched-child counters are distinct and exact")
        try check(successTrace.sawProcessing, "session enters processing before invoking external callbacks")
        try check(successTrace.values.count == 3 && successTrace.values[0] == nil && successTrace.values[1] == nil && successTrace.values[2] == publicValue, "preflight requests contain no value and mutation receives the sentinel")
        try check(successTrace.authTokens == [publicAuth, publicAuth, publicAuth], "every request receives only the selected public auth fixture")
        try check(successTrace.validationCalls >= 5, "validation runs before auth, both reads, value access, and mutation")
        try check(successTrace.events.first == "validate" && successTrace.events.last == "send-upsert", "validation starts the sequence and mutation ends it")
        for action in ["auth", "send-actor", "send-target", "value", "send-upsert"] {
            guard let actionIndex = successTrace.events.firstIndex(of: action) else {
                try check(false, "successful sequence includes \(action)"); continue
            }
            try check(successTrace.events[..<actionIndex].contains("validate"), "validation precedes \(action)")
        }

        // Initial expiry and cancellation prevent even the first auth callback.
        let expired = try session()
        let expiredTrace = execute(expired, auth: goodAuth, value: publicValue,
            clock: { envelope.expiresAt }, validate: { _ in true }, response: normalReply)
        try check(expired.state.rawValue == "expired" && expiredTrace.authCalls == 0, "expired operation stops before synthetic auth read")
        try check(expired.authAttempts == 0 && expired.valueAttempts == 0 && expired.transportAttempts == 0, "expired operation performs no later work")
        let cancelled = try session()
        cancelled.cancel()
        let cancelledTrace = execute(cancelled, auth: goodAuth, value: publicValue,
            clock: { now }, validate: { _ in true }, response: normalReply)
        try check(cancelled.state.rawValue == "cancelled", "ready session can be cancelled")
        try check(cancelledTrace.authCalls == 0 && cancelledTrace.valueCalls == 0 && cancelledTrace.stages.isEmpty, "cancelled session performs no callbacks")

        // Invalid authentication is terminal before either read query or value.
        var invalidAuthCases = [("missing", Optional<Data>.none)]
        invalidAuthCases.append(("malformed", Data("not-json".utf8)))
        invalidAuthCases.append(("fallback-only", try json(["user": ["token": "PUBLIC_LEGACY_UNUSED", "tokenExpiresAt": now + 3600]])))
        invalidAuthCases.append(("wrong-token", try authData(token: "OTHER_TOKEN")))
        invalidAuthCases.append(("sixty-second-margin", try authData(expiry: now + 60)))
        invalidAuthCases.append(("short-of-operation-expiry", try authData(expiry: now + 298)))
        invalidAuthCases.append(("over-one-hour", try authData(expiry: now + 3601)))
        invalidAuthCases.append(("boolean-expiry", try authData(expiry: true)))
        invalidAuthCases.append(("fractional-expiry", try authData(expiry: Double(now + 3600) + 0.5)))
        invalidAuthCases.append(("duplicate-token", Data("{\"user\":{\"accessToken\":\"ACTIVE054_PUBLIC_AUTH\",\"accessToken\":\"PUBLIC_LEGACY_UNUSED\",\"tokenExpiresAt\":\(now + 3600)}}".utf8)))
        for (name, candidate) in invalidAuthCases {
            let bytes = candidate ?? Data()
            let invalidSession = try session(for: candidate ?? goodAuth)
            let trace = execute(invalidSession, auth: candidate, value: publicValue,
                clock: { now }, validate: { _ in true }, response: normalReply)
            try check(invalidSession.state.rawValue == "authRejected", "\(name) authentication is rejected")
            try check(trace.authCalls == 1 && invalidSession.authAttempts == 1, "\(name) authentication is attempted once")
            try check(trace.valueCalls == 0 && trace.stages.isEmpty && invalidSession.transportAttempts == 0, "\(name) authentication failure launches no request or value read")
            _ = bytes
        }
        let hashMismatchSession = try session()
        let hashMismatch = execute(hashMismatchSession, auth: Data("{\"user\":{}}".utf8), value: publicValue,
            clock: { now }, validate: { _ in true }, response: normalReply)
        try check(hashMismatchSession.state.rawValue == "authRejected" && hashMismatch.authCalls == 1, "auth content must match its public fixture hash")
        try check(hashMismatch.valueCalls == 0 && hashMismatch.stages.isEmpty, "auth hash mismatch blocks value and transport")

        // Revalidation failures at each boundary stop the next action. The
        // counters show exactly which callback had already run.
        let blockCases: [(String, (Trace) -> Bool, Int, Int, [String])] = [
            ("before-auth", { $0.authCalls == 0 && $0.stages.isEmpty }, 0, 0, []),
            ("before-actor", { $0.authCalls == 1 && $0.stages.isEmpty }, 1, 0, []),
            ("after-actor", { $0.stages.count == 1 }, 1, 0, ["actor"]),
            ("after-target", { $0.stages.count == 2 && $0.valueCalls == 0 }, 1, 0, ["actor", "target"]),
            ("after-value", { $0.stages.count == 2 && $0.valueCalls == 1 }, 1, 1, ["actor", "target"])
        ]
        for (name, blocked, expectedAuth, expectedValue, expectedStages) in blockCases {
            let blockedSession = try session()
            let trace = execute(blockedSession, auth: goodAuth, value: publicValue,
                clock: { now }, validate: { !blocked($0) }, response: normalReply)
            try check(blockedSession.state.rawValue == "blocked", "source validation drift \(name) blocks the session")
            try check(trace.authCalls == expectedAuth && trace.valueCalls == expectedValue, "source validation drift \(name) stops before later callbacks")
            try check(trace.stages == expectedStages && blockedSession.transportAttempts == expectedStages.count, "source validation drift \(name) prevents later transport")
            try check(blockedSession.valueAttempts == expectedValue, "source validation drift \(name) preserves the value-read count")
        }

        // Expiry and auth freshness are rechecked after preflight and value
        // access, so no later query, value read, or uncertain write can occur.
        for stopAfter in ["actor", "target"] {
            var clock = now
            let expiringSession = try session()
            let trace = execute(expiringSession, auth: goodAuth, value: publicValue,
                clock: { clock }, validate: { _ in true }, response: normalReply,
                afterSend: { stage in if stage.rawValue == stopAfter { clock = envelope.expiresAt } })
            try check(expiringSession.state.rawValue == "expired", "operation expiry after \(stopAfter) is terminal")
            if stopAfter == "actor" {
                try check(trace.valueCalls == 0 && trace.stages == ["actor"] && expiringSession.transportAttempts == 1,
                    "operation expiry after actor prevents the target and value")
            } else {
                try check(trace.stages == ["actor", "target"] && expiringSession.transportAttempts == 2, "operation expiry after target prevents mutation")
            }
        }
        var afterValueClock = now
        let expiringAfterValue = try session()
        let afterValueTrace = execute(expiringAfterValue, auth: goodAuth, value: publicValue,
            clock: { afterValueClock }, validate: { _ in true }, response: normalReply,
            afterValue: { afterValueClock = envelope.expiresAt })
        try check(expiringAfterValue.state.rawValue == "expired", "operation expiry after value read is terminal")
        try check(afterValueTrace.valueCalls == 1 && afterValueTrace.stages == ["actor", "target"], "expiry after value read prevents mutation")

        let marginAuth = try authData(expiry: now + 61)
        let marginEnvelope = try session(for: marginAuth, expiresAt: now + 60)
        var marginClock = now
        let marginTrace = execute(marginEnvelope, auth: marginAuth, value: publicValue,
            clock: { marginClock }, validate: { _ in true }, response: normalReply,
            afterSend: { if $0 == .actor { marginClock = now + 1 } })
        try check(marginEnvelope.state.rawValue == "expired", "auth expiry margin is rechecked after actor preflight")
        try check(marginTrace.stages == ["actor"] && marginTrace.valueCalls == 0, "expired auth margin prevents later request and value access")

        // A preflight response must pass transport, status, strict shape and
        // stage-specific identity checks before the value callback is reachable.
        let failedActorReplies: [(AdoptionReply, String)] = [
            (reply(try actorResponse("00000000-0000-4000-8000-000000000000")), "preflightDenied"),
            (reply(Data("not-json".utf8)), "preflightDenied"),
            (reply(try actorResponse(), clean: false), "deliveryUnknown"),
            (reply(try actorResponse(), status: 401), "preflightDenied"),
            (reply(try actorResponse(), childLaunched: false), "blocked"),
            (reply(try actorResponse(), status: 503), "deliveryUnknown"),
            (reply(try actorResponse(rootExtras: ["errors": [["message": "denied"]]])), "preflightDenied")
        ]
        for (index, (failedReply, expectedPhase)) in failedActorReplies.enumerated() {
            let failed = try session()
            let trace = execute(failed, auth: goodAuth, value: publicValue,
                clock: { now }, validate: { _ in true }, response: { stage in stage == .actor ? failedReply : normalReply(stage) })
            try check(failed.state.rawValue == expectedPhase, "actor transport or response failure \(index) has the terminal phase")
            try check(trace.stages == ["actor"] && trace.valueCalls == 0, "actor failure \(index) prevents target, value, and mutation")
            try check(failed.transportAttempts == 1 && failed.valueAttempts == 0, "actor failure \(index) has one transport and zero value attempts")
        }
        let failedTargetBodies = [
            try targetResponse(canAccess: false),
            try targetResponse(canAccess: 1),
            try targetResponse(projectID: "wrong"),
            try targetResponse(instance: ["id": "not-a-uuid", "serviceId": ConsumerTarget.serviceID,
                "environmentId": ConsumerTarget.environmentID]),
            try targetResponse(rootExtras: ["errors": [["message": "denied"]]]),
            Data("not-json".utf8)
        ]
        for (index, body) in failedTargetBodies.enumerated() {
            let failed = try session()
            let trace = execute(failed, auth: goodAuth, value: publicValue,
                clock: { now }, validate: { _ in true }, response: { stage in
                    if stage == .target { return reply(body) }
                    return normalReply(stage)
                })
            try check(failed.state.rawValue == "preflightDenied", "target response failure \(index) denies preflight")
            try check(trace.stages == ["actor", "target"] && trace.valueCalls == 0, "target failure \(index) prevents value and mutation")
            try check(failed.transportAttempts == 2 && failed.valueAttempts == 0, "target failure \(index) has exactly two transport attempts and no value attempt")
        }
        let failedTargetReplies: [(AdoptionReply, String)] = [
            (reply(goodTarget, clean: false), "deliveryUnknown"),
            (reply(goodTarget, status: 503), "deliveryUnknown"),
            (reply(goodTarget, childLaunched: false), "blocked"),
            (reply(goodTarget, status: 403), "preflightDenied")
        ]
        for (failedReply, expectedPhase) in failedTargetReplies {
            let failed = try session()
            let trace = execute(failed, auth: goodAuth, value: publicValue,
                clock: { now }, validate: { _ in true }, response: { $0 == .target ? failedReply : normalReply($0) })
            try check(failed.state.rawValue == expectedPhase && trace.valueCalls == 0, "target transport failure blocks value access")
            try check(trace.stages == ["actor", "target"], "target transport failure has no mutation stage")
        }

        // A value mismatch, absence, or expiry is terminal and never invokes
        // the mutation callback.
        for candidate in [Optional<Data>.none, Data("wrong-public-value".utf8), publicValue + Data([0])] {
            let rejectedValue = try session()
            let trace = execute(rejectedValue, auth: goodAuth, value: candidate,
                clock: { now }, validate: { _ in true }, response: normalReply)
            try check(rejectedValue.state.rawValue == "valueRejected", "absent or mismatched value is rejected")
            try check(trace.valueCalls == 1 && rejectedValue.valueAttempts == 1, "value rejection counts one callback")
            try check(trace.stages == ["actor", "target"] && rejectedValue.transportAttempts == 2, "value rejection prevents the mutation request")
        }

        // The write response must be a clean, exact JSON Boolean success. Any
        // launched but uncertain write is terminal and is never retried.
        let numericTrueMutation = try json(["data": ["variableUpsert": 1]])
        let falseMutation = try json(["data": ["variableUpsert": false]])
        let mutationFailures: [(AdoptionReply, String)] = [
            (reply(goodMutation, clean: false), "deliveryUnknown"),
            (reply(goodMutation, status: 503), "deliveryUnknown"),
            (reply(numericTrueMutation), "deliveryUnknown"),
            (reply(falseMutation), "deliveryUnknown"),
            (reply(Data("not-json".utf8)), "deliveryUnknown"),
            (reply(try json(["data": ["variableUpsert": true], "errors": []])), "deliveryUnknown"),
            (reply(goodMutation, childLaunched: false), "blocked")
        ]
        for (index, (failedReply, expectedPhase)) in mutationFailures.enumerated() {
            let failed = try session()
            let trace = execute(failed, auth: goodAuth, value: publicValue,
                clock: { now }, validate: { _ in true }, response: { stage in stage == .upsert ? failedReply : normalReply(stage) })
            try check(failed.state.rawValue == expectedPhase, "mutation failure \(index) has the correct terminal phase")
            try check(trace.stages == ["actor", "target", "upsert"] && trace.valueCalls == 1, "mutation failure \(index) has one read and one mutation attempt")
            try check(trace.childLaunches == (failedReply.childLaunched ? 3 : 2), "mutation failure \(index) counts only launched transport children")
            let priorTransport = failed.transportAttempts
            let priorAuth = failed.authAttempts
            let priorValue = failed.valueAttempts
            let priorChildren = failed.curlChildren
            let replayTrace = execute(failed, auth: goodAuth, value: publicValue,
                clock: { now }, validate: { _ in true }, response: normalReply)
            try check(replayTrace.authCalls == 0 && replayTrace.valueCalls == 0 && replayTrace.stages.isEmpty, "mutation failure \(index) cannot be replayed")
            try check(failed.transportAttempts == priorTransport && failed.authAttempts == priorAuth &&
                failed.valueAttempts == priorValue && failed.curlChildren == priorChildren, "mutation failure \(index) preserves terminal counters")
        }
        let unknownMutation = try session()
        let unknownTrace = execute(unknownMutation, auth: goodAuth, value: publicValue,
            clock: { now }, validate: { _ in true }, response: { stage in
                stage == .upsert ? reply(goodMutation, clean: false, status: 200) : normalReply(stage)
            })
        try check(unknownMutation.state.rawValue == "deliveryUnknown", "launched mutation with uncertain delivery enters deliveryUnknown")
        try check(unknownTrace.childLaunches == 3 && unknownMutation.curlChildren == 3, "unknown mutation records the launched child")

        // A fully qualified fixture is still not an adoption or write grant.
        let replayableSuccess = try session()
        _ = execute(replayableSuccess, auth: goodAuth, value: publicValue,
            clock: { now }, validate: { _ in true }, response: normalReply)
        replayableSuccess.cancel()
        let replayTrace = execute(replayableSuccess, auth: goodAuth, value: publicValue,
            clock: { now }, validate: { _ in true }, response: normalReply)
        try check(replayableSuccess.state.rawValue == "fixtureAccepted", "cancel does not rewrite a terminal accepted fixture")
        try check(replayTrace.authCalls == 0 && replayTrace.valueCalls == 0 && replayTrace.stages.isEmpty, "successful session replay is a no-op")

        // Reentrant calls during processing cannot issue a second auth read,
        // value read, or transport request.
        let reentrant = try session()
        var nestedAuthCalls = 0, nestedValueCalls = 0, nestedStages = 0
        var entered = false
        let reentrantTrace = execute(reentrant, auth: goodAuth, value: publicValue,
            clock: { now }, validate: { _ in true }, response: { stage in
                if stage == .actor && !entered {
                    entered = true
                    reentrant.run(now: { now }, validate: { true },
                        auth: { nestedAuthCalls += 1; return goodAuth },
                        value: { nestedValueCalls += 1; return publicValue },
                        send: { _, _, _ in nestedStages += 1; return reply(goodMutation) })
                }
                return normalReply(stage)
            })
        try check(reentrantTrace.sawProcessing && entered, "reentrant call occurs while the first run is processing")
        try check(nestedAuthCalls == 0 && nestedValueCalls == 0 && nestedStages == 0, "reentrant call cannot repeat any callback")
        try check(reentrant.state.rawValue == "fixtureAccepted" && reentrant.authAttempts == 1 && reentrant.valueAttempts == 1 && reentrant.transportAttempts == 3, "original run alone determines terminal counters")

        // File provenance tests use a caller-supplied private Q directory.
        // Every synthetic fixture is retained; this test never reads auth,
        // environment, Keychain, or any pre-existing file.
        guard CommandLine.arguments.count == 2 else {
            throw NSError(domain: "NativeAdoptionQualificationTests", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Pass the private Q directory as the sole test argument"])
        }
        let suppliedRoot = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
        var suppliedRootInfo = stat()
        guard suppliedRoot.path == suppliedRoot.resolvingSymlinksInPath().path,
              lstat(suppliedRoot.path, &suppliedRootInfo) == 0,
              suppliedRootInfo.st_uid == getuid(), suppliedRootInfo.st_mode & S_IFMT == S_IFDIR,
              suppliedRootInfo.st_mode & 0o777 == 0o700 else {
            throw NSError(domain: "NativeAdoptionQualificationTests", code: 3,
                userInfo: [NSLocalizedDescriptionKey: "Private Q directory must be canonical, user-owned, and mode 0700"])
        }
        let fileRoot = suppliedRoot.appendingPathComponent("file-pin-fixtures-" + UUID().uuidString.lowercased())
        func createDirectory(_ url: URL, mode: mode_t = 0o700) throws {
            let made = url.path.withCString { Darwin.mkdir($0, mode) }
            guard made == 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 4,
                    userInfo: [NSLocalizedDescriptionKey: "Could not create new retained fixture directory"])
            }
            let changed = url.path.withCString { Darwin.chmod($0, mode) }
            guard changed == 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 5,
                    userInfo: [NSLocalizedDescriptionKey: "Could not set retained fixture directory mode"])
            }
        }
        func writeFixture(_ bytes: Data, to url: URL, mode: mode_t = 0o600) throws {
            let fd = url.path.withCString {
                Darwin.open($0, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode)
            }
            guard fd >= 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 6,
                    userInfo: [NSLocalizedDescriptionKey: "Could not create a new retained fixture file"])
            }
            defer { _ = Darwin.close(fd) }
            guard Darwin.fchmod(fd, mode) == 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 7,
                    userInfo: [NSLocalizedDescriptionKey: "Could not set retained fixture file mode"])
            }
            let written = bytes.withUnsafeBytes { raw in
                Darwin.write(fd, raw.baseAddress!, raw.count)
            }
            guard written == bytes.count, Darwin.fsync(fd) == 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 8,
                    userInfo: [NSLocalizedDescriptionKey: "Could not write retained fixture bytes"])
            }
        }
        func appendFixture(_ bytes: Data, to url: URL) throws {
            let fd = url.path.withCString { Darwin.open($0, O_WRONLY | O_APPEND | O_NOFOLLOW | O_CLOEXEC) }
            guard fd >= 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 9,
                    userInfo: [NSLocalizedDescriptionKey: "Could not open task-owned fixture for append"])
            }
            defer { _ = Darwin.close(fd) }
            let written = bytes.withUnsafeBytes { raw in Darwin.write(fd, raw.baseAddress!, raw.count) }
            guard written == bytes.count, Darwin.fsync(fd) == 0 else {
                throw NSError(domain: "NativeAdoptionQualificationTests", code: 10,
                    userInfo: [NSLocalizedDescriptionKey: "Could not append task-owned fixture bytes"])
            }
        }
        try createDirectory(fileRoot)
        try check(fileRoot.path == fileRoot.resolvingSymlinksInPath().path, "new fixture root is a canonical directory")

        let stableURL = fileRoot.appendingPathComponent("stable-value.txt")
        try writeFixture(publicValue, to: stableURL)
        let stablePin = try AdoptionFilePin(stableURL)
        try check(stablePin.matches(), "pinned public fixture initially matches its file and parent metadata")
        try check(try stablePin.read() == publicValue, "pinned public fixture returns the expected synthetic bytes once")
        try check(stablePin.reads == 1, "first public fixture read increments the content-read counter")
        try check(stablePin.matches() && stablePin.reads == 1, "metadata revalidation does not count as another content read")
        try check(rejects { _ = try stablePin.read() } && stablePin.reads == 1,
            "pinned fixture refuses a second content read without incrementing the counter")
        let mutationSuffix = Data("-mutated".utf8)
        try appendFixture(mutationSuffix, to: stableURL)
        try check(!stablePin.matches() && stablePin.reads == 1, "in-place public fixture mutation is detected without a content reread")
        try check(rejects { _ = try stablePin.read() }, "changed pinned file is refused before content access")
        try check(stablePin.reads == 1, "changed pinned file does not increment the read counter")

        let unsafeModeURL = fileRoot.appendingPathComponent("unsafe-mode.txt")
        try writeFixture(publicValue, to: unsafeModeURL, mode: 0o644)
        try check(rejects { _ = try AdoptionFilePin(unsafeModeURL) }, "group/world-readable fixture mode is refused")

        let symlinkTarget = fileRoot.appendingPathComponent("symlink-target.txt")
        let symlinkURL = fileRoot.appendingPathComponent("final-symlink.txt")
        try writeFixture(publicValue, to: symlinkTarget)
        let symlinkResult = symlinkTarget.path.withCString { target in
            symlinkURL.path.withCString { linkPath in Darwin.symlink(target, linkPath) }
        }
        try check(symlinkResult == 0, "task-owned final symlink fixture is retained")
        try check(rejects { _ = try AdoptionFilePin(symlinkURL) }, "final symlink is refused before reading its target")

        let hardlinkSource = fileRoot.appendingPathComponent("hardlink-source.txt")
        let hardlinkAlias = fileRoot.appendingPathComponent("hardlink-alias.txt")
        try writeFixture(publicValue, to: hardlinkSource)
        let hardlinkResult = hardlinkSource.path.withCString { source in
            hardlinkAlias.path.withCString { alias in Darwin.link(source, alias) }
        }
        try check(hardlinkResult == 0, "task-owned hardlink fixture is retained")
        var hardlinkInfo = stat()
        try check(lstat(hardlinkSource.path, &hardlinkInfo) == 0 && hardlinkInfo.st_nlink == 2,
            "hardlink fixture has two links before admission")
        try check(rejects { _ = try AdoptionFilePin(hardlinkSource) }, "multiply-linked fixture is refused")

        let looseParent = fileRoot.appendingPathComponent("loose-parent")
        try createDirectory(looseParent, mode: 0o750)
        let looseParentFile = looseParent.appendingPathComponent("value.txt")
        try writeFixture(publicValue, to: looseParentFile)
        try check(rejects { _ = try AdoptionFilePin(looseParentFile) }, "non-0700 fixture parent is refused")

        let originalParent = fileRoot.appendingPathComponent("original-parent")
        let renamedParent = fileRoot.appendingPathComponent("renamed-parent")
        try createDirectory(originalParent)
        let originalValue = originalParent.appendingPathComponent("value.txt")
        try writeFixture(publicValue, to: originalValue)
        let parentPin = try AdoptionFilePin(originalValue)
        try check(try parentPin.read() == publicValue && parentPin.reads == 1, "parent-replacement fixture is read once before rename")
        let renameResult = originalParent.path.withCString { oldPath in
            renamedParent.path.withCString { newPath in Darwin.rename(oldPath, newPath) }
        }
        try check(renameResult == 0, "task-owned pinned parent is renamed and retained under its new path")
        try check(FileManager.default.fileExists(atPath: renamedParent.appendingPathComponent("value.txt").path),
            "renamed parent and original fixture remain retained")
        try check(!parentPin.matches(), "rename makes the original pinned path fail metadata revalidation")
        try check(rejects { _ = try parentPin.read() } && parentPin.reads == 1,
            "renamed pinned parent cannot cause a second content read")
        try createDirectory(originalParent)
        let replacementValue = originalParent.appendingPathComponent("value.txt")
        try writeFixture(publicValue, to: replacementValue)
        try check(!parentPin.matches(), "replacement parent path does not inherit the old directory identity")
        try check(rejects { _ = try parentPin.read() } && parentPin.reads == 1,
            "replacement at old parent path is refused without another content read")

        let oversizedURL = fileRoot.appendingPathComponent("oversized-value.txt")
        try writeFixture(Data(repeating: 0x41, count: 16_385), to: oversizedURL)
        try check(rejects { _ = try AdoptionFilePin(oversizedURL) }, "oversized fixture is refused before reading")

        let fifoURL = fileRoot.appendingPathComponent("nonblocking-fifo")
        let fifoResult = fifoURL.path.withCString { Darwin.mkfifo($0, 0o600) }
        try check(fifoResult == 0, "task-owned FIFO fixture is created without opening it")
        try check(rejects { _ = try AdoptionFilePin(fifoURL) }, "FIFO is rejected by metadata before any blocking open")

        // Admission must reject an unsealed root or run ID before opening an
        // operation descriptor. These task-owned paths intentionally contain
        // no descriptor or attempt-claim files.
        let admissionRoot = suppliedRoot.appendingPathComponent("admission-scope-fixtures-" + UUID().uuidString.lowercased())
        try createDirectory(admissionRoot)
        var sealedRunIDs = [runID]
        while sealedRunIDs.count < 32 {
            let candidate = UUID().uuidString.lowercased()
            if candidate != slotID && !sealedRunIDs.contains(candidate) { sealedRunIDs.append(candidate) }
        }
        let scope = AdoptionScope(operationRoot: admissionRoot.path, slotID: slotID,
            notBefore: now, runIDs: sealedRunIDs)
        try check(scope.runIDs.count == 32 && scope.runIDs.contains(runID), "admission fixture scope has 32 unique sealed runs including the known run")

        let alternateRoot = admissionRoot.appendingPathComponent("other-root")
        let wrongRootDirectory = alternateRoot.appendingPathComponent("adoption-op-" + runID)
        let wrongRootOperation = wrongRootDirectory.appendingPathComponent("operation.json")
        let wrongRootClaim = wrongRootDirectory.appendingPathComponent("adoption.attempt")
        try check(!FileManager.default.fileExists(atPath: wrongRootOperation.path) &&
            !FileManager.default.fileExists(atPath: wrongRootClaim.path), "wrong-root input starts without descriptor or claim files")
        try check(rejectsInvalidEnvelope { _ = try AdoptionAdmission.open(path: wrongRootOperation.path,
            actualHash: codeHash, now: now, scope: scope) }, "sealed scope rejects a known run under another root")
        try check(!FileManager.default.fileExists(atPath: wrongRootOperation.path) &&
            !FileManager.default.fileExists(atPath: wrongRootClaim.path) &&
            (try FileManager.default.contentsOfDirectory(atPath: admissionRoot.path)).isEmpty,
            "wrong-root rejection creates no descriptor, claim, or child path")

        var unlistedRunID = UUID().uuidString.lowercased()
        while sealedRunIDs.contains(unlistedRunID) || unlistedRunID == slotID {
            unlistedRunID = UUID().uuidString.lowercased()
        }
        let unlistedDirectory = admissionRoot.appendingPathComponent("adoption-op-" + unlistedRunID)
        let unlistedOperation = unlistedDirectory.appendingPathComponent("operation.json")
        let unlistedClaim = unlistedDirectory.appendingPathComponent("adoption.attempt")
        try check(!scope.runIDs.contains(unlistedRunID) &&
            !FileManager.default.fileExists(atPath: unlistedOperation.path) &&
            !FileManager.default.fileExists(atPath: unlistedClaim.path), "unlisted-run input starts outside the sealed run set without files")
        try check(rejectsInvalidEnvelope { _ = try AdoptionAdmission.open(path: unlistedOperation.path,
            actualHash: codeHash, now: now, scope: scope) }, "sealed scope rejects an unlisted run before descriptor admission")
        try check(!FileManager.default.fileExists(atPath: unlistedOperation.path) &&
            !FileManager.default.fileExists(atPath: unlistedClaim.path) &&
            (try FileManager.default.contentsOfDirectory(atPath: admissionRoot.path)).isEmpty,
            "unlisted-run rejection creates no descriptor, claim, or child path")

        print("Native adoption model qualification: \(cases) checks passed; synthetic file fixtures retained under \(fileRoot.path) and \(admissionRoot.path)")
    }
}
