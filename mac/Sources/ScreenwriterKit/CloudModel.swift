import AppKit
import Foundation
import Security

/// Cloud models for whole-script features. The page asks through the same
/// bridge as the on-device model, with `tier: "cloud"`; the key lives in the
/// Keychain, the request is made from here, and a script is only ever sent
/// after the writer confirms it for that document.
public enum CloudModel {
    public static let settingsChanged = Notification.Name("ScreenwriterCloudSettingsChanged")

    /// UserDefaults keys.
    public enum Keys {
        public static let provider = "cloud.provider"
        public static let model = "cloud.model"
        /// Whether a key has been saved, so launch never has to touch the Keychain (which can prompt and block).
        public static let hasKey = "cloud.hasKey"
        public static func consent(for documentKey: String) -> String { "cloud.consent." + documentKey }
    }

    public struct Availability: Sendable {
        public let available: Bool
        public let provider: String
        public let model: String?
        public let reason: String?
    }

    public struct CloudError: LocalizedError {
        public let message: String
        public var errorDescription: String? { message }
    }

    /// Default to Pica's managed AI service when bundled with a service URL; otherwise BYOK Gemini.
    public static var defaultProvider: String {
        ManagedAIConfiguration.serviceURL != nil ? "pica" : "gemini"
    }

    public static var provider: String {
        UserDefaults.standard.string(forKey: Keys.provider) ?? defaultProvider
    }

    /// Human-readable name of the upstream model provider backing Pica's managed service.
    public static var managedProviderName: String {
        let model = ManagedAIState.account?.model.lowercased() ?? ""
        if model.hasPrefix("gemini") { return "Google Gemini AI" }
        return "Anthropic Claude"
    }

    /// The model used until the writer picks another in Settings.
    public static let defaultModel = "gemini-3.8-flash"

    /// The chosen model, or the default when nothing has been chosen.
    public static var model: String {
        if provider == "pica" { return ManagedAIState.account?.model ?? "Pica smart features" }
        let value = UserDefaults.standard.string(forKey: Keys.model)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return value.isEmpty ? defaultModel : value
    }

    public static func availability() -> Availability {
        migrateLegacySettings()
        if provider == "pica" {
            guard ManagedAIConfiguration.serviceURL != nil else {
                return Availability(available: false, provider: provider, model: nil, reason: "Pica plans are not available in this build yet.")
            }
            guard ManagedAIState.signedIn else {
                return Availability(available: false, provider: provider, model: nil, reason: "Sign in to Pica smart features in Settings.")
            }
            guard let account = ManagedAIState.account, account.subscription.canUseAI else {
                return Availability(available: false, provider: provider, model: nil, reason: "Check your Pica plan or trial in Settings.")
            }
            guard account.usage.totalRemaining > 0 else {
                return Availability(available: false, provider: provider, model: account.model, reason: "Your Pica credits are used up. Check plans and prepaid credits in Settings.")
            }
            return Availability(available: true, provider: provider, model: account.model, reason: nil)
        }
        guard UserDefaults.standard.bool(forKey: Keys.hasKey) else {
            return Availability(available: false, provider: provider, model: nil, reason: "Add a Gemini API key in Settings to read whole scripts.")
        }
        return Availability(available: true, provider: provider, model: model, reason: nil)
    }

    /// One answer from the configured cloud model. `turns` carries a conversation
    /// (the last turn is the writer's); `onChunk` receives text as it streams.
    public static func respond(instructions: String, turns: [ChatTurn], json: Bool, onChunk: (@Sendable (String) -> Void)? = nil) async throws -> String {
        if provider == "pica" {
            return try await ManagedAIClient.shared.respond(instructions: instructions, turns: turns, json: json, onChunk: onChunk)
        }
        let model = model
        // The Keychain read stays off the main thread: it can prompt, and must never freeze the window.
        let key = await Task.detached { Keychain.load(GeminiClient.keychainAccount) }.value
        guard let key, !key.isEmpty else {
            UserDefaults.standard.set(false, forKey: Keys.hasKey)
            NotificationCenter.default.post(name: settingsChanged, object: nil)
            throw CloudError(message: "Add a Gemini API key in Settings.")
        }
        let client = GeminiClient(apiKey: key)
        if let onChunk {
            return try await client.stream(model: model, instructions: instructions, turns: turns, onChunk: onChunk)
        }
        return try await client.generate(model: model, instructions: instructions, turns: turns, json: json)
    }

    /// The app was called Screenwriter before it was Pica; its settings live
    /// under the old bundle identifier. Copy them across once, so the key flag,
    /// the model and the per-script consents survive the rename. (The key
    /// itself is found under the old Keychain service by `Keychain.load`.)
    static let legacyDomain = "com.lucaswhelan.screenwriter"
    static let migratedKey = "cloud.migratedFromScreenwriter"

