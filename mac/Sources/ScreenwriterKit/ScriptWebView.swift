import AppKit
import SwiftUI
import WebKit
import UniformTypeIdentifiers

/// The bridge between the native app and the web editor.
///
/// The editor (the `client/` build, copied into the bundle as `web/`) runs in a
/// `WKWebView`. Messages from the page arrive on the `host` handler:
/// `ready` (the bridge is installed), `changed` (the serialized document to
/// write to disk), `save` (the page asked to save), `log`, and `wrapCheck`
/// (a line-wrapping comparison result), `ai` (a request for the on-device
/// model, answered through `aiResult`), `focus` (bring the script or board
/// window forward). The app drives the page through
/// `window.__screenplay`: `load(text, format, meta)`, `document()`,
/// `wrapCheck()`, `setTheme(name)`, `setView(name)`, `exportAs(format)`.
///
/// Setting `SCREENWRITER_DEBUG_JS` in the environment evaluates that script in
/// the page once the document has loaded (used by screenshots and checks).
public enum WebBundle {
    /// The `web/` folder inside the app bundle, or an explicit directory for tools.
    public static func directory(explicit: String? = nil) -> URL? {
        if let explicit { return URL(fileURLWithPath: explicit, isDirectory: true) }
        return Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true)
    }
}

/// Everything the page needs when it comes up.
public struct ScriptLoad: Equatable, Sendable {
    public var text: String
    /// `screenplay` (our JSON), `fdx`, `fountain` or `txt`.
    public var format: String
    public var title: String

    public init(text: String, format: String, title: String) {
        self.text = text
        self.format = format
        self.title = title
    }
}

public enum HostEvent {
    case ready
    case changed(text: String)
    case save
    case log(String)
    case wrapCheck([String: Any])
    /// The page produced a file to save (an export).
    case export(filename: String, mime: String, data: Data)
    /// An imported file (such as an encrypted or scanned PDF) could not be read.
    case importError(String)
    /// The page asked for the Settings window (to add a cloud key).
    case openSettings
}

/// The beat board's own window. The page draws the board into it (a popup
/// sharing the page's script), so it never becomes the main window: Save,
/// Export and the document's other commands keep going to the script window.
public final class BoardWindow: NSWindow {
    public weak var bridge: ScriptBridge?

    public override var canBecomeMain: Bool { false }

    /// The bridge of the board window that has keyboard focus, for menu commands.
    @MainActor
    public static var keyBridge: ScriptBridge? {
        (NSApp.keyWindow as? BoardWindow)?.bridge
    }
}

/// Serves the bundled editor over `pica://web/...`. A real origin
/// (unlike file://) lets WebKit load ES modules, workers and localStorage.
public final class WebBundleSchemeHandler: NSObject, WKURLSchemeHandler {
    public static let scheme = "pica"
    public static let root = URL(string: "pica://web/")!
    let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    public static func resolveFile(in directory: URL, requestPath: String) -> URL? {
        var path = requestPath
        if path.isEmpty || path == "/" { path = "/index.html" }
        let rootDir = directory.standardizedFileURL.resolvingSymlinksInPath()
        let relative = String(path.drop(while: { $0 == "/" }))
        guard !relative.isEmpty else { return nil }
        let candidate = rootDir.appendingPathComponent(relative).standardizedFileURL.resolvingSymlinksInPath()
        let prefix = rootDir.path.hasSuffix("/") ? rootDir.path : rootDir.path + "/"
        guard candidate.path.hasPrefix(prefix) else { return nil }
        return candidate
    }

    public func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url,
              let file = Self.resolveFile(in: directory, requestPath: url.path),
              let data = try? Data(contentsOf: file) else {
            task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }
        let mime: String
        switch file.pathExtension.lowercased() {
        case "html": mime = "text/html"
        case "js", "mjs": mime = "text/javascript"
        case "css": mime = "text/css"
        case "json": mime = "application/json"
        case "svg": mime = "image/svg+xml"
        case "png": mime = "image/png"
        case "woff2": mime = "font/woff2"
        case "woff": mime = "font/woff"
        case "wasm": mime = "application/wasm"
        default: mime = "application/octet-stream"
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "\(mime); charset=utf-8", "Content-Length": String(data.count)])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    public func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

