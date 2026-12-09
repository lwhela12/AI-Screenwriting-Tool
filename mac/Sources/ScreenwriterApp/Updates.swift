import Sparkle
import SwiftUI

/// Sparkle checks the appcast on the latest GitHub release for a newer,
/// signed and notarized Pica, and installs it when the writer agrees.
///
/// Only distribution builds made by release-app.sh start the updater, and
/// only when they carry the public EdDSA key. Development builds never check,
/// so they are not replaced by a published release.
enum Updates {
    static var isConfigured: Bool {
        isConfigured(info: Bundle.main.infoDictionary ?? [:])
    }

    static func isConfigured(info: [String: Any]) -> Bool {
        guard (info["PicaUpdatesEnabled"] as? String)?.uppercased() == "YES" else { return false }
        let key = (info["SUPublicEDKey"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let feed = (info["SUFeedURL"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty, !key.hasPrefix("$("), let url = URL(string: feed), url.scheme == "https", url.host != nil else {
            return false
        }
        return true
    }

    static func makeController() -> SPUStandardUpdaterController {
        SPUStandardUpdaterController(startingUpdater: isConfigured, updaterDelegate: nil, userDriverDelegate: nil)
    }
}

/// Mirrors the updater's own readiness so the menu item is disabled while a
/// check is already running, or when the updater was never started.
final class UpdateAvailability: ObservableObject {
    @Published var canCheckForUpdates = false

    init(updater: SPUUpdater) {
        updater.publisher(for: \.canCheckForUpdates)
            .assign(to: &$canCheckForUpdates)
    }
}

/// Pica > Check for Updates…
struct CheckForUpdatesButton: View {
    @ObservedObject private var availability: UpdateAvailability
    private let updater: SPUUpdater

    init(updater: SPUUpdater) {
        self.updater = updater
        availability = UpdateAvailability(updater: updater)
    }

    var body: some View {
        Button("Check for Updates…", action: updater.checkForUpdates)
            .disabled(!availability.canCheckForUpdates)
    }
}