    public static func migrateLegacySettings() {
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: migratedKey), let old = UserDefaults(suiteName: legacyDomain) else { return }
        defaults.set(true, forKey: migratedKey)
        for (key, value) in old.dictionaryRepresentation() {
            guard key == "theme" || key.hasPrefix("cloud."), defaults.object(forKey: key) == nil else { continue }
            defaults.set(value, forKey: key)
        }
    }

    /// Store or clear the key; an empty string removes it.
    public static func saveKey(_ key: String) -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let ok: Bool
        if trimmed.isEmpty {
            ok = Keychain.delete(GeminiClient.keychainAccount)
        } else {
            ok = Keychain.save(trimmed, account: GeminiClient.keychainAccount)
        }
        UserDefaults.standard.set(ok && !trimmed.isEmpty, forKey: Keys.hasKey)
        NotificationCenter.default.post(name: settingsChanged, object: nil)
        return ok
    }

    /// In-memory consents for the current app session, preventing repeat prompts on
    /// unsaved scripts or immediate follow-up calls (such as Room conversation titles).
    @MainActor private static var sessionConsents = Set<String>()

    public static func consentIdentifier(for documentKey: String, provider: String = provider, serviceURL: String = ManagedAIConfiguration.serviceURL?.absoluteString ?? "", email: String = ManagedAIState.account?.email ?? "") -> String {
        provider == "pica" ? "cloud.pica-consent.\(serviceURL).\(email).\(documentKey)" : Keys.consent(for: documentKey)
    }

    public static func accountConsentIdentifier(provider: String = provider, serviceURL: String = ManagedAIConfiguration.serviceURL?.absoluteString ?? "", email: String = ManagedAIState.account?.email ?? "") -> String {
        provider == "pica" ? "cloud.pica-account-consent.\(serviceURL).\(email.lowercased())" : "cloud.gemini-account-consent"
    }

    @MainActor
    public static func hasAccountConsent(provider: String = provider, serviceURL: String = ManagedAIConfiguration.serviceURL?.absoluteString ?? "", email: String = ManagedAIState.account?.email ?? "") -> Bool {
        if provider == "pica" && email.isEmpty { return false }
        let key = accountConsentIdentifier(provider: provider, serviceURL: serviceURL, email: email)
        return UserDefaults.standard.bool(forKey: key)
    }

    @MainActor
    public static func recordAccountConsent(provider: String = provider, serviceURL: String = ManagedAIConfiguration.serviceURL?.absoluteString ?? "", email: String = ManagedAIState.account?.email ?? "") {
        let key = accountConsentIdentifier(provider: provider, serviceURL: serviceURL, email: email)
        UserDefaults.standard.set(true, forKey: key)
    }

    @MainActor
    public static func clearAccountConsent(provider: String = provider, serviceURL: String = ManagedAIConfiguration.serviceURL?.absoluteString ?? "", email: String = ManagedAIState.account?.email ?? "") {
        let key = accountConsentIdentifier(provider: provider, serviceURL: serviceURL, email: email)
        UserDefaults.standard.removeObject(forKey: key)
    }

    @MainActor
    public static func hasSessionConsent(for documentKey: String?) -> Bool {
        guard let documentKey else { return false }
        let key = consentIdentifier(for: documentKey)
        if sessionConsents.contains(key) { return true }
        return !documentKey.hasPrefix("unsaved-") && UserDefaults.standard.bool(forKey: key)
    }

    @MainActor
    public static func recordConsent(for documentKey: String?, persistAcrossLaunches: Bool) {
        guard let documentKey else { return }
        let key = consentIdentifier(for: documentKey)
        sessionConsents.insert(key)
        if persistAcrossLaunches && !documentKey.hasPrefix("unsaved-") {
            UserDefaults.standard.set(true, forKey: key)
        }
    }

    @MainActor
    public static func resetSessionConsentsForTesting() {
        sessionConsents.removeAll()
    }

    /// Ask once per account (during setup, or as a one-time fallback for accounts signed in earlier)
    /// before script text leaves the Mac.
    @MainActor
    public static func confirmSending(documentKey: String?, title: String) -> Bool {
        // Account-level consent captured during account setup avoids interrupting the first message in each script.
        if hasAccountConsent() || hasSessionConsent(for: documentKey) { return true }
        let alert = NSAlert()
        alert.messageText = provider == "pica" ? "Enable Pica smart features?" : "Send “\(title)” to Google Gemini?"
        alert.informativeText = provider == "pica"
            ? "When you use cloud smart features, the script and story context they need are sent to \(managedProviderName) through Pica and use Pica credits. Your documents stay on your Mac; on-device features send nothing."
            : "The whole script is sent to Google with your API key so the model can read it. Google's API terms apply. Nothing is sent for the on-device features."
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        let response = alert.runModal()
        guard response == .alertFirstButtonReturn else { return false }
        recordAccountConsent()
        recordConsent(for: documentKey, persistAcrossLaunches: true)
        return true
    }
}

