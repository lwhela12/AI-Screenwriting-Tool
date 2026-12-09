import Sparkle
import SwiftUI

/// Themes shared with the web editor; one palette drives both sides.
enum AppTheme: String, CaseIterable, Identifiable {
    case paper, sepia, midnight, aurora, nord, rosePine = "rose-pine", dracula, catppuccin, solarized, gruvbox

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .paper: "Paper"
        case .sepia: "Sepia"
        case .midnight: "Midnight"
        case .aurora: "Aurora"
        case .nord: "Nord"
        case .rosePine: "Rose Pine"
        case .dracula: "Dracula"
        case .catppuccin: "Catppuccin"
        case .solarized: "Solarized"
        case .gruvbox: "Gruvbox"
        }
    }
}

/// The focused window's bridge, so menu commands can reach its page.
struct FocusedBridgeKey: FocusedValueKey {
    typealias Value = ScriptBridgeBox
}

extension FocusedValues {
    var scriptBridge: ScriptBridgeBox? {
        get { self[FocusedBridgeKey.self] }
        set { self[FocusedBridgeKey.self] = newValue }
    }
}

@main
struct ScreenwriterApp: App {
    @AppStorage("theme") private var theme = AppTheme.paper.rawValue
    @FocusedValue(\.scriptBridge) private var focusedBridge
    private let updaterController = Updates.makeController()

    /// The focused script window's bridge, or the one behind a focused beat board window.
    private var activeBridge: ScriptBridge? {
        BoardWindow.keyBridge ?? focusedBridge?.bridge
    }

    init() {
        // One script per window; the system tab bar (View > Show Tab Bar) only confuses.
        NSWindow.allowsAutomaticWindowTabbing = false
        // Opening the local editor must not read credentials or show Keychain prompts.
        // Account settings and explicitly requested smart features refresh on demand.
    }

    var body: some Scene {
        DocumentGroup(newDocument: ScriptDocument()) { configuration in
            ScriptWindow(document: configuration.$document, fileURL: configuration.fileURL, theme: theme)
                .frame(minWidth: 1000, minHeight: 640)
        }
        .defaultSize(width: 1440, height: 900)
        .defaultLaunchBehavior(.suppressed)
        .commands { WelcomeCommands() }
        .commands {
            CommandGroup(after: .appInfo) {
                CheckForUpdatesButton(updater: updaterController.updater)
            }
            CommandGroup(after: .help) {
                Button("Send Beta Feedback…") { BetaFeedback.open() }
            }
        }
        .commands {
            // The web view would otherwise answer ⌘Z with WebKit's own undo, not the script's.
            CommandGroup(replacing: .undoRedo) {
                Button("Undo") { activeBridge?.undo() }
                    .keyboardShortcut("z", modifiers: .command)
                Button("Redo") { activeBridge?.redo() }
                    .keyboardShortcut("z", modifiers: [.command, .shift])
            }
            CommandGroup(after: .saveItem) {
                Menu("Export") {
                    Button("PDF…") { activeBridge?.exportAs("pdf") }
                    Button("Final Draft (.fdx)…") { activeBridge?.exportAs("fdx") }
                    Button("Fountain…") { activeBridge?.exportAs("fountain") }
                    Button("Plain Text…") { activeBridge?.exportAs("txt") }
                }
                .disabled(focusedBridge?.bridge == nil)
            }
            // Into the system View menu, above its toolbar and full-screen items.
            CommandGroup(before: .toolbar) {
                Button("Script") { activeBridge?.setView("editor") }
                    .keyboardShortcut("1", modifiers: [.command, .option])
                Button("Outline") { activeBridge?.setView("outline") }
                    .keyboardShortcut("2", modifiers: [.command, .option])
                Button("Beat Board") { activeBridge?.setView("board") }
                    .keyboardShortcut("3", modifiers: [.command, .option])
                Button("Writers' Room") { activeBridge?.setView("room") }
                    .keyboardShortcut("4", modifiers: [.command, .option])
                Button("Reports") { activeBridge?.setView("reports") }
                    .keyboardShortcut("5", modifiers: [.command, .option])
                Button("Beat Board in Separate Window") { activeBridge?.toggleBoardWindow() }
                    .keyboardShortcut("b", modifiers: [.command, .option])
                    .disabled(focusedBridge?.bridge == nil)
                Divider()
                Button("Focus Mode") { activeBridge?.toggleFocus() }
                    .keyboardShortcut("f", modifiers: [.command, .shift])
                    .disabled(focusedBridge?.bridge == nil)
                Divider()
                Picker("Theme", selection: $theme) {
                    ForEach(AppTheme.allCases) { t in
                        Text(t.displayName).tag(t.rawValue)
                    }
                }
                Divider()
            }
        }
        // Foreign files are opened by a read-only scene, then copied into a new
        // native document. They are never attached to an editable workspace.
        DocumentGroup(viewing: ScriptImportDocument.self) { configuration in
            ImportWorkspace(document: configuration.document.workspace, sourceURL: configuration.fileURL)
        }
        .defaultSize(width: 460, height: 160)
        .defaultLaunchBehavior(.suppressed)
        Window("Welcome to Pica", id: "welcome") {
            WelcomeView()
        }
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentSize)
        .defaultPosition(.center)
        .defaultLaunchBehavior(.presented)
        .restorationBehavior(.disabled)
        Settings {
            AISettingsView()
        }
    }
}

