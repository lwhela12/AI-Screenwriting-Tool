import XCTest
@testable import Pica

final class BetaReadinessTests: XCTestCase {
    func testWebBundleSchemeHandlerBlocksPathTraversalAndSymlinkEscapes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("pica-web-\(UUID().uuidString)", isDirectory: true)
        let web = root.appendingPathComponent("web", isDirectory: true)
        let assets = web.appendingPathComponent("assets", isDirectory: true)
        let secret = root.appendingPathComponent("secret.txt")
        try FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        try Data("<html></html>".utf8).write(to: web.appendingPathComponent("index.html"))
        try Data("console.log(1)".utf8).write(to: assets.appendingPathComponent("app.js"))
        try Data("top-secret".utf8).write(to: secret)
        try FileManager.default.createSymbolicLink(at: web.appendingPathComponent("escape.txt"), withDestinationURL: secret)

        XCTAssertEqual(WebBundleSchemeHandler.resolveFile(in: web, requestPath: "/")?.lastPathComponent, "index.html")
        XCTAssertEqual(WebBundleSchemeHandler.resolveFile(in: web, requestPath: "/assets/app.js")?.lastPathComponent, "app.js")
        XCTAssertNil(WebBundleSchemeHandler.resolveFile(in: web, requestPath: "/../secret.txt"))
        XCTAssertNil(WebBundleSchemeHandler.resolveFile(in: web, requestPath: "/assets/../../secret.txt"))
        XCTAssertNil(WebBundleSchemeHandler.resolveFile(in: web, requestPath: "/escape.txt"))
    }

    @MainActor
    func testUnsavedScriptConsentPersistsInSessionWithoutPollutingUserDefaults() {
        CloudModel.resetSessionConsentsForTesting()
        defer { CloudModel.resetSessionConsentsForTesting() }

        let document = ScriptDocument()
        XCTAssertTrue(document.sessionKey.hasPrefix("unsaved-"))
        XCTAssertFalse(CloudModel.hasSessionConsent(for: document.sessionKey))

        CloudModel.recordConsent(for: document.sessionKey, persistAcrossLaunches: true)
        XCTAssertTrue(CloudModel.hasSessionConsent(for: document.sessionKey))

        let defaultsKey = CloudModel.consentIdentifier(for: document.sessionKey)
        XCTAssertNil(UserDefaults.standard.object(forKey: defaultsKey))

        // Copying a document workspace preserves the open window's sessionKey.
        var copy = document
        copy.importedTitle = "Pilot"
        XCTAssertEqual(copy.sessionKey, document.sessionKey)
        XCTAssertTrue(CloudModel.hasSessionConsent(for: copy.sessionKey))
    }

    @MainActor
    func testAccountConsentIsScopedByProviderAndEmail() {
        let service = "https://pica.example.com"
        let email = "tester-\(UUID().uuidString)@example.com"
        defer { CloudModel.clearAccountConsent(provider: "pica", serviceURL: service, email: email) }

        XCTAssertFalse(CloudModel.hasAccountConsent(provider: "pica", serviceURL: service, email: email))
        CloudModel.recordAccountConsent(provider: "pica", serviceURL: service, email: email)
        XCTAssertTrue(CloudModel.hasAccountConsent(provider: "pica", serviceURL: service, email: email))
        XCTAssertFalse(CloudModel.hasAccountConsent(provider: "pica", serviceURL: service, email: "other@example.com"))

        CloudModel.clearAccountConsent(provider: "pica", serviceURL: service, email: email)
        XCTAssertFalse(CloudModel.hasAccountConsent(provider: "pica", serviceURL: service, email: email))
    }

    func testSparkleUpdaterRequiresDistributionFlagHTTPSFeedAndPublicKey() {
        XCTAssertFalse(Updates.isConfigured(info: [:]))
        XCTAssertFalse(Updates.isConfigured(info: [
            "PicaUpdatesEnabled": "NO",
            "SUFeedURL": "https://github.com/lwhela12/AI-Screenwriting-Tool/releases/latest/download/appcast.xml",
            "SUPublicEDKey": "ed25519publickey=="
        ]))
        XCTAssertFalse(Updates.isConfigured(info: [
            "PicaUpdatesEnabled": "YES",
            "SUFeedURL": "https://github.com/lwhela12/AI-Screenwriting-Tool/releases/latest/download/appcast.xml",
            "SUPublicEDKey": "   "
        ]))
        XCTAssertFalse(Updates.isConfigured(info: [
            "PicaUpdatesEnabled": "YES",
            "SUFeedURL": "http://example.com/appcast.xml",
            "SUPublicEDKey": "ed25519publickey=="
        ]))
        XCTAssertTrue(Updates.isConfigured(info: [
            "PicaUpdatesEnabled": "YES",
            "SUFeedURL": "https://github.com/lwhela12/AI-Screenwriting-Tool/releases/latest/download/appcast.xml",
            "SUPublicEDKey": "ed25519publickey=="
        ]))
    }

    func testBetaFeedbackURLIncludesVersionAndEnvironment() throws {
        let url = BetaFeedback.issueURL(
            info: ["CFBundleShortVersionString": "0.2.0", "CFBundleVersion": "2"],
            osVersion: "Version 15.4"
        )
        let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(components.host, "github.com")
        let body = components.queryItems?.first(where: { $0.name == "body" })?.value ?? ""
        XCTAssertTrue(body.contains("Pica: 0.2.0 (2)"))
        XCTAssertTrue(body.contains("macOS: Version 15.4"))
    }
}
