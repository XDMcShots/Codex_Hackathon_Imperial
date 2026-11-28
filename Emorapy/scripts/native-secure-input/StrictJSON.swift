import Foundation
import CoreFoundation

// JSONSerialization alone accepts duplicate object members. Scan structure and
// decoded keys first; Foundation still owns final UTF-8/number/value validation.
enum StrictJSON {
    static func object(_ data: Data, maximum: Int = 16384) throws -> [String: Any] {
        guard !data.isEmpty, data.count <= maximum else { throw CaptureError.invalidEnvelope }
        var parser = Structure(bytes: Array(data))
        try parser.value(depth: 0); parser.space()
        guard parser.index == parser.bytes.count,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw CaptureError.invalidEnvelope }
        return object
    }

    static func integer(_ value: Any?) -> Int64? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              !["d", "f"].contains(String(cString: number.objCType)) else { return nil }
        return Int64(number.stringValue)
    }

    private struct Structure {
        let bytes: [UInt8]
        var index = 0
        mutating func space() { while index < bytes.count && [9, 10, 13, 32].contains(bytes[index]) { index += 1 } }
        mutating func take(_ byte: UInt8) throws {
            space(); guard index < bytes.count, bytes[index] == byte else { throw CaptureError.invalidEnvelope }; index += 1
        }
        mutating func string() throws -> String {
            space(); let start = index; try take(34)
            while index < bytes.count {
                let byte = bytes[index]; index += 1
                if byte == 34 {
                    guard let result = try JSONSerialization.jsonObject(with: Data(bytes[start..<index]), options: .fragmentsAllowed) as? String else { throw CaptureError.invalidEnvelope }
                    return result
                }
                guard byte >= 32 else { throw CaptureError.invalidEnvelope }
                if byte == 92 { guard index < bytes.count else { throw CaptureError.invalidEnvelope }; index += 1 }
            }
            throw CaptureError.invalidEnvelope
        }
        mutating func value(depth: Int) throws {
            guard depth <= 16 else { throw CaptureError.invalidEnvelope }; space()
            guard index < bytes.count else { throw CaptureError.invalidEnvelope }
            if bytes[index] == 123 {
                index += 1; space(); var keys = Set<String>()
                if index < bytes.count && bytes[index] == 125 { index += 1; return }
                while true {
                    let key = try string(); guard keys.insert(key).inserted else { throw CaptureError.invalidEnvelope }
                    try take(58); try value(depth: depth + 1); space()
                    guard index < bytes.count else { throw CaptureError.invalidEnvelope }
                    if bytes[index] == 125 { index += 1; return }
                    try take(44)
                }
            } else if bytes[index] == 91 {
                index += 1; space()
                if index < bytes.count && bytes[index] == 93 { index += 1; return }
                while true {
                    try value(depth: depth + 1); space()
                    guard index < bytes.count else { throw CaptureError.invalidEnvelope }
                    if bytes[index] == 93 { index += 1; return }
                    try take(44)
                }
            } else if bytes[index] == 34 { _ = try string() }
            else {
                let start = index
                while index < bytes.count && ![9, 10, 13, 32, 44, 93, 125].contains(bytes[index]) { index += 1 }
                guard index > start else { throw CaptureError.invalidEnvelope }
            }
        }
    }
}
