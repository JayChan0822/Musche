import Foundation

public enum Sync {

    /// 只有与本机基线一致的云端版本才能接收写入。
    public static func shouldConflict(localVersion: Int, cloudVersion: Int) -> Bool {
        cloudVersion != localVersion
    }

    /// 保存成功后的版本号：+1。
    public static func nextVersion(_ version: Int) -> Int {
        version + 1
    }

    /// 一次保存尝试的结果。
    public enum SaveResult: Equatable {
        case saved(newVersion: Int)
        case conflict(cloudVersion: Int)
    }

    /// 计算下一版本。调用方写入时还要比较服务端的基线。
    public static func attemptSave(localVersion: Int, cloudVersion: Int) -> SaveResult {
        if shouldConflict(localVersion: localVersion, cloudVersion: cloudVersion) {
            return .conflict(cloudVersion: cloudVersion)
        }
        return .saved(newVersion: nextVersion(localVersion))
    }

    public enum LegacyWorkspaceError: LocalizedError, Equatable {
        case unsupportedSchema(Int)
        case duplicateRows

        public var errorDescription: String? {
            switch self {
            case .unsupportedSchema:
                return "此数据已升级到新版工作流，请使用新版网页端。当前 iOS 版本不会保存或覆盖此数据。"
            case .duplicateRows:
                return "云端工作区返回了多条记录，已暂停读写。"
            }
        }
    }

    public static func decodeLegacyWorkspaceRows(_ data: Data) throws -> UserData? {
        let rows = try JSONDecoder().decode([LegacyWorkspaceRow].self, from: data)
        guard rows.count <= 1 else { throw LegacyWorkspaceError.duplicateRows }
        return rows.first?.workspace
    }

    private struct LegacyWorkspaceRow: Decodable {
        private enum CodingKeys: String, CodingKey { case content, version }
        private struct Schema: Decodable { let schemaVersion: Int? }
        let workspace: UserData

        init(from decoder: Decoder) throws {
            let row = try decoder.container(keyedBy: CodingKeys.self)
            // Check the original envelope before the legacy model can discard newer fields.
            let schema = try row.decode(Schema.self, forKey: .content).schemaVersion ?? 0
            guard schema <= 9 else { throw LegacyWorkspaceError.unsupportedSchema(schema) }
            let content = try row.decode(CloudContent.self, forKey: .content)
            workspace = try UserData(cloudContent: content, version: row.decode(Int.self, forKey: .version))
        }
    }
}
