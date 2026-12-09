import AppKit
import Foundation

enum BetaFeedback {
    static let issuesPage = URL(string: "https://github.com/lwhela12/AI-Screenwriting-Tool/issues/new")!

    static func issueURL(info: [String: Any] = Bundle.main.infoDictionary ?? [:], osVersion: String = ProcessInfo.processInfo.operatingSystemVersionString) -> URL {
        let version = (info["CFBundleShortVersionString"] as? String) ?? "0.2.0"
        let build = (info["CFBundleVersion"] as? String) ?? "2"
        let body = """
        **What happened?**


        **Steps to reproduce**
        1. 
        2. 

        **Environment**
        - Pica: \(version) (\(build))
        - macOS: \(osVersion)
        """
        var components = URLComponents(url: issuesPage, resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "labels", value: "beta-feedback"),
            URLQueryItem(name: "body", value: body)
        ]
        return components.url ?? issuesPage
    }

    @MainActor
    static func open() {
        NSWorkspace.shared.open(issueURL())
    }
}
