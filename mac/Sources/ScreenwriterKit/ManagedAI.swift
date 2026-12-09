import Foundation

/// Public service configuration is bundled at release time. Credentials never enter the web editor.
public enum ManagedAIConfiguration {
    public static var serviceURL: URL? {
        #if DEBUG
        if let override = ProcessInfo.processInfo.environment["PICA_AI_SERVICE_URL"] {
            return validatedURL(override, allowLoopback: true)
        }
        #endif
        return validatedURL(Bundle.main.object(forInfoDictionaryKey: "PicaServiceURL") as? String ?? "")
    }

    public static func validatedURL(_ value: String, allowLoopback: Bool = false) -> URL? {
        guard let parts = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, parts.path.isEmpty || parts.path == "/",
              parts.scheme == "https" || (allowLoopback && parts.scheme == "http" && ["localhost", "127.0.0.1", "[::1]"].contains(host)) else { return nil }
        return parts.url
    }
}

public struct ManagedAIOffers: Codable, Sendable {
    public struct TrialOffer: Codable, Sendable {
        public let days: Int
        public let credits: Int
    }

    public struct Plan: Codable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let priceUSD: Int
        public let credits: Int
        public let periodDays: Int
    }

    public struct CreditPack: Codable, Identifiable, Sendable {
        public let id: String
        public let priceUSD: Int
        public let credits: Int
    }

    public let plans: [Plan]
    public let creditPacks: [CreditPack]
    public let trial: TrialOffer?

    public static let empty = ManagedAIOffers(plans: [], creditPacks: [], trial: nil)
}

public struct ManagedAIAccount: Codable, Sendable {
    public struct Trial: Codable, Sendable {
        public let startedAt: String?
        public let endsAt: String?
        public let active: Bool

        static let inactive = Trial(startedAt: nil, endsAt: nil, active: false)
    }

    public struct Subscription: Codable, Sendable {
        public let status: String
        public let canUseAI: Bool
        public let periodEnd: String?
        public let plan: String
        public let isPaid: Bool

        private enum CodingKeys: String, CodingKey { case status, canUseAI, periodEnd, plan, isPaid }

        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            status = try values.decode(String.self, forKey: .status)
            canUseAI = try values.decode(Bool.self, forKey: .canUseAI)
            periodEnd = try values.decodeIfPresent(String.self, forKey: .periodEnd)
            plan = try values.decodeIfPresent(String.self, forKey: .plan) ?? "none"
            // The deployed service predates `isPaid`; its active-like states came only from Stripe.
            isPaid = try values.decodeIfPresent(Bool.self, forKey: .isPaid)
                ?? ["active", "trialing", "past_due", "incomplete", "unpaid", "paused"].contains(status)
        }
    }
    public struct Usage: Codable, Sendable {
        public let used: Int
        public let limit: Int
        public let remaining: Int
        public let unit: String
        public let resetsAt: String?
        public let purchasedRemaining: Int
        public let totalRemaining: Int
        public let periodStart: String?

        private enum CodingKeys: String, CodingKey {
            case used, limit, remaining, unit, resetsAt, purchasedRemaining, totalRemaining, periodStart
        }

        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            used = try values.decode(Int.self, forKey: .used)
            limit = try values.decode(Int.self, forKey: .limit)
            remaining = try values.decode(Int.self, forKey: .remaining)
            unit = try values.decode(String.self, forKey: .unit)
            resetsAt = try values.decodeIfPresent(String.self, forKey: .resetsAt)
            purchasedRemaining = try values.decodeIfPresent(Int.self, forKey: .purchasedRemaining) ?? 0
            totalRemaining = try values.decodeIfPresent(Int.self, forKey: .totalRemaining) ?? remaining
            periodStart = try values.decodeIfPresent(String.self, forKey: .periodStart)
        }
    }
    public let email: String
    public let subscription: Subscription
    public let usage: Usage
    public let model: String
    public let trial: Trial
    public let offers: ManagedAIOffers?

    private enum CodingKeys: String, CodingKey { case email, subscription, usage, model, trial, offers }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        email = try values.decode(String.self, forKey: .email)
        subscription = try values.decode(Subscription.self, forKey: .subscription)
        usage = try values.decode(Usage.self, forKey: .usage)
        model = try values.decode(String.self, forKey: .model)
        trial = try values.decodeIfPresent(Trial.self, forKey: .trial) ?? .inactive
        offers = try values.decodeIfPresent(ManagedAIOffers.self, forKey: .offers)
    }
}

