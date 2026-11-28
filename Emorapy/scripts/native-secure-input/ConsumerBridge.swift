import Foundation
import Security
import Darwin

enum NativeIdentity {
    static func currentHash() throws -> String {
        var code: SecCode?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
              SecCodeCheckValidity(code, [], nil) == errSecSuccess else { throw CaptureError.invalidEnvelope }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { throw CaptureError.invalidEnvelope }
        return try hash(staticCode)
    }
    static func hash(_ code: SecStaticCode) throws -> String {
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let signing = info as? [String: Any], let bytes = signing[kSecCodeInfoUnique as String] as? Data else { throw CaptureError.invalidEnvelope }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
    static func validateSink(_ url: URL, digest: String, codeHash: String) throws {
        let path = url.standardizedFileURL
        guard path.path == path.resolvingSymlinksInPath().path else { throw CaptureError.unsafeFile }
        var info = stat()
        guard lstat(path.path, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
              info.st_mode & 0o022 == 0, info.st_size > 0, info.st_size <= 20_000_000,
              BridgeDigest.hex(try Data(contentsOf: path)) == digest else { throw CaptureError.unsafeFile }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(path as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              try hash(code) == codeHash else { throw CaptureError.invalidEnvelope }
    }
}

enum ConsumerBridge {
    // Only a pinned bundled public-sentinel sink is admitted by BridgeDelegate.
    // This engine does not expose stdout/stderr or accept a shell/target override.
    static func forward(_ value: Data, envelope: BridgeEnvelope, sink: URL) -> Bool {
        guard envelope.active(at: Int64(Date().timeIntervalSince1970)),
              value == Data(("ACTIVE054_NON_SECRET_INPUT_" + envelope.slotID).utf8),
              (try? NativeIdentity.validateSink(sink, digest: envelope.sinkSHA256, codeHash: envelope.sinkCodeHash)) != nil else { return false }
        let process = Process(), input = Pipe(), output = Pipe(), errors = Pipe()
        process.executableURL = sink
        process.arguments = ["--slot", envelope.slotID, "--case", envelope.sinkCase] + ConsumerTarget.arguments
        process.environment = ["LANG": "C", "LC_ALL": "C", "RAILWAY_NO_AUTO_UPDATE": "1", "RAILWAY_NO_TELEMETRY": "1", "DO_NOT_TRACK": "1", "RAILWAY_CALLER": "emorapy-native-synthetic", "RAILWAY_AGENT_SESSION": envelope.runID]
        process.standardInput = input; process.standardOutput = output; process.standardError = errors
        // Broken-pipe behavior is process-local; never let a failed sink kill
        // the custodian before its terminal receipt can be emitted.
        signal(SIGPIPE, SIG_IGN)
        do { try process.run() } catch { return false }
        try? input.fileHandleForReading.close(); try? output.fileHandleForWriting.close(); try? errors.fileHandleForWriting.close()
        let inputFD = input.fileHandleForWriting.fileDescriptor
        let outputFD = output.fileHandleForReading.fileDescriptor, errorFD = errors.fileHandleForReading.fileDescriptor
        for fd in [inputFD, outputFD, errorFD] { _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK) }
        var inputOpen = true, outputOpen = true, errorOpen = true, offset = 0, failed = false
        var stdout = Data(), errorCount = 0
        defer {
            try? input.fileHandleForWriting.close(); try? output.fileHandleForReading.close(); try? errors.fileHandleForReading.close()
            stdout.resetBytes(in: 0..<stdout.count)
        }
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        while process.isRunning || outputOpen || errorOpen {
            if ProcessInfo.processInfo.systemUptime >= deadline || !envelope.active(at: Int64(Date().timeIntervalSince1970)) { failed = true; break }
            var descriptors = [pollfd(fd: inputOpen ? inputFD : -1, events: Int16(POLLOUT), revents: 0),
                pollfd(fd: outputOpen ? outputFD : -1, events: Int16(POLLIN | POLLHUP), revents: 0),
                pollfd(fd: errorOpen ? errorFD : -1, events: Int16(POLLIN | POLLHUP), revents: 0)]
            let polled = poll(&descriptors, nfds_t(descriptors.count), 20)
            if polled < 0 && errno != EINTR { failed = true; break }
            if inputOpen && descriptors[0].revents != 0 {
                let written = value.withUnsafeBytes { bytes in Darwin.write(inputFD, bytes.baseAddress!.advanced(by: offset), bytes.count - offset) }
                if written > 0 { offset += written }
                else if written < 0 && errno != EAGAIN && errno != EINTR { failed = true; break }
                if offset == value.count { try? input.fileHandleForWriting.close(); inputOpen = false }
            }
            for index in [1, 2] where descriptors[index].fd >= 0 && descriptors[index].revents != 0 {
                var buffer = [UInt8](repeating: 0, count: 1024)
                let count = Darwin.read(descriptors[index].fd, &buffer, buffer.count)
                if count > 0 {
                    if index == 1 { stdout.append(contentsOf: buffer.prefix(count)); if stdout.count > 4096 { failed = true } }
                    else { errorCount += count; if errorCount > 4096 { failed = true } }
                } else if count == 0 {
                    if index == 1 { outputOpen = false } else { errorOpen = false }
                } else if errno != EAGAIN && errno != EINTR { failed = true }
            }
            if failed { break }
        }
        if process.isRunning {
            process.terminate()
            let grace = ProcessInfo.processInfo.systemUptime + 0.25
            while process.isRunning && ProcessInfo.processInfo.systemUptime < grace { usleep(10_000) }
            if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
        }
        process.waitUntilExit()
        guard !failed, offset == value.count, process.terminationReason == .exit, process.terminationStatus == 0,
              errorCount == 0, let result = try? JSONSerialization.jsonObject(with: stdout) as? [String: Any],
              Set(result.keys) == Set(["keys", "set", "matched"]), result["keys"] as? [String] == ["OPENAI_API_KEY"],
              let set = result["set"] as? NSNumber, CFGetTypeID(set) == CFBooleanGetTypeID(), set.boolValue,
              let matched = result["matched"] as? NSNumber, CFGetTypeID(matched) == CFBooleanGetTypeID(), matched.boolValue else { return false }
        return true
    }
}