private struct ImportWorkspace: View {
    let document: ScriptDocument
    let sourceURL: URL?
    @Environment(\.newDocument) private var newDocument
    @Environment(\.dismissWindow) private var dismissWindow
    @State private var imported = false

    var body: some View {
        ProgressView("Opening Pica workspace…")
            .padding(32)
            .task {
                guard !imported else { return }
                imported = true
                if let sourceURL { RecentScripts.shared.record(sourceURL) }
                var workspace = document
                workspace.importedTitle = sourceURL?.deletingPathExtension().lastPathComponent ?? document.importedTitle
                let importedWorkspace = workspace
                newDocument(importedWorkspace)
                dismissWindow()
            }
    }
}

/// One document window: the web editor bound to the document on disk.
private struct ScriptWindow: View {
    @Binding var document: ScriptDocument
    let fileURL: URL?
    let theme: String
    @StateObject private var bridgeBox = ScriptBridgeBox()
    @Environment(\.openSettings) private var openSettings
    @Environment(\.dismissWindow) private var dismissWindow

    private var title: String {
        fileURL?.deletingPathExtension().lastPathComponent ?? document.importedTitle ?? "Untitled"
    }

    var body: some View {
        VStack(spacing: 0) {
            if fileURL == nil && (document.recoveredWorkspace || document.importedTitle != nil) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(document.recoveredWorkspace ? "Save this workspace as a Pica document" : "Save your Pica workspace")
                            .font(.headline)
                        Text(document.recoveredWorkspace
                             ? "This file contains Pica workspace data. Save a .pica copy to keep your script, beat board and Writers’ Room. The original file stays unchanged."
                             : "A .pica document keeps your script, beat board and Writers’ Room together. Imported files stay unchanged. Export a Final Draft copy whenever you need one.")
                            .font(.callout)
                    }
                    Spacer()
                    Button("Save as Pica…") {
                        NSApp.sendAction(#selector(NSDocument.save(_:)), to: nil, from: nil)
                    }
                }
                .padding()
                Divider()
            }
            ScriptWebView(
                load: ScriptLoad(document: document, title: title),
                theme: theme,
                documentKey: fileURL?.path ?? document.sessionKey,
                bridgeBox: bridgeBox,
                onChanged: { text in
                    // The page hands back the whole serialized document on every change.
                    document.text = text
                    document.format = "screenplay"
                },
                onSave: {
                    NSApp.sendAction(#selector(NSDocument.save(_:)), to: nil, from: nil)
                },
                onOpenSettings: {
                    NSApp.activate(ignoringOtherApps: true)
                    openSettings()
                }
            )
            .ignoresSafeArea()
        }
        .focusedSceneValue(\.scriptBridge, bridgeBox)
        .onAppear {
            dismissWindow(id: "welcome")
            if let fileURL { RecentScripts.shared.record(fileURL) }
        }
        .onChange(of: fileURL) { _, url in
            if let url { RecentScripts.shared.record(url) }
        }
    }
}