/// Generic-password storage in the login keychain.
public enum Keychain {
    static let service = "com.lucaswhelan.pica"
    /// Where the key was kept before the app was renamed.
    static let legacyService = "com.lucaswhelan.screenwriter"

    public static func save(_ value: String, account: String) -> Bool {
        delete(account)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(value.utf8)
        ]
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }

    public static func load(_ account: String) -> String? {
        if let value = load(account, service: service) { return value }
        // Fall back to the pre-rename item and carry it over.
        guard let legacy = load(account, service: legacyService) else { return nil }
        _ = save(legacy, account: account)
        return legacy
    }

    private static func load(_ account: String, service: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    public static func delete(_ account: String) -> Bool {
        let primary = delete(account, service: service)
        let legacy = delete(account, service: legacyService)
        return primary && legacy
    }

    private static func delete(_ account: String, service: String) -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

/// One turn of a conversation: `user` (the writer) or `model`.
public struct ChatTurn: Sendable {
    public let role: String
    public let text: String

    public init(role: String, text: String) {
        self.role = role
        self.text = text
    }
}

/// Google's Gemini API (generativelanguage.googleapis.com, v1beta).
public struct GeminiClient {
    public static let keychainAccount = "gemini-api-key"
    public static let keyPage = URL(string: "https://aistudio.google.com/apikey")!
    static let base = URL(string: "https://generativelanguage.googleapis.com/v1beta/")!

    public struct Model: Identifiable, Hashable, Sendable {
        /// The API name without the `models/` prefix, e.g. `gemini-2.5-flash`.
        public let id: String
        public let displayName: String
    }

    /// Recent text models, newest first, offered before a connection has been
    /// checked (after which the live list from Google replaces them).
    public static let recentModels: [Model] = [
        Model(id: "gemini-3.8-flash", displayName: "Gemini 3.8 Flash"),
        Model(id: "gemini-3.7-flash", displayName: "Gemini 3.7 Flash"),
        Model(id: "gemini-3.6-flash", displayName: "Gemini 3.6 Flash"),
        Model(id: "gemini-3.5-flash", displayName: "Gemini 3.5 Flash"),
        Model(id: "gemini-3.1-pro-preview", displayName: "Gemini 3.1 Pro (preview)"),
        Model(id: "gemini-3-flash-preview", displayName: "Gemini 3 Flash (preview)"),
        Model(id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro"),
        Model(id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash"),
    ]

    let apiKey: String

    public init(apiKey: String) {
        self.apiKey = apiKey
    }

    /// Models that can generate text, newest first.
    public func listModels() async throws -> [Model] {
        var request = URLRequest(url: GeminiClient.base.appendingPathComponent("models").appending(queryItems: [URLQueryItem(name: "pageSize", value: "200")]))
        request.setValue(apiKey, forHTTPHeaderField: "x-goog-api-key")
        let (data, response) = try await URLSession.shared.data(for: request)
        try GeminiClient.check(response, data)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any], let models = root["models"] as? [[String: Any]] else {
            throw CloudModel.CloudError(message: "Unexpected answer from Google.")
        }
        let usable = models.compactMap { entry -> Model? in
            guard let name = entry["name"] as? String, (entry["supportedGenerationMethods"] as? [String] ?? []).contains("generateContent") else { return nil }
            let id = name.hasPrefix("models/") ? String(name.dropFirst(7)) : name
            return Model(id: id, displayName: entry["displayName"] as? String ?? id)
        }
        return usable.sorted { GeminiClient.rank($0.id) > GeminiClient.rank($1.id) }
    }

    /// The model to suggest: the default when Google lists it, else the newest general-purpose Flash.
    public static func preferredModel(_ models: [Model]) -> Model? {
        if let standard = models.first(where: { $0.id == CloudModel.defaultModel }) { return standard }
        let general = models.filter { isGeneralPurpose($0.id) }
        let flash = general.filter { $0.id.contains("flash") }
        return flash.first ?? general.first ?? models.first
    }

    /// The models worth offering in a menu: general-purpose text models, newest first.
    public static func menuModels(_ models: [Model]) -> [Model] {
        let general = models.filter { isGeneralPurpose($0.id) }
        return general.isEmpty ? models : general
    }

    static func isGeneralPurpose(_ id: String) -> Bool {
        let unwanted = ["lite", "tts", "image", "embed", "exp", "8b", "live", "audio", "native", "robotics", "computer", "thinking", "vision", "learnlm", "gemma", "aqa", "imagen", "veo"]
        return id.hasPrefix("gemini") && !unwanted.contains { id.contains($0) }
    }

    /// Sort key: version number first, stable releases before previews.
    static func rank(_ id: String) -> Double {
        var version = 0.0
        if let match = id.range(of: #"gemini-(\d+(\.\d+)?)"#, options: .regularExpression) {
            let digits = id[match].dropFirst(7)
            version = Double(digits) ?? 0
        }
        let preview = id.contains("preview") || id.contains("exp") ? 0.0 : 0.01
        return version + preview
    }

    /// One completion. `json` asks for a JSON object as the whole answer.
    public func generate(model: String, instructions: String, turns: [ChatTurn], json: Bool) async throws -> String {
        let request = try makeRequest(model: model, instructions: instructions, turns: turns, json: json, stream: false)
        let (data, response) = try await URLSession.shared.data(for: request)
        try GeminiClient.check(response, data)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw CloudModel.CloudError(message: "Unexpected answer from Google.")
        }
        try GeminiClient.checkBlocked(root)
        let text = GeminiClient.text(in: root)
        if text.isEmpty {
            let reason = ((root["candidates"] as? [[String: Any]])?.first?["finishReason"] as? String) ?? "no text"
            throw CloudModel.CloudError(message: "Google returned no text (\(reason)).")
        }
        return text
    }

    /// The same, streamed: `onChunk` gets each piece of text as it arrives; the whole answer is returned.
    public func stream(model: String, instructions: String, turns: [ChatTurn], onChunk: @escaping @Sendable (String) -> Void) async throws -> String {
        let request = try makeRequest(model: model, instructions: instructions, turns: turns, json: false, stream: true)
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            var data = Data()
            for try await byte in bytes { data.append(byte) }
            try GeminiClient.check(response, data)
        }
        var full = ""
        for try await line in bytes.lines {
            guard line.hasPrefix("data:") else { continue }
            let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            guard let data = payload.data(using: .utf8), let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            try GeminiClient.checkBlocked(root)
            let text = GeminiClient.text(in: root)
            if !text.isEmpty {
                full += text
                onChunk(text)
            }
        }
        if full.isEmpty { throw CloudModel.CloudError(message: "Google returned no text.") }
        return full
    }

    private func makeRequest(model: String, instructions: String, turns: [ChatTurn], json: Bool, stream: Bool) throws -> URLRequest {
        let method = stream ? "streamGenerateContent?alt=sse" : "generateContent"
        guard let url = URL(string: GeminiClient.base.absoluteString + "models/\(model):\(method)") else {
            throw CloudModel.CloudError(message: "Bad model name.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 300
        request.setValue(apiKey, forHTTPHeaderField: "x-goog-api-key")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var generation: [String: Any] = ["temperature": json ? 0.3 : 0.8]
        if json { generation["responseMimeType"] = "application/json" }
        // Scripts contain fights, threats and worse; let the model read them.
        let safety = ["HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT", "HARM_CATEGORY_DANGEROUS_CONTENT"].map {
            ["category": $0, "threshold": "BLOCK_NONE"]
        }
        let body: [String: Any] = [
            "system_instruction": ["parts": [["text": instructions]]],
            "contents": turns.map { ["role": $0.role, "parts": [["text": $0.text]]] },
            "generationConfig": generation,
            "safetySettings": safety
        ]
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    static func checkBlocked(_ root: [String: Any]) throws {
        if let feedback = root["promptFeedback"] as? [String: Any], let reason = feedback["blockReason"] as? String {
            throw CloudModel.CloudError(message: "Google declined to read this script (\(reason)).")
        }
    }

    /// The visible text of a response (thoughts left out).
    static func text(in root: [String: Any]) -> String {
        guard let candidates = root["candidates"] as? [[String: Any]], let first = candidates.first else { return "" }
        let parts = ((first["content"] as? [String: Any])?["parts"] as? [[String: Any]]) ?? []
        return parts.compactMap { part -> String? in
            if part["thought"] as? Bool == true { return nil }
            return part["text"] as? String
        }.joined()
    }

    static func check(_ response: URLResponse, _ data: Data) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard !(200...299).contains(http.statusCode) else { return }
        var message = "Google answered with HTTP \(http.statusCode)."
        if let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let error = root["error"] as? [String: Any], let detail = error["message"] as? String {
            message = detail
        }
        switch http.statusCode {
        case 400 where message.lowercased().contains("api key"): message = "Google rejected the API key. Check it in Settings."
        case 401, 403: message = "Google rejected the API key. Check it in Settings."
        case 429: message = "Google is rate-limiting this key. Try again in a moment."
        default: break
        }
        throw CloudModel.CloudError(message: message)
    }
}
