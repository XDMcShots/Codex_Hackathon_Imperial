import Foundation
import Security
import Darwin

enum AdoptionCurl {
    static let path = "/usr/bin/curl"
    static func identity() throws -> [String: String] {
        var s = stat(), code: SecStaticCode?, requirement: SecRequirement?
        guard lstat(path, &s) == 0, s.st_uid == 0, s.st_mode & S_IFMT == S_IFREG, s.st_mode & 0o022 == 0,
              SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString("anchor apple and identifier \"com.apple.curl\"" as CFString, [], &requirement) == errSecSuccess,
              let requirement,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess else {
            throw CaptureError.invalidEnvelope
        }
        return ["curlSHA256": BridgeDigest.hex(try Data(contentsOf: URL(fileURLWithPath: path))),
                "curlCodeHash": try NativeIdentity.hash(code)]
    }
}

enum AdoptionTransport {
    static func send(stage: AdoptionStage, value: Data?, auth: SyntheticAuth, admission: AdoptionAdmission) -> AdoptionReply {
        let refused = AdoptionReply(clean: false, status: 0, body: Data(), childLaunched: false)
        let envelope = admission.envelope
        let now = { Int64(Date().timeIntervalSince1970) }
        guard auth.token == SyntheticAuth.publicToken, HttpEnvelope.validEndpoint(envelope.endpoint),
              auth.active(at: now(), operationExpiry: envelope.expiresAt), admission.revalidate(now: now()),
              let identity = try? AdoptionCurl.identity(),
              identity == ["curlSHA256": envelope.curlSHA256, "curlCodeHash": envelope.curlCodeHash],
              let body = try? AdoptionPolicy.body(stage: stage, value: value, slotID: envelope.slotID) else { return refused }
        var config = Data(("request = \"POST\"\nurl = " + HttpPolicy.quoted(envelope.endpoint)
            + "\nheader = " + HttpPolicy.quoted("Authorization: Bearer " + auth.token)
            + "\nheader = \"Content-Type: application/json\"\nheader = \"Expect:\"\ndata-binary = "
            + HttpPolicy.quoted(String(decoding: body, as: UTF8.self)) + "\n").utf8)
        defer { config.resetBytes(in: 0..<config.count) }
        guard config.count <= 16384, admission.revalidate(now: now()),
              auth.active(at: now(), operationExpiry: envelope.expiresAt) else { return refused }
        // Stable phase claims make an unknown/refused launch terminal across
        // processes; JSON or a replay cannot admit a fourth child.
        do {
            try SafeMetadata.write(Data("Public-only child attempt; no credential material.\n".utf8),
                to: admission.directory.appendingPathComponent("child-" + stage.rawValue + ".attempt").path)
        } catch { return refused }
        let process = Process(), input = Pipe(), output = Pipe(), errors = Pipe()
        process.executableURL = URL(fileURLWithPath: AdoptionCurl.path)
        process.arguments = HttpPolicy.arguments(caPath: admission.directory.appendingPathComponent("fixture-ca.pem").path)
        process.environment = ["LANG": "C", "LC_ALL": "C"]
        process.standardInput = input; process.standardOutput = output; process.standardError = errors
        signal(SIGPIPE, SIG_IGN)
        var stdout = Data(), errorCount = 0
        defer {
            for handle in [input.fileHandleForReading, input.fileHandleForWriting, output.fileHandleForReading,
                           output.fileHandleForWriting, errors.fileHandleForReading, errors.fileHandleForWriting] { try? handle.close() }
            stdout.resetBytes(in: 0..<stdout.count)
        }
        do { try process.run() } catch { return refused }
        let unknown = AdoptionReply(clean: false, status: 0, body: Data(), childLaunched: true)
        try? input.fileHandleForReading.close(); try? output.fileHandleForWriting.close(); try? errors.fileHandleForWriting.close()
        let inputFD = input.fileHandleForWriting.fileDescriptor
        let outputFD = output.fileHandleForReading.fileDescriptor, errorFD = errors.fileHandleForReading.fileDescriptor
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
                let count = config.withUnsafeBytes { Darwin.write(inputFD, $0.baseAddress!.advanced(by: offset), $0.count - offset) }
                if count > 0 { offset += count }
                else if count < 0 && errno != EAGAIN && errno != EINTR { failed = true; break }
                if offset == config.count { try? input.fileHandleForWriting.close(); inputOpen = false }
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
        guard !failed, offset == config.count, errorCount == 0, process.terminationReason == .exit,
              process.terminationStatus == 0,
              let range = stdout.range(of: Data(HttpPolicy.marker.utf8), options: .backwards) else { return unknown }
        let trailer = Array(stdout[range.upperBound...])
        guard trailer.count == 4, trailer[3] == 10, trailer.prefix(3).allSatisfy({ (48...57).contains($0) }),
              let status = Int(String(decoding: trailer.prefix(3), as: UTF8.self)) else { return unknown }
        return AdoptionReply(clean: true, status: status, body: Data(stdout[..<range.lowerBound]), childLaunched: true)
    }
}
