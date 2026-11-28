import Foundation
import Security
import Darwin

enum CurlIdentity {
    static let path = "/usr/bin/curl"
    static func validate(digest: String, codeHash: String) throws {
        var metadata = stat()
        guard lstat(path, &metadata) == 0, metadata.st_uid == 0, metadata.st_mode & S_IFMT == S_IFREG,
              metadata.st_mode & 0o022 == 0, metadata.st_size > 0, metadata.st_size <= 20_000_000,
              BridgeDigest.hex(try Data(contentsOf: URL(fileURLWithPath: path))) == digest else { throw CaptureError.unsafeFile }
        var code: SecStaticCode?, requirement: SecRequirement?
        guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString("anchor apple and identifier \"com.apple.curl\"" as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess,
              try NativeIdentity.hash(code) == codeHash else { throw CaptureError.invalidEnvelope }
    }
}

enum HttpOnceClaim {
    static func create(directory: URL, runID: String) throws {
        guard BridgeDigest.uuid(runID) else { throw CaptureError.invalidEnvelope }
        try SafeMetadata.write(Data("Synthetic HTTP operation opened; no credential data.\n".utf8),
            to: directory.appendingPathComponent("http-" + runID + ".attempt").path)
    }
}

struct HttpAdmission {
    let envelope: HttpEnvelope
    let scope: HttpRunScope
    let directory: URL
    let path: String
    let authorityData: Data, receiptData: Data, captureData: Data, captureProofData: Data, authData: Data, caData: Data
    let creationWindow: ClosedRange<TimeInterval>
    static func operationDirectory(path: String) throws -> URL {
        let url = URL(fileURLWithPath: path).standardizedFileURL
        let parentName = url.deletingLastPathComponent().lastPathComponent
        guard path == url.path, url.lastPathComponent == "operation.json", parentName.hasPrefix("http-op-"),
              BridgeDigest.uuid(String(parentName.dropFirst("http-op-".count))) else { throw CaptureError.unsafeFile }
        return url.deletingLastPathComponent()
    }
    private static func authority(path: String, actualHash: String, now: Int64, scope: HttpRunScope) throws -> (Data, HttpEnvelope) {
        let directory = try operationDirectory(path: path)
        let authority = try EnvelopeFile.load(path), envelope = try HttpEnvelope.decode(authority, now: now, actualHash: actualHash)
        guard directory.lastPathComponent == "http-op-" + envelope.runID, scope.admits(envelope, directory: directory) else { throw CaptureError.invalidEnvelope }
        return (authority, envelope)
    }
    static func open(path: String, actualHash: String, now: Int64, scope: HttpRunScope) throws -> HttpAdmission {
        let (bytes, envelope) = try Self.authority(path: path, actualHash: actualHash, now: now, scope: scope)
        try HttpOnceClaim.create(directory: URL(fileURLWithPath: path).deletingLastPathComponent(), runID: envelope.runID)
        let result = try load(path: path, actualHash: actualHash, now: now, scope: scope)
        guard result.authorityData == bytes else { throw CaptureError.invalidEnvelope }
        return result
    }
    static func load(path: String, actualHash: String, now: Int64, scope: HttpRunScope) throws -> HttpAdmission {
        let (authority, envelope) = try Self.authority(path: path, actualHash: actualHash, now: now, scope: scope)
        let directory = URL(fileURLWithPath: path).deletingLastPathComponent()
        let receipt = try EnvelopeFile.load(directory.appendingPathComponent("custody-" + envelope.captureRunID + ".json").path)
        let selectedReceipt = try envelope.receipt(receipt)
        let capture = try EnvelopeFile.load(directory.appendingPathComponent("capture-" + envelope.captureRunID + ".result.json").path)
        _ = try StrictJSON.object(capture)
        guard CaptureEvidence.accepts(capture) else { throw CaptureError.invalidEnvelope }
        let proof = try EnvelopeFile.load(directory.appendingPathComponent("capture-" + envelope.captureRunID + ".http-proof.json").path)
        let window = try CaptureProof.validate(proof, receiptData: receipt, resultData: capture, envelope: envelope)
        guard scope.admitsCapture(selectedReceipt, window: window) else { throw CaptureError.invalidEnvelope }
        let auth = try HttpFixtureFiles.load("synthetic-auth.json", directory: directory)
        guard BridgeDigest.hex(auth) == envelope.authSHA256 else { throw CaptureError.invalidEnvelope }
        _ = try SyntheticAuth.decode(auth, now: now, operationExpiry: envelope.expiresAt)
        let ca = try HttpFixtureFiles.load("fixture-ca.pem", directory: directory)
        guard BridgeDigest.hex(ca) == envelope.caSHA256, let text = String(data: ca, encoding: .utf8) else { throw CaptureError.invalidEnvelope }
        let lines = text.split(whereSeparator: { $0.isNewline })
        guard lines.count >= 3, lines.first == "-----BEGIN CERTIFICATE-----", lines.last == "-----END CERTIFICATE-----",
              let der = Data(base64Encoded: lines.dropFirst().dropLast().joined()), !der.isEmpty,
              SecCertificateCreateWithData(nil, der as CFData) != nil else { throw CaptureError.invalidEnvelope }
        try CurlIdentity.validate(digest: envelope.curlSHA256, codeHash: envelope.curlCodeHash)
        return HttpAdmission(envelope: envelope, scope: scope, directory: directory, path: path, authorityData: authority,
            receiptData: receipt, captureData: capture, captureProofData: proof, authData: auth, caData: ca, creationWindow: window)
    }
    func revalidate(now: Int64) -> Bool {
        guard let current = try? Self.load(path: path, actualHash: envelope.codeHash, now: now, scope: scope),
              current.authorityData == authorityData, current.receiptData == receiptData, current.captureData == captureData,
              current.captureProofData == captureProofData, current.authData == authData, current.caData == caData else { return false }
        return true
    }
}

enum HttpTransport {
    static let environment = ["LANG": "C", "LC_ALL": "C"]
    static func forward(_ value: Data, auth: SyntheticAuth, admission: HttpAdmission) -> HttpTransportResult {
        let refused = HttpTransportResult(accepted: false, childLaunched: false)
        let envelope = admission.envelope
        let now = { Int64(Date().timeIntervalSince1970) }
        guard envelope.active(at: now()), auth.active(at: now(), operationExpiry: envelope.expiresAt),
              admission.revalidate(now: now()),
              var configuration = try? HttpPolicy.configuration(value: value, auth: auth, envelope: envelope) else { return refused }
        defer { configuration.resetBytes(in: 0..<configuration.count) }
        let process = Process(), input = Pipe(), output = Pipe(), errors = Pipe()
        process.executableURL = URL(fileURLWithPath: CurlIdentity.path)
        process.arguments = HttpPolicy.arguments(caPath: admission.directory.appendingPathComponent("fixture-ca.pem").path)
        process.environment = environment
        process.standardInput = input; process.standardOutput = output; process.standardError = errors
        var stdout = Data(), errorCount = 0
        defer {
            for handle in [input.fileHandleForReading, input.fileHandleForWriting, output.fileHandleForReading,
                           output.fileHandleForWriting, errors.fileHandleForReading, errors.fileHandleForWriting] { try? handle.close() }
            stdout.resetBytes(in: 0..<stdout.count)
        }
        guard admission.revalidate(now: now()), auth.active(at: now(), operationExpiry: envelope.expiresAt) else { return refused }
        signal(SIGPIPE, SIG_IGN)
        do { try process.run() } catch { return refused }
        try? input.fileHandleForReading.close(); try? output.fileHandleForWriting.close(); try? errors.fileHandleForWriting.close()
        let inputFD = input.fileHandleForWriting.fileDescriptor, outputFD = output.fileHandleForReading.fileDescriptor, errorFD = errors.fileHandleForReading.fileDescriptor
        var failed = false
        for fd in [inputFD, outputFD, errorFD] {
            let flags = fcntl(fd, F_GETFL)
            if flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 { failed = true }
        }
        var inputOpen = true, outputOpen = true, errorOpen = true, offset = 0
        var buffer = [UInt8](repeating: 0, count: 1024)
        defer { _ = buffer.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        let deadline = ProcessInfo.processInfo.systemUptime + 4
        while !failed && (process.isRunning || outputOpen || errorOpen) {
            guard ProcessInfo.processInfo.systemUptime < deadline, envelope.active(at: now()),
                  auth.active(at: now(), operationExpiry: envelope.expiresAt) else { failed = true; break }
            var descriptors = [pollfd(fd: inputOpen ? inputFD : -1, events: Int16(POLLOUT), revents: 0),
                pollfd(fd: outputOpen ? outputFD : -1, events: Int16(POLLIN | POLLHUP), revents: 0),
                pollfd(fd: errorOpen ? errorFD : -1, events: Int16(POLLIN | POLLHUP), revents: 0)]
            let ready = poll(&descriptors, nfds_t(descriptors.count), 20)
            if ready < 0 && errno != EINTR { failed = true; break }
            if inputOpen && descriptors[0].revents != 0 {
                let count = configuration.withUnsafeBytes { Darwin.write(inputFD, $0.baseAddress!.advanced(by: offset), $0.count - offset) }
                if count > 0 { offset += count }
                else if count < 0 && errno != EAGAIN && errno != EINTR { failed = true; break }
                if offset == configuration.count { try? input.fileHandleForWriting.close(); inputOpen = false }
            }
            for index in [1, 2] where descriptors[index].fd >= 0 && descriptors[index].revents != 0 {
                let count = Darwin.read(descriptors[index].fd, &buffer, buffer.count)
                if count > 0 {
                    if index == 1 {
                        if stdout.count + count > 8192 { failed = true } else { stdout.append(contentsOf: buffer.prefix(count)) }
                    } else { errorCount += count; if errorCount > 4096 { failed = true } }
                    _ = buffer.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) }
                } else if count == 0 {
                    if index == 1 { outputOpen = false } else { errorOpen = false }
                } else if errno != EAGAIN && errno != EINTR { failed = true }
            }
        }
        if process.isRunning {
            process.terminate()
            let grace = ProcessInfo.processInfo.systemUptime + 0.25
            while process.isRunning && ProcessInfo.processInfo.systemUptime < grace { usleep(10_000) }
            if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
        }
        process.waitUntilExit()
        guard !failed, offset == configuration.count, errorCount == 0, process.terminationReason == .exit,
              let range = stdout.range(of: Data(HttpPolicy.marker.utf8), options: .backwards) else { return HttpTransportResult(accepted: false, childLaunched: true) }
        let trailer = Array(stdout[range.upperBound...])
        guard trailer.count == 4, trailer[3] == 10, trailer.prefix(3).allSatisfy({ (48...57).contains($0) }),
              let status = Int(String(decoding: trailer.prefix(3), as: UTF8.self)) else { return HttpTransportResult(accepted: false, childLaunched: true) }
        return HttpTransportResult(accepted: HttpPolicy.accepted(exit: process.terminationStatus, status: status, body: Data(stdout[..<range.lowerBound])), childLaunched: true)
    }
}