public final class ScriptBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    public var onEvent: ((HostEvent) -> Void)?
    public private(set) weak var webView: WKWebView?
    public private(set) var isReady = false
    /// Identifies the document for the cloud consent memory (the file path).
    public var documentKey: String?
    /// Shown in the consent dialog.
    public var documentTitle = "this script"
    private var schemeHandler: WebBundleSchemeHandler?
    private var settingsObserver: NSObjectProtocol?
    /// The beat board's window, while the page has one open.
    private var boardWindow: BoardWindow?
    private var boardTitleObservation: NSKeyValueObservation?
    private var theme = "paper"
    @MainActor private var aiTasks: [String: Task<Void, Never>] = [:]

    public override init() {
        super.init()
        settingsObserver = NotificationCenter.default.addObserver(forName: CloudModel.settingsChanged, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.isReady else { return }
            self.sendCapabilities()
        }
    }

    deinit {
        if let settingsObserver { NotificationCenter.default.removeObserver(settingsObserver) }
    }

    public static func makeWebView(bridge: ScriptBridge, directory: URL) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let handler = WebBundleSchemeHandler(directory: directory)
        bridge.schemeHandler = handler
        configuration.setURLSchemeHandler(handler, forURLScheme: WebBundleSchemeHandler.scheme)
        configuration.userContentController.add(bridge, name: "host")
        // Forward page errors to the host so failures are visible from the app.
        let errorScript = """
        window.addEventListener('error', function (e) {
          window.webkit.messageHandlers.host.postMessage({ type: 'log', message: 'error: ' + e.message + ' @ ' + e.filename + ':' + e.lineno });
        });
        window.addEventListener('unhandledrejection', function (e) {
          window.webkit.messageHandlers.host.postMessage({ type: 'log', message: 'unhandled: ' + (e.reason && e.reason.message || e.reason) });
        });
        """
        configuration.userContentController.addUserScript(WKUserScript(source: errorScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #if DEBUG
        configuration.preferences.setValue(true, forKey: "developerExtrasEnabled")
        #endif
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        // The View menu opens the board's window from outside a click.
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = bridge
        view.uiDelegate = bridge
        view.allowsMagnification = false
        bridge.webView = view
        return view
    }

    /// Load the bundled editor page.
    public func loadEditor() {
        webView?.load(URLRequest(url: WebBundleSchemeHandler.root))
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        onEvent?(.log("navigation failed: \(error.localizedDescription)"))
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        onEvent?(.log("load failed: \(error.localizedDescription)"))
    }

    public func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "ready":
            isReady = true
            onEvent?(.ready)
        case "changed":
            if let text = body["text"] as? String { onEvent?(.changed(text: text)) }
        case "save":
            onEvent?(.save)
        case "log":
            onEvent?(.log(body["message"] as? String ?? ""))
        case "wrapCheck":
            onEvent?(.wrapCheck(body["result"] as? [String: Any] ?? [:]))
        case "export":
            if let filename = body["filename"] as? String, let base64 = body["base64"] as? String, let data = Data(base64Encoded: base64) {
                onEvent?(.export(filename: filename, mime: body["mime"] as? String ?? "application/octet-stream", data: data))
            }
        case "ai":
            if let id = body["id"] as? String {
                // Delegate callbacks arrive on the main thread.
                let turns: [ChatTurn]
                if let messages = body["messages"] as? [[String: Any]], !messages.isEmpty {
                    turns = messages.map { ChatTurn(role: $0["role"] as? String == "model" ? "model" : "user", text: $0["text"] as? String ?? "") }
                } else {
                    turns = [ChatTurn(role: "user", text: body["prompt"] as? String ?? "")]
                }
                MainActor.assumeIsolated {
                    answerAI(id: id, tier: body["tier"] as? String ?? "device", json: body["json"] as? Bool ?? false, stream: body["stream"] as? Bool ?? false, instructions: body["instructions"] as? String ?? "", turns: turns)
                }
            }
        case "cancelAI":
            if let id = body["id"] as? String {
                MainActor.assumeIsolated {
                    aiTasks.removeValue(forKey: id)?.cancel()
                }
            }
        case "importError":
            onEvent?(.importError(body["message"] as? String ?? "This script could not be imported."))
        case "openSettings":
            onEvent?(.openSettings)
        case "focus":
            MainActor.assumeIsolated {
                if body["target"] as? String == "board" {
                    boardWindow?.makeKeyAndOrderFront(nil)
                } else {
                    webView?.window?.makeKeyAndOrderFront(nil)
                }
            }
        default:
            break
        }
    }

    /// Run one model request and hand the answer back to the page.
    @MainActor
    private func answerAI(id: String, tier: String, json wantsJSON: Bool, stream: Bool, instructions: String, turns: [ChatTurn]) {
        aiTasks[id]?.cancel()
        aiTasks[id] = Task { [weak self] in
            guard let self else { return }
            defer { self.aiTasks.removeValue(forKey: id) }
            let result = await self.runAI(id: id, tier: tier, json: wantsJSON, stream: stream, instructions: instructions, turns: turns)
            guard !Task.isCancelled else { return }
            self.call("window.__screenplay && window.__screenplay.aiResult(\(self.json(id)), \(self.json(result)))")
        }
    }

    @MainActor
    public func cancelAllAI() {
        for (_, task) in aiTasks { task.cancel() }
        aiTasks.removeAll()
    }

    @MainActor
    private func runAI(id: String, tier: String, json wantsJSON: Bool, stream: Bool, instructions: String, turns: [ChatTurn]) async -> [String: Any] {
        do {
            let text: String
            if tier == "cloud" {
                guard CloudModel.confirmSending(documentKey: documentKey, title: documentTitle) else {
                    throw CloudModel.CloudError(message: "Cancelled.")
                }
                var chunk: (@Sendable (String) -> Void)? = nil
                if stream {
                    chunk = { [weak self] piece in
                        DispatchQueue.main.async { self?.sendChunk(id: id, piece: piece) }
                    }
                }
                text = try await CloudModel.respond(instructions: instructions, turns: turns, json: wantsJSON, onChunk: chunk)
            } else {
                // The on-device model takes one prompt: fold a conversation into it.
                text = try await OnDeviceModel.respond(instructions: instructions, prompt: Self.flatten(turns))
            }
            return ["ok": true, "text": text]
        } catch {
            return ["ok": false, "error": error.localizedDescription]
        }
    }

    private static func flatten(_ turns: [ChatTurn]) -> String {
        if turns.count == 1 { return turns[0].text }
        return turns.map { ($0.role == "model" ? "You said: " : "Writer: ") + $0.text }.joined(separator: "\n\n")
    }

    private func sendChunk(id: String, piece: String) {
        call("window.__screenplay && window.__screenplay.aiChunk(\(json(id)), \(json(piece)))")
    }

    /// Tell the page what this host can do.
    public func sendCapabilities() {
        let ai = OnDeviceModel.availability()
        var device: [String: Any] = ["available": ai.available]
        if let reason = ai.reason { device["reason"] = reason }
        let cloudInfo = CloudModel.availability()
        var cloud: [String: Any] = ["available": cloudInfo.available, "provider": cloudInfo.provider]
        if let model = cloudInfo.model { cloud["model"] = model }
        if let reason = cloudInfo.reason { cloud["reason"] = reason }
        call("window.__screenplay && window.__screenplay.setCapabilities(\(json(["ai": device, "cloud": cloud])))")
    }

    // MARK: Calls into the page

    public func load(_ load: ScriptLoad) {
        let meta = ["title": load.title]
        call("window.__screenplay.load(\(json(load.text)), \(json(load.format)), \(json(meta)))")
    }

    public func setTheme(_ name: String) {
        theme = name
        MainActor.assumeIsolated { boardWindow?.appearance = Self.appearance(for: name) }
        call("window.__screenplay && window.__screenplay.setTheme(\(json(name)))")
    }

    /// Switch the main view: `editor`, `outline`, `board` or `reports`.
    public func toggleFocus() {
        call("window.__screenplay && window.__screenplay.toggleFocus && window.__screenplay.toggleFocus()")
    }

    public func setView(_ name: String) {
        call("window.__screenplay && window.__screenplay.setView(\(json(name)))")
    }

    /// Paper and Sepia are the light themes; the board window's title bar follows the page.
    static func appearance(for theme: String) -> NSAppearance? {
        NSAppearance(named: ["paper", "sepia"].contains(theme) ? .aqua : .darkAqua)
    }

    /// View menu: the beat board in its own window, or back in the script window.
    public func toggleBoardWindow() {
        call("window.__screenplay && window.__screenplay.toggleBoardWindow && window.__screenplay.toggleBoardWindow()")
    }

    /// The script window is going away; its board window goes with it.
    @MainActor
    public func closeBoardWindow() {
        boardWindow?.close()
    }

    public func undo() {
        call("window.__screenplay && window.__screenplay.undo()")
    }

    public func redo() {
        call("window.__screenplay && window.__screenplay.redo()")
    }

    /// Evaluate arbitrary script in the page (debugging and tooling only).
    public func evaluate(_ script: String) {
        call(script)
    }

    public func requestWrapCheck() {
        call("window.__screenplay && window.__screenplay.wrapCheck()")
    }

    /// Ask the page for an export; the file arrives as an `.export` event.
    public func exportAs(_ format: String) {
        call("window.__screenplay && window.__screenplay.exportAs(\(json(format)))")
    }

    private func call(_ script: String) {
        webView?.evaluateJavaScript(script) { _, error in
            if let error { NSLog("bridge: %@", error.localizedDescription) }
        }
    }

    private func json(_ value: Any) -> String {
        if let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
           let string = String(data: data, encoding: .utf8) {
            return string
        }
        return "null"
    }
}

