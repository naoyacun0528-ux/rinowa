import XCTest
@testable import RinowaCore

final class BackupPasswordTests: XCTestCase {
    func testCreationPolicyRejectsLegacyPinsAndNonAscii() {
        for value in ["Abcd123!", "A12345678901234!", "Backup123!"] { XCTAssertTrue(BackupPassword.valid(value)) }
        for value in ["123456", "Abc123!", "A1234567890123456!", "abcd1234", "ABCDEFG!", "1234567!", "Backup123 ", "Ｂackup123!", "Backup123!\n"] { XCTAssertFalse(BackupPassword.valid(value)) }
    }
}
