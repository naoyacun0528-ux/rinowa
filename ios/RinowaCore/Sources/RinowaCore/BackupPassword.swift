import Foundation

public enum BackupPassword {
    public static let hint = "半角8〜16文字で、英字・数字・記号をそれぞれ1文字以上含めてください。"
    public static func valid(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        func letter(_ n: UInt8) -> Bool { (65...90).contains(n) || (97...122).contains(n) }
        func digit(_ n: UInt8) -> Bool { (48...57).contains(n) }
        return (8...16).contains(bytes.count) && bytes.allSatisfy { (33...126).contains($0) }
            && bytes.contains(where: letter) && bytes.contains(where: digit)
            && bytes.contains { !letter($0) && !digit($0) }
    }
}