/// Hands a window's bridge to SwiftUI menu commands.
@MainActor
public final class ScriptBridgeBox: ObservableObject {
    public weak var bridge: ScriptBridge?
    public init() {}
}

/// SwiftUI wrapper: one web view per document window.
public struct ScriptWebView: NSViewRepresentable {
    public var load: ScriptLoad
    public var theme: String
    public var documentKey: String?
    public var bridgeBox: ScriptBridgeBox?
    public var onChanged: (String) -> Void
    public var onSave: () -> Void
    public var onOpenSettings: () -> Void

    public init(load: ScriptLoad, theme: String, documentKey: String? = nil, bridgeBox: ScriptBridgeBox? = nil, onChanged: @escaping (String) -> Void, onSave: @escaping () -> Void, onOpenSettings: @escaping () -> Void = {}) {
        self.load = load
        self.theme = theme
        self.documentKey = documentKey
        self.bridgeBox = bridgeBox
        self.onChanged = onChanged
        self.onSave = onSave
        self.onOpenSettings = onOpenSettings
    }

    public func makeCoordinator() -> Coordinator { Coordinator() }

    public static func dismantleNSView(_ nsView: WKWebView, coordinator: Coordinator) {
        coordinator.bridge.cancelAllAI()
        coordinator.bridge.closeBoardWindow()
    }

