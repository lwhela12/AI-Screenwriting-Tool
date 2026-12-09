import SwiftUI

/// Settings > AI: explicit choice between Pica's plans and a writer's own Gemini account.
struct AISettingsView: View {
    @AppStorage(CloudModel.Keys.provider) private var provider = CloudModel.defaultProvider
    @AppStorage(CloudModel.Keys.model) private var model = ""
    @State private var key = ""
    @State private var models: [GeminiClient.Model] = []
    @State private var status = ""
    @State private var checking = false

    var body: some View {
        Form {
            if ManagedAIConfiguration.serviceURL != nil || provider == "pica" {
                Section("Smart features") {
                    Picker("Use", selection: $provider) {
                        Text("Pica Plus, Pro, or trial").tag("pica")
                        Text("My Gemini API key").tag("gemini")
                    }
                    Text("Choose how smart-feature credits are provided. Pica never switches between accounts automatically.")
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
            if provider == "pica" {
                ManagedAISettingsView()
            } else {
                Section {
                    SecureField("API key", text: $key)
                        .textContentType(.password)
                    HStack {
                        Button("Save key") { saveKey() }
                        Button(checking ? "Checking…" : "Check connection") { Task { await check() } }
                            .disabled(checking || key.trimmingCharacters(in: .whitespaces).isEmpty)
                        Spacer()
                        Link("Get a key…", destination: GeminiClient.keyPage)
                    }
                    Picker("Model", selection: selectedModel) {
                        ForEach(choices) { m in
                            Text(m.id == CloudModel.defaultModel ? "\(m.displayName)  ·  \(m.id)  (default)" : "\(m.displayName)  ·  \(m.id)").tag(m.id)
                        }
                    }
                    if !status.isEmpty {
                        Text(status)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                } header: {
                    Text("Google Gemini")
                } footer: {
                    Text("Uses your own Google API account for Writers' Room and continuity reports. Your key stays in Keychain. Google’s data-use terms differ for free and paid API projects; review them before sending unpublished work.")
                    Link("Google API data terms", destination: URL(string: "https://ai.google.dev/gemini-api/terms")!)
                }
            }
            Section("On this Mac") {
                let device = OnDeviceModel.availability()
                Text(device.available ? "Apple Intelligence is on. Scene synopses are drafted on this Mac and never leave it." : (device.reason ?? "Apple Intelligence is not available."))
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .frame(width: 520)
        .task(id: provider) {
            // Loaded here, on demand, never at launch.
            guard provider != "pica" else { return }
            let stored = await Task.detached { Keychain.load(GeminiClient.keychainAccount) }.value
            if let stored { key = stored }
        }
        .onChange(of: model) { _, _ in NotificationCenter.default.post(name: CloudModel.settingsChanged, object: nil) }
        .onChange(of: provider) { _, _ in
            NotificationCenter.default.post(name: CloudModel.settingsChanged, object: nil)
            if provider == "pica" { Task { await ManagedAIClient.shared.refreshIfSignedIn() } }
        }
    }

    private var current: String {
        let trimmed = model.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? CloudModel.defaultModel : trimmed
    }

    /// The stored choice, with the default standing in while nothing has been chosen.
    private var selectedModel: Binding<String> {
        Binding(get: { current }, set: { model = $0 })
    }

    /// Recent models until the connection has been checked, then Google's own list;
    /// a stored choice that is in neither still appears so the menu shows it.
    private var choices: [GeminiClient.Model] {
        var list = models.isEmpty ? GeminiClient.recentModels : GeminiClient.menuModels(models)
        if !list.contains(where: { $0.id == current }) {
            list.insert(GeminiClient.Model(id: current, displayName: current), at: 0)
        }
        return list
    }

    private func saveKey() {
        let trimmed = key.trimmingCharacters(in: .whitespaces)
        if CloudModel.saveKey(key) {
            if trimmed.isEmpty {
                CloudModel.clearAccountConsent(provider: "gemini")
                status = "Key removed."
            } else {
                CloudModel.recordAccountConsent(provider: "gemini")
                status = "Key saved to your Keychain."
            }
        } else {
            status = "The key could not be saved to the Keychain."
        }
    }

    private func check() async {
        checking = true
        defer { checking = false }
        saveKey()
        do {
            let found = try await GeminiClient(apiKey: key.trimmingCharacters(in: .whitespacesAndNewlines)).listModels()
            models = found
            if !found.contains(where: { $0.id == current }), let preferred = GeminiClient.preferredModel(found) {
                model = preferred.id
            }
            status = "Connected. \(found.count) models available; using \(current)."
        } catch {
            status = error.localizedDescription
        }
        NotificationCenter.default.post(name: CloudModel.settingsChanged, object: nil)
    }
}
