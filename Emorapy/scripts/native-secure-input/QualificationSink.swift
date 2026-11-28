import Foundation
import Darwin

@main struct QualificationSink {
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args.count == 4 + ConsumerTarget.arguments.count, args[0] == "--slot", BridgeDigest.uuid(args[1]),
              args[2] == "--case", BridgeEnvelope.sinkCases.contains(args[3]), Array(args.dropFirst(4)) == ConsumerTarget.arguments,
              Set(ProcessInfo.processInfo.environment.keys).isSubset(of: Set(["LANG", "LC_ALL", "RAILWAY_NO_AUTO_UPDATE", "RAILWAY_NO_TELEMETRY", "DO_NOT_TRACK", "RAILWAY_CALLER", "RAILWAY_AGENT_SESSION", "__CF_USER_TEXT_ENCODING"])) else { exit(2) }
        let kind = args[3]
        if kind == "earlyExit" { exit(0) }
        if kind == "hang" { signal(SIGTERM, SIG_IGN); while true { sleep(1) } }
        // A fixed-size public-only input; no network, files or child processes.
        let expected = Data(("ACTIVE054_NON_SECRET_INPUT_" + args[1]).utf8)
        var input = FileHandle.standardInput.readData(ofLength: expected.count + 1)
        defer { input.resetBytes(in: 0..<input.count) }
        guard input == expected else { exit(3) }
        if kind == "echo" { FileHandle.standardOutput.write(input); return }
        if kind == "invalidJSON" { FileHandle.standardOutput.write(Data("{invalid".utf8)); return }
        if kind == "flood" || kind == "stderrFlood" {
            let stream = kind == "flood" ? FileHandle.standardOutput : FileHandle.standardError
            for _ in 0..<32 { stream.write(Data(repeating: 120, count: 1024)) }
            return
        }
        var result: [String: Any] = ["keys": ["OPENAI_API_KEY"], "set": true, "matched": kind != "false"]
        if kind == "extra" { result["unexpected"] = "field" }
        if let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) { FileHandle.standardOutput.write(data) }
    }
}