    public func makeNSView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        guard let directory = WebBundle.directory() else {
            NSLog("ScriptWebView: web bundle not found")
            return WKWebView()
        }
        let view = ScriptBridge.makeWebView(bridge: coordinator.bridge, directory: directory)
        bridgeBox?.bridge = coordinator.bridge
        coordinator.bridge.documentKey = documentKey
        coordinator.bridge.documentTitle = load.title
        coordinator.pendingLoad = load
        coordinator.theme = theme
        coordinator.onChanged = onChanged
        coordinator.onSave = onSave
        coordinator.onOpenSettings = onOpenSettings
        coordinator.bridge.onEvent = { [weak coordinator] event in
            coordinator?.handle(event)
        }
        coordinator.bridge.loadEditor()
        return view
    }

    public func updateNSView(_ webView: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.onChanged = onChanged
        coordinator.onSave = onSave
        coordinator.onOpenSettings = onOpenSettings
        coordinator.bridge.documentKey = documentKey
        coordinator.bridge.documentTitle = load.title
        if coordinator.theme != theme {
            coordinator.theme = theme
            coordinator.bridge.setTheme(theme)
        }
        // A new document instance (e.g. Revert To) reloads the page content.
        let loaded = coordinator.loadedGeneration
        if coordinator.bridge.isReady, !coordinator.suppressReload, loaded?.text != load.text || loaded?.format != load.format {
            coordinator.loadedGeneration = load
            coordinator.bridge.load(load)
        }
    }

    @MainActor
    public final class Coordinator {
        let bridge = ScriptBridge()
        var pendingLoad: ScriptLoad?
        var loadedGeneration: ScriptLoad?
        var theme = "paper"
        var onChanged: ((String) -> Void)?
        var onSave: (() -> Void)?
        var onOpenSettings: (() -> Void)?
        /// Set while a change we just received is flowing back through the document binding.
        var suppressReload = false

        func handle(_ event: HostEvent) {
            switch event {
            case .ready:
                bridge.setTheme(theme)
                bridge.sendCapabilities()
                if let pendingLoad {
                    loadedGeneration = pendingLoad
                    bridge.load(pendingLoad)
                    self.pendingLoad = nil
                }
                #if DEBUG
                if let script = ProcessInfo.processInfo.environment["SCREENWRITER_DEBUG_JS"], !script.isEmpty {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
                        self?.bridge.evaluate(script)
                    }
                }
                #endif
            case .changed(let text):
                suppressReload = true
                loadedGeneration = ScriptLoad(text: text, format: "screenplay", title: loadedGeneration?.title ?? "")
                onChanged?(text)
                suppressReload = false
            case .save:
                onSave?()
            case .log(let message):
                NSLog("web: %@", message)
            case .wrapCheck:
                break
            case .export(let filename, _, let data):
                Self.saveExport(filename: filename, data: data)
            case .importError(let message):
                let alert = NSAlert()
                alert.alertStyle = .warning
                alert.messageText = "Couldn’t import this script"
                alert.informativeText = message
                alert.addButton(withTitle: "OK")
                alert.runModal()
            case .openSettings:
                onOpenSettings?()
            }
        }

        /// Standard save panel for an exported file.
        static func saveExport(filename: String, data: Data) {
            let ext = URL(fileURLWithPath: filename).pathExtension.lowercased()
            if ext == "fdx" {
                do { try ScriptExport.validateFDX(data) }
                catch { NSAlert(error: error).runModal(); return }
            }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = filename
            panel.canCreateDirectories = true
            panel.allowedContentTypes = [UTType(filenameExtension: ext) ?? .data]
            panel.allowsOtherFileTypes = false
            if ext == "fdx" {
                panel.title = "Export Final Draft Copy"
                panel.message = "Exports your screenplay and supported formatting. Your Writers’ Room conversation and Pica beat board stay in the .pica workspace."
            }
            panel.begin { response in
                guard response == .OK, let url = panel.url else { return }
                do {
                    guard url.pathExtension.lowercased() == ext else {
                        throw CocoaError(.fileWriteInapplicableStringEncoding,
                                         userInfo: [NSLocalizedDescriptionKey: "Use the .\(ext) extension for this export."])
                    }
                    try data.write(to: url, options: .atomic)
                } catch {
                    NSAlert(error: error).runModal()
                }
            }
        }
    }
}

