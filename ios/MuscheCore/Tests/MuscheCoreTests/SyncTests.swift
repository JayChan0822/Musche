import XCTest
@testable import MuscheCore

final class SyncTests: XCTestCase {

    func testShouldConflict() {
        XCTAssertFalse(Sync.shouldConflict(localVersion: 5, cloudVersion: 5))
        XCTAssertTrue(Sync.shouldConflict(localVersion: 5, cloudVersion: 3))
        XCTAssertTrue(Sync.shouldConflict(localVersion: 5, cloudVersion: 6), "云端版本更新时冲突")
    }

    func testNextVersion() {
        XCTAssertEqual(Sync.nextVersion(5), 6)
        XCTAssertEqual(Sync.nextVersion(0), 1)
    }

    func testAttemptSave() {
        XCTAssertEqual(Sync.attemptSave(localVersion: 5, cloudVersion: 5), .saved(newVersion: 6))
        XCTAssertEqual(Sync.attemptSave(localVersion: 5, cloudVersion: 6), .conflict(cloudVersion: 6))
    }

    func testLegacyClientRejectsNewerSchemaBeforeDecodingItsContents() throws {
        for version in [10, 11, 12] {
            let data = Data("""
                [{"version": 7, "content": {"schemaVersion": \(version), "pool": "requires new decoder"}}]
                """.utf8)
            XCTAssertThrowsError(try Sync.decodeLegacyWorkspaceRows(data)) { error in
                XCTAssertEqual(error as? Sync.LegacyWorkspaceError, .unsupportedSchema(version))
            }
        }
    }

    func testLegacyClientDistinguishesAnEmptyAccountFromInvalidData() throws {
        XCTAssertNil(try Sync.decodeLegacyWorkspaceRows(Data("[]".utf8)))
        let row = """
            {
              "version": 7,
              "content": {
                "schemaVersion": 9, "pool": [], "tasks": [],
                "settings": {
                  "startHour": 10, "endHour": 22, "sessions": [], "instruments": [],
                  "musicians": [], "projects": [], "studios": [],
                  "engineers": [], "operators": [], "assistants": []
                }
              }
            }
            """
        XCTAssertEqual(try Sync.decodeLegacyWorkspaceRows(Data("[\(row)]".utf8))?.version, 7)
        XCTAssertThrowsError(try Sync.decodeLegacyWorkspaceRows(Data("[\(row),\(row)]".utf8))) { error in
            XCTAssertEqual(error as? Sync.LegacyWorkspaceError, .duplicateRows)
        }
        XCTAssertThrowsError(try Sync.decodeLegacyWorkspaceRows(Data("[{\"version\":7}]".utf8)))
    }
}