struct ManagedAISession: Codable, Sendable {
    let accessToken: String
    let refreshToken: String
    let expiresAt: Double
    let email: String
}

/// The cache is UI information only. Every AI request is authorized and metered by the service.
public enum ManagedAIState {
    private static var suffix: String { ManagedAIConfiguration.serviceURL?.absoluteString ?? "unconfigured" }
    static var sessionKey: String { "pica-ai-session." + suffix }
    static var accountKey: String { "pica-ai-account." + suffix }
    static var signedInKey: String { "pica-ai-signed-in." + suffix }
    public static var signedIn: Bool { UserDefaults.standard.bool(forKey: signedInKey) }
    public static var account: ManagedAIAccount? {
        guard let data = UserDefaults.standard.data(forKey: accountKey) else { return nil }
        return try? JSONDecoder().decode(ManagedAIAccount.self, from: data)
    }
    static func changed() {
        DispatchQueue.main.async { NotificationCenter.default.post(name: CloudModel.settingsChanged, object: nil) }
    }
    static func save(_ account: ManagedAIAccount) {
        UserDefaults.standard.set(try? JSONEncoder().encode(account), forKey: accountKey)
        changed()
    }
    static func clear() {
        UserDefaults.standard.removeObject(forKey: accountKey)
        UserDefaults.standard.removeObject(forKey: signedInKey)
        changed()
    }
}

/// Synchronous persistence is confined to the client actor; tests supply an isolated memory store.
protocol ManagedAIStorage: Sendable {
    func loadSession() -> String?
    func saveSession(_ value: String) -> Bool
    func deleteSession()
    var signedIn: Bool { get }
    func setSignedIn()
    func saveAccount(_ account: ManagedAIAccount)
    func clearAccount()
    func clearState()
}

private struct ManagedAILiveStorage: ManagedAIStorage {
    func loadSession() -> String? { Keychain.load(ManagedAIState.sessionKey) }
    func saveSession(_ value: String) -> Bool { Keychain.save(value, account: ManagedAIState.sessionKey) }
    func deleteSession() { Keychain.delete(ManagedAIState.sessionKey) }
    var signedIn: Bool { ManagedAIState.signedIn }
    func setSignedIn() {
        UserDefaults.standard.set(true, forKey: ManagedAIState.signedInKey)
        ManagedAIState.changed()
    }
    func saveAccount(_ account: ManagedAIAccount) { ManagedAIState.save(account) }
    func clearAccount() { UserDefaults.standard.removeObject(forKey: ManagedAIState.accountKey) }
    func clearState() { ManagedAIState.clear() }
}

/// No HTTP redirects: a misconfigured service must not forward credentials or screenplay text elsewhere.
private final class ManagedAINetworkDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// A terminal `done` is required before streamed content may become an accepted result.
struct ManagedAIStream {
    private(set) var text = ""
    private(set) var completed = false

    mutating func consume(_ payload: String) throws -> String? {
        guard !completed else { throw CloudModel.CloudError(message: "Pica smart features returned data after completion.") }
        guard let data = payload.data(using: .utf8),
              let event = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = event["type"] as? String else {
            throw CloudModel.CloudError(message: "Pica smart features returned an unreadable response.")
        }
        switch type {
        case "delta":
            guard let delta = event["text"] as? String else { throw CloudModel.CloudError(message: "Pica smart features returned an unreadable response.") }
            text += delta
            guard text.utf8.count <= 2_000_000 else { throw CloudModel.CloudError(message: "Pica smart features returned too much text.") }
            return delta
        case "done": completed = true; return nil
        case "error": throw CloudModel.CloudError(message: event["message"] as? String ?? "Pica smart features could not finish. Please try again later.")
        default: throw CloudModel.CloudError(message: "Pica smart features returned an unsupported response.")
        }
    }