// MARK: - The beat board's window

extension ScriptBridge: NSWindowDelegate {
    /// `window.open` from the page: the beat board, drawn by the page into a native window.
    public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        MainActor.assumeIsolated {
            // One board window per script.
            if let boardWindow {
                boardWindow.makeKeyAndOrderFront(nil)
                return nil
            }
            // WebKit's configuration keeps the popup in the page's process, so the page can draw into it.
            let child = WKWebView(frame: .zero, configuration: configuration)
            child.uiDelegate = self
            child.allowsMagnification = false
            let width = CGFloat(windowFeatures.width?.doubleValue ?? 900)
            let height = CGFloat(windowFeatures.height?.doubleValue ?? 700)
            let window = BoardWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
                                     styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                     backing: .buffered, defer: false)
            window.bridge = self
            window.isReleasedWhenClosed = false
            window.tabbingMode = .disallowed
            window.minSize = NSSize(width: 480, height: 360)
            window.contentView = child
            window.title = "\(documentTitle) — Beat Board"
            window.delegate = self
            window.appearance = Self.appearance(for: theme)
            // Beside the script window the first time; where the writer left it after that.
            if !window.setFrameUsingName("PicaBeatBoard") {
                if let main = webView.window {
                    let origin = NSPoint(x: main.frame.maxX - width - 40, y: main.frame.maxY - height - 80)
                    window.setFrameOrigin(origin)
                } else {
                    window.center()
                }
            }
            boardTitleObservation = child.observe(\.title, options: [.new]) { [weak window] view, _ in
                DispatchQueue.main.async {
                    if let title = view.title, !title.isEmpty { window?.title = title }
                }
            }
            boardWindow = window
            window.makeKeyAndOrderFront(nil)
            return child
        }
    }

    /// The page closed the board's window (`window.close()`), for instance to show the board in the script window again.
    public func webViewDidClose(_ webView: WKWebView) {
        MainActor.assumeIsolated {
            if let boardWindow, boardWindow.contentView === webView { boardWindow.close() }
        }
    }

    public func windowWillClose(_ notification: Notification) {
        MainActor.assumeIsolated {
            guard let window = notification.object as? BoardWindow, window === boardWindow else { return }
            window.saveFrame(usingName: "PicaBeatBoard")
            boardTitleObservation = nil
            boardWindow = nil
            window.contentView = nil
            // Tell the page, so the board is drawn in the script window again.
            call("window.__screenplay && window.__screenplay.boardClosed && window.__screenplay.boardClosed()")
        }
    }
}

// MARK: - Page dialogs and file choosers

extension ScriptBridge: WKUIDelegate {
    /// `alert()` and `confirm()` from the page would otherwise be swallowed (confirm answering "no").
    public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
        completionHandler()
    }

    public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    /// `<input type="file">` in the page (a treatment for the Writers' Room) opens a standard panel.
    public func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        let finish: (NSApplication.ModalResponse) -> Void = { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
        if let window = webView.window {
            panel.beginSheetModal(for: window, completionHandler: finish)
        } else {
            panel.begin(completionHandler: finish)
        }
    }
}
