import Foundation
import Supabase
import MuscheCore

/// M1：supabase-swift 的 Auth + user_data 读写（乐观锁）。
/// 登录后用 session 里的 user.id 作为 user_id，PostgREST 查询自动带 JWT（RLS 生效）。
@Observable
final class SupabaseService {
    private let client: SupabaseClient
    private(set) var userId: String?
    private(set) var email: String?

    init(url: String, key: String) {
        self.client = SupabaseClient(supabaseURL: URL(string: url)!, supabaseKey: key)
    }

    static func fromBundle() -> SupabaseService? {
        let bundle = Bundle.main
        guard let url = bundle.object(forInfoDictionaryKey: "SupabaseURL") as? String, !url.isEmpty,
              let key = bundle.object(forInfoDictionaryKey: "SupabaseKey") as? String, !key.isEmpty else {
            return nil
        }
        return SupabaseService(url: url, key: key)
    }

    var isSignedIn: Bool { userId != nil }

    // MARK: - Auth

    @discardableResult
    func restoreSession() async -> Bool {
        do {
            let session = try await client.auth.session
            userId = session.user.id.uuidString
            email = session.user.email
            return true
        } catch {
            return false
        }
    }

    func signIn(email: String, password: String) async throws {
        let session = try await client.auth.signIn(email: email, password: password)
        userId = session.user.id.uuidString
        self.email = session.user.email
    }

    func signUp(email: String, password: String) async throws -> Bool {
        let response = try await client.auth.signUp(email: email, password: password)
        guard let session = response.session else { return false }
        userId = session.user.id.uuidString
        self.email = session.user.email
        return true
    }

    func signOut() async throws {
        try await client.auth.signOut()
        userId = nil
        email = nil
    }

    // MARK: - user_data（用 session 的 user_id）

    private struct VersionRow: Decodable {
        var version: Int
    }

    private struct SavePayload: Encodable {
        var userId: String
        var content: CloudContent
        var version: Int

        enum CodingKeys: String, CodingKey {
            case userId = "user_id"
            case content
            case version
        }
    }

    func loadUserData() async throws -> UserData? {
        guard let userId else { return nil }
        let response = try await client.from("user_data")
            .select("content, version")
            .eq("user_id", value: userId)
            .execute()
        return try Sync.decodeLegacyWorkspaceRows(response.data)
    }

    func saveUserData(_ data: UserData) async throws -> Sync.SaveResult {
        guard let userId else {
            throw NSError(domain: "Musche", code: 1, userInfo: [NSLocalizedDescriptionKey: "未登录"])
        }
        let serverVersion = try await loadUserData()?.version ?? 0
        let result = Sync.attemptSave(localVersion: data.version, cloudVersion: serverVersion)
        guard case .saved(let newVersion) = result else { return result }
        let payload = SavePayload(userId: userId, content: data.cloudContent, version: newVersion)
        do {
            if serverVersion == 0 {
                try await client.from("user_data").insert(payload).execute()
                return result
            }
            let rows: [VersionRow] = try await client.from("user_data").update(payload)
                .eq("user_id", value: userId)
                .eq("version", value: serverVersion)
                .select("version")
                .execute()
                .value
            if rows.first?.version == newVersion { return result }
        } catch let error as PostgrestError where ["23505", "23514", "PT409"].contains(error.code ?? "") {
            // Another client may have created, upgraded or reset the row.
        }
        return .conflict(cloudVersion: try await loadUserData()?.version ?? 0)
    }
}