    func finish() throws -> String {
        guard completed else { throw CloudModel.CloudError(message: "The connection ended before Pica smart features finished. No complete answer was received.") }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw CloudModel.CloudError(message: "Pica smart features returned no text.") }
        return text
    }
}

/// Serializes credential renewal and binds saved credentials to the configured service origin.
public actor ManagedAIClient {
    public static let shared = ManagedAIClient()
    private let network: URLSession
    private let storage: any ManagedAIStorage
    private let serviceURL: @Sendable () -> URL?

    init(network: URLSession = URLSession(configuration: .ephemeral, delegate: ManagedAINetworkDelegate(), delegateQueue: nil),
         storage: any ManagedAIStorage = ManagedAILiveStorage(),
         serviceURL: @escaping @Sendable () -> URL? = { ManagedAIConfiguration.serviceURL }) {
        self.network = network
        self.storage = storage
        self.serviceURL = serviceURL
    }
    private var session: ManagedAISession?
    private var loaded = false
    private var renewal: Task<ManagedAISession, Error>?
    private var generation = 0
    private var sessionRevision = UUID()

    private func loadSession() {
        guard !loaded else { return }
        loaded = true
        if storage.signedIn, let saved = storage.loadSession(), let data = saved.data(using: .utf8) {
            session = try? JSONDecoder().decode(ManagedAISession.self, from: data)
        }
        if session == nil { storage.clearState() }
    }

    private func saveSession(_ value: ManagedAISession) throws {
        guard !value.accessToken.isEmpty, !value.refreshToken.isEmpty,
              value.expiresAt > Date().timeIntervalSince1970,
              let encoded = String(data: try JSONEncoder().encode(value), encoding: .utf8),
              storage.saveSession(encoded) else {
            // A failed Keychain replacement must not leave a usable in-memory session or stale
            // account cache. The signed-in flag also blocks old keychain data if deletion fails.
            session = nil
            loaded = true
            storage.deleteSession()
            storage.clearState()
            throw CloudModel.CloudError(message: "Your Pica session could not be saved securely. Please sign in again.")
        }
        session = value
        sessionRevision = UUID()
        loaded = true
        storage.setSignedIn()
    }

    public func sendCode(email: String) async throws {
        _ = try await send(path: "v1/auth/code", body: ["email": email.trimmingCharacters(in: .whitespacesAndNewlines)])
    }

    public func verifyCode(email: String, code: String) async throws {
        generation += 1
        let attempt = generation
        renewal?.cancel(); renewal = nil
        // A pending account replacement must not let newly arriving requests use the old account.
        session = nil
        loaded = true
        storage.deleteSession()
        storage.clearState()
        let data = try await send(path: "v1/auth/verify", body: ["email": email.trimmingCharacters(in: .whitespacesAndNewlines), "code": code.trimmingCharacters(in: .whitespacesAndNewlines)])
        guard attempt == generation else { throw CancellationError() }
        try saveSession(JSONDecoder().decode(ManagedAISession.self, from: data))
        storage.clearAccount()
    }

    private func accessToken() async throws -> String {
        let attempt = generation
        try Task.checkCancellation()
        loadSession()
        guard let saved = session else { throw CloudModel.CloudError(message: "Sign in to Pica smart features in Settings.") }
        if saved.expiresAt > Date().timeIntervalSince1970 + 60 { return saved.accessToken }
        let task: Task<ManagedAISession, Error>
        if let existing = renewal {
            task = existing
        } else {
            // The shared operation commits rotated credentials even if its first caller is canceled.
            // Only logout/account replacement cancels the operation itself.
            task = Task {
                defer { if attempt == self.generation { self.renewal = nil } }
                let data = try await self.send(path: "v1/auth/refresh", body: ["refreshToken": saved.refreshToken])
                try Task.checkCancellation()
                guard attempt == self.generation else { throw CancellationError() }
                let refreshed = try JSONDecoder().decode(ManagedAISession.self, from: data)
                try self.saveSession(refreshed)
                return refreshed
            }
            renewal = task
        }
        let refreshed = try await task.value
        try Task.checkCancellation()
        guard attempt == generation else { throw CancellationError() }
        return refreshed.accessToken
    }

    public func account() async throws -> ManagedAIAccount {
        let attempt = generation
        let token = try await accessToken()
        try Task.checkCancellation()
        guard attempt == generation else { throw CancellationError() }
        let data = try await send(path: "v1/account", method: "GET", token: token)
        try Task.checkCancellation()
        guard attempt == generation else { throw CancellationError() }
        let account = try JSONDecoder().decode(ManagedAIAccount.self, from: data)
        storage.saveAccount(account)
        return account
    }

    /// Public configured offers are shown before sign-in. Older services may not expose them.
    public func offers() async throws -> ManagedAIOffers {
        struct Configuration: Decodable { let offers: ManagedAIOffers }
        let data = try await send(path: "v1/config", method: "GET")
        return try JSONDecoder().decode(Configuration.self, from: data).offers
    }

    /// Refresh an already-connected account after an explicit settings interaction.
    /// May request Keychain access, so do not call this from application startup.
    public func refreshIfSignedIn() async {
        guard serviceURL() != nil, storage.signedIn else { return }
        _ = try? await account()
    }

    public func signOut() async {
        generation += 1
        renewal?.cancel(); renewal = nil
        loadSession()
        let token = session?.accessToken
        session = nil
        storage.deleteSession()
        storage.clearState()
        if let token { _ = try? await send(path: "v1/auth/logout", body: [:], token: token) }
    }

    public func billingURL(portal: Bool) async throws -> URL {
        if portal { return try await billingPortalURL() }
        return try await subscriptionCheckoutURL(plan: nil)
    }

    public func subscriptionCheckoutURL(plan: String?) async throws -> URL {
        if let plan, !["plus", "pro"].contains(plan) {
            throw CloudModel.CloudError(message: "That Pica plan is not available.")
        }
        let body: [String: Any] = plan.map { ["plan": $0] } ?? [:]
        return try await billingLink(path: "v1/billing/checkout", body: body, fallbackToPortal: true)
    }

    public func creditCheckoutURL(pack: String) async throws -> URL {
        guard pack == "credits-1500" else {
            throw CloudModel.CloudError(message: "That Pica credit pack is not available.")
        }
        return try await billingLink(path: "v1/billing/credits/checkout", body: ["pack": pack], fallbackToPortal: false)
    }

    public func billingPortalURL() async throws -> URL {
        try await billingLink(path: "v1/billing/portal", body: [:], fallbackToPortal: false)
    }

    private func billingLink(path: String, body: [String: Any], fallbackToPortal: Bool) async throws -> URL {
        let attempt = generation
        let token = try await accessToken()
        guard attempt == generation else { throw CancellationError() }
        let data: Data
        do {
            data = try await send(path: path, body: body, token: token)
        } catch let error as ServiceError where fallbackToPortal && error.status == 409 && ["subscription_exists", "subscription_active"].contains(error.code) {
            // Stripe can know about a subscription before its webhook updates Pica's account row.
            // In that narrow case, send the customer to manage the existing subscription.
            guard attempt == generation else { throw CancellationError() }
            data = try await send(path: "v1/billing/portal", body: [:], token: token)
        }
        guard attempt == generation else { throw CancellationError() }
        struct Link: Decodable { let url: String }
        let link = try JSONDecoder().decode(Link.self, from: data)
        guard let url = URL(string: link.url), url.scheme == "https", url.user == nil, url.password == nil,
              ["checkout.stripe.com", "billing.stripe.com"].contains(url.host ?? "") else {
            throw CloudModel.CloudError(message: "Pica could not open the secure billing page.")
        }
        return url
    }

    public func respond(instructions: String, turns: [ChatTurn], json: Bool, onChunk: (@Sendable (String) -> Void)?) async throws -> String {
        let attempt = generation
        let token = try await accessToken()
        try Task.checkCancellation()
        guard attempt == generation else { throw CancellationError() }
        let request = try makeRequest(path: "v1/ai/respond", body: ["requestId": UUID().uuidString, "instructions": instructions,
            "turns": turns.map { ["role": $0.role, "text": $0.text] }, "json": json], token: token)
        let revision = sessionRevision
        let authenticatesSession = session?.accessToken == token
        let (bytes, response) = try await network.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw CloudModel.CloudError(message: "Pica smart features could not be reached.") }
        guard (200...299).contains(http.statusCode) else {
            var data = Data()
            for try await byte in bytes { data.append(byte); if data.count > 16_384 { break } }
            try Task.checkCancellation()
            let error = Self.failure(http.statusCode, data: data)
            if authenticatesSession { clearRejectedSession(error, attempt: attempt, revision: revision) }
            throw error
        }
        guard http.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("text/event-stream") == true else {
            throw CloudModel.CloudError(message: "Pica smart features returned an unexpected response.")
        }
        var stream = ManagedAIStream()
        for try await line in bytes.lines {
            try Task.checkCancellation()
            guard attempt == generation else { throw CancellationError() }
            guard line.hasPrefix("data:") else { continue }
            if let delta = try stream.consume(String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)) { onChunk?(delta) }
            if stream.completed { break }
        }
        let text = try stream.finish()
        _ = try? await account()
        try Task.checkCancellation()
        guard attempt == generation else { throw CancellationError() }
        return text
    }

    private func makeRequest(path: String, method: String = "POST", body: [String: Any]? = nil, token: String? = nil) throws -> URLRequest {
        guard let base = serviceURL() else { throw CloudModel.CloudError(message: "Pica plans are not available in this build yet. You can still use your own Gemini key.") }
        var request = URLRequest(url: base.appendingPathComponent(path))
        request.httpMethod = method
        request.timeoutInterval = path == "v1/ai/respond" ? 270 : 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body) }
        return request
    }

    private func send(path: String, method: String = "POST", body: [String: Any]? = nil, token: String? = nil) async throws -> Data {
        let request = try makeRequest(path: path, method: method, body: body, token: token)
        let attempt = generation
        let revision = sessionRevision
        let authenticatesSession = token.map { $0 == session?.accessToken }
            ?? (path == "v1/auth/refresh" && body?["refreshToken"] as? String == session?.refreshToken)
        let (data, response) = try await network.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw CloudModel.CloudError(message: "Pica smart features could not be reached.") }
        guard (200...299).contains(http.statusCode) else {
            try Task.checkCancellation()
            let error = Self.failure(http.statusCode, data: data)
            if authenticatesSession { clearRejectedSession(error, attempt: attempt, revision: revision) }
            throw error
        }
        return data
    }

    /// Only the service's explicit credential rejection is terminal. A late failure from an
    /// earlier login or token rotation must never erase the session that replaced it.
    private func clearRejectedSession(_ error: ServiceError, attempt: Int, revision: UUID) {
        guard error.status == 401, error.code == "unauthorized",
              attempt == generation, revision == sessionRevision else { return }
        generation += 1
        renewal?.cancel(); renewal = nil
        session = nil
        loaded = true
        storage.deleteSession()
        storage.clearState()
    }

    private struct ServiceError: LocalizedError {
        let status: Int
        let code: String?
        let message: String
        var errorDescription: String? { message }
    }

    private static func failure(_ status: Int, data: Data) -> ServiceError {
        let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        let error = root?["error"] as? [String: Any]
        let code = error?["code"] as? String
        if let message = error?["message"] as? String {
            return ServiceError(status: status, code: code, message: String(message.prefix(500)))
        }
        let message: String
        switch status {
        case 401: message = "Your Pica session has expired. Sign in again in Settings."
        case 402, 403: message = "Check your Pica plan, trial, or credits in Settings."
        case 429: message = "Pica has reached a smart-feature limit. Check your credits in Settings or try again later."
        default: message = "Pica smart features are temporarily unavailable. Please try again later."
        }
        return ServiceError(status: status, code: code, message: message)
    }
}
