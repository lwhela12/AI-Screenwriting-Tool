# Pica

Pica is a screenwriting app for the Mac: Courier 12 on a US Letter page, and nothing leaves the machine. A pica is twelve points, and Courier 12 on a typewriter is pica type, ten characters to the inch; the app is named for the page it reproduces. It provides screenplay formatting that matches **Final Draft** line for line, planning tools such as a beat board and outline editor, and AI help that breaks the story with you but never writes a line of the script.

## Structure

- **client** – the editor and every feature (React, ProseMirror, the pagination engine, importers and exporters). Runs in a browser for development and inside the Mac app.
- **mac** – the native macOS shell: a document-based SwiftUI app hosting the editor in a web view. Scripts are files on disk.

There is no server: the app owns files, and the browser build keeps scripts in the browser's own storage while developing.

## Features

- **The page is the page** – Real Courier on a US Letter sheet with Final Draft's margins; page breaks, (MORE) and (CONT'D) come from a pagination engine that matches Final Draft line for line.
- **Final Draft keystrokes** – Enter, Tab and ⌘1–8 move between elements the way Final Draft does; SmartType completes names, locations and times.
- **Scenes, outline and beat board** – A scene sidebar and inspector (synopsis, cast, structure label, colour), index cards in act lanes, and a freeform beat board whose cards can become scenes.
- **Reports** – Character, scene and dialogue statistics, and a who-is-in-which-scene matrix, all live, with CSV export.
- **Import and export** – Opens Final Draft `.fdx`, Fountain, PDF and plain text; exports PDF, `.fdx`, Fountain and text.
- **Find and replace, focus mode, three themes** – Paper, Sepia and Midnight (dark page under the dark theme).
- **On this Mac, drafting help** – With Apple Intelligence on, the app drafts scene synopses on the Mac's own model, one scene at a time or for every scene that has none. Nothing leaves the machine.
- **Writers' Room** – Break the story with a model that has read the script, the outline and the beat board. It talks first: where the story is going, the arc, what is thin. When you are ready, Lay out the beats puts the story on the beat board as cards (each with the scenes that carry it, and gaps the script does not have yet marked), and the board opens beside the chat so you can move cards while you talk; the room reads your arrangement and edits its own cards by label, never deleting one. Break into scenes then turns the beats into scene proposals for the outline. It knows the page count, where each scene starts and how long it runs, and where every page falls in the text, and a Format menu (feature, hour drama, half-hour comedy, limited series, short) tells it what shape and length to think in. It talks in your terms and proposes beats (or scenes, when asked) as cards; keep the ones you want, send them to the beat board or straight into the outline as scene headings with synopses, and write the scenes yourself. It never writes a line of the script. Modes: break the story, ask me questions, alternatives, pressure test. Bring a treatment (paste it, or import a Word document, PDF, plain text, Markdown or Fountain) and a fifth mode, plot the treatment, breaks it into scenes in order with headings and synopses at the density of a finished feature (fifteen or so a turn, picking up wherever the outline already reaches); send the ones you keep to the outline. Conversations are listed down the left, each named and summarised by a model (on this Mac when Apple Intelligence is on, otherwise Gemini) so you can pick one up again; they, the treatment and the format are saved in the script file.
- **Continuity report** – Reports > Continuity has a cloud model (Google Gemini, bring your own key) read the whole script and list what it establishes about each character and where the script contradicts itself, with the lines in question linked to their scenes. The key lives in the macOS Keychain; a script is sent only when you ask and only after you confirm, once per script.

## Drafts in the Mac app

Use **Create New Draft** beside the draft dropdown to copy the selected draft and begin working in the copy. Existing scripts start as **Draft 1**; new copies receive the next available draft number. **Rename** gives a draft a meaningful name such as “Alternate ending.” Names must be nonempty and unique within the workspace.

Every draft is independently editable and contains its screenplay, title page, scene synopses and structure labels, beat board, and Writers’ Room conversations and treatment. Switching drafts captures the latest edits first and updates the native document immediately. Undo starts fresh when switching drafts, so it cannot undo another draft’s work; returning to a draft restores its saved content. Model responses from a view you have left cannot update another draft.

All drafts and the selected draft are saved in the same local **.pica** workspace and restored when you reopen it. Exports contain only the selected draft, with its draft name in the suggested filename; the screenplay title page is unchanged. Multi-draft comparison and deletion are not included yet.

Workspaces saved by this version use format version 2. Older single-draft files still open; older Pica builds reject version 2 rather than accidentally discard drafts. Use FDX, Fountain, or PDF export to share a selected draft with another application.

## Editor Keystrokes

The script editor follows Final Draft's typing model. The document is a flat list of elements; every command acts on the element under the cursor.

| Key | Behaviour |
|---|---|
| **Enter** at end of element | Scene Heading → Action, Action → Action, Character → Dialogue, Parenthetical → Dialogue, Dialogue → Action, Transition → Scene Heading |
| **Enter** mid-element | Splits the element; both halves keep their type |
| **Enter** on an empty element | Opens the element menu (arrows, digits 1–7, or click) |
| **Tab** | Scene Heading: adds ` - ` for the time, then moves to Action. Action → Character, Character → Parenthetical, Parenthetical → Dialogue, Dialogue → Parenthetical, Transition → Scene Heading. An empty element is converted in place instead of creating a new one |
| **Shift-Tab** | Cycles the current element to the previous type |
| **Backspace** at start of element | Removes an empty element, or joins the text onto the previous element |
| **⌘1 – ⌘8** (Ctrl on Windows) | Scene Heading, Action, Character, Parenthetical, Dialogue, Transition, Shot, Centered |
| **⌘⇧D** | Dual dialogue: prints the speech under the cursor beside the one before it (press again to separate) |
| **⌘F** | Find and replace (Enter/⌘G next, Shift-Enter/⇧⌘G previous, Esc closes; match case and whole word options; replacing inside a heading or cue keeps it capitalised) |
| **⌘S** | Save (autosave also runs three seconds after you stop typing) |

Auto-formatting only touches what you just typed: scene headings, character names and transitions are upper-cased as you type; `int.`/`ext.` at the start of an action line becomes a scene heading; a line ending in `TO:` becomes a transition; `> text <` becomes centered text; `(` in an empty dialogue element starts a parenthetical. SmartType suggests known characters, locations, times and transitions (Tab or Enter accepts, Escape dismisses).

Pagination reproduces Final Draft's screenplay template: 54 lines of 12pt Courier per page inside 1 inch margins (7pt character advance, 61 characters of action), two blank lines before scene headings, splits only after a complete sentence with the remainder re-wrapped, `(MORE)` and the `(CONT'D)` cue printed in the page margins as Final Draft does, at least two rows of a speech kept with its cue, dialogue that crosses a page gets `(MORE)` and a `NAME (CONT'D)` cue, scene headings and character cues are never stranded at the bottom of a page, action never leaves a single line behind, and transitions stay with what precedes them. The same engine drives the on-screen page gaps, the page counter, and the PDF export, so they always agree.

The **Scenes** panel beside the script lists every scene with its page and length. The highlight follows the cursor and the list scrolls to keep it in view. Click a scene to jump to it, drag to reorder scenes (the pages move with them). The synopsis is written in the inspector on the right (or drafted on-device), is stored with the scene, exports to Final Draft, and shows under the heading here.

The **Outline** tab shows the same scenes as index cards: heading, synopsis, cast, page and length, a colour, and structure labels (Act One, Midpoint…) between cards. Drag a card to reorder the script, add or delete scenes, and open any scene in the editor. The **Beat Board** is a freeform canvas of ideas: double-click to add a beat, use the visible **Drag to move** handle (or arrow keys while it is focused) to arrange cards, and send a beat into the script as a new scene with the beat's text as its synopsis. Scene links collapse into a summary; expand one to jump to its scenes. **Tidy board** arranges cards into rows using their measured heights and the available width, without changing their text. Existing layouts stay in place until you move or tidy them.

In the Writers' Room, choose **Sequence overview**, **Detailed dramatic turns** (the default), or **Scene by scene** before laying out beats. There is no beat-count target or per-reply card quota. **Analyze existing script** grounds cards in the supplied screenplay; **Develop the story** allows proposed additions, marked as not yet in the script. These choices are saved with the workspace. Model response limits still apply: an unfinished block is not applied and is reported, and a complete partial response should explain its remaining scope so you can ask the room to continue. Existing cards are retained when you request finer detail.

The title page is the first sheet above the script; click any field to edit it. When a character speaks again after only action, the cue gets an automatic `(CONT'D)`, computed from the script so it stays right as you edit. Typing `(` in a character cue offers the standard extensions (V.O., O.S., …).

The **Reports** tab gives a character report (scenes, speeches, words, share of dialogue, first and last scene), a scene report (page, length, INT/EXT, time, cast), a who-is-in-which-scene matrix, and dialogue statistics, with CSV download.

Scripts can be imported from the project screen (**Import script…**): Final Draft `.fdx`, Fountain `.fountain`, PDF, or plain text. PDF import reads the text layer and recovers elements from their indents, rejoining speeches split across pages; check cues and headings after importing a PDF from an unusual template. Final Draft files Scene numbers, synopses, dual dialogue, centered text, page breaks, bold/italic/underline and the title page are preserved, and the FDX export writes them back. Fountain import understands sections (structure labels), synopses, scene numbers, forced elements, dual dialogue and emphasis, and Fountain export writes them all.

Run the editor tests with `cd client && npm test`. Native file-safety tests run with `cd mac && xcodegen generate && xcodebuild -project Pica.xcodeproj -scheme Pica -destination 'platform=macOS' test CODE_SIGN_IDENTITY="-"`.

## macOS App

Pica opens to a branded welcome window with **New Script**, **Open Script…** and recent scripts. Saved `.pica` workspaces appear before imported sources, with location and last-opened time where available. Reopen it with **File > Welcome to Pica** (⇧⌘0). Existing document sessions restore normally; opening a document directly goes to the editor. **Clear List** removes recent-file references, never the files themselves.

The native Mac app lives in `mac/`: a SwiftUI document-based shell around the same web editor, built with XcodeGen and Xcode. Scripts are saved as `.pica` workspaces containing the screenplay, title page, beat board and Writers’ Room conversations. Opening Final Draft `.fdx`, Fountain, PDF or plain text creates an unsaved Pica workspace and leaves the source file unchanged. Save it as `.pica` to keep working; use **File > Export > Final Draft (.fdx)** to create a genuine Final Draft XML copy. FDX export includes the screenplay and supported formatting, not Pica’s beat board or Writers’ Room conversation.

Legacy `.screenplay` documents and Pica JSON previously saved with an `.fdx` extension still open with their workspace data intact. Pica offers to save a correctly named `.pica` copy, preserving the original. Native JSON is never written through an FDX save path.

```bash
cd mac
./build-app.sh              # builds client/ and Pica.app into mac/.build
./build-app.sh --install    # also copies it to /Applications
./build-app.sh --check path/to/script.fdx   # verifies WebKit wraps every line exactly as the pagination engine does
```

For a Developer ID signed and notarized distribution DMG, follow
[the macOS release guide](mac/RELEASING.md). Released copies update themselves
through Sparkle from the appcast on the latest GitHub release (Pica > Check for
Updates…); development builds never check. `npm run app:release:prepare`
creates a clearly labeled local-review preview; `npm run app:release -- --release --identity ... --notary-profile ...`
creates a release only after notarization and Gatekeeper verification.

Settings (⌘,) holds the Gemini key and model: paste a key from Google AI Studio and pick a model from the menu of recent ones (Gemini 3.8 Flash by default). Check connection replaces the menu with the models your key can actually use. Views switch from the View menu or with ⌥⌘1–5. The on-device drafting features need macOS 26 with Apple Intelligence turned on; the app runs on macOS 15 and later without them. For development, `SCREENWRITER_DEBUG_JS='…'` in the environment runs a script in the page once the document has loaded.

## Quick Start

### Pica Plus and Pica Pro

The planned hosted setup uses Cloud Run for the API, Supabase for PostgreSQL and email-code sign-in, Resend for authentication emails through Supabase custom SMTP, Stripe for subscriptions, and Gemini for AI.

The optional managed AI service lives in [`service/`](service/README.md). It provides
email-code accounts, Stripe checkout and subscription management, and a metered
Gemini proxy. Google credentials stay on the server. The Mac app keeps each Pica
session in Keychain and offers a separate choice between a Pica subscription and
the writer's own Gemini key; it never silently changes billing sources.

This integration requires configured email delivery, database, billing, and Gemini
credentials before it can serve customers. Local checks use fixtures, not real
payments or manuscripts. A release without `PICA_SERVICE_URL` keeps the existing
bring-your-own-key experience. See [AI service setup](service/README.md) and
[Mac release configuration](mac/RELEASING.md#connecting-the-ai-service).

Pica Plus and Pica Pro offer the same smart features with different usage
allowances. The intended offers are Plus at $10 per 30 days with 4,000 credits,
and Pro at $20 per 30 days with 10,000 credits. A verified new account receives a
card-free, 30-day trial with 1,000 credits. One-time credit packs are separate
from the subscription allowance. These offers require the corresponding backend
and Stripe configuration; the currently deployed test service is recorded in
[`service/DEPLOYMENT_STATUS.md`](service/DEPLOYMENT_STATUS.md).

Subscription expiry does not restrict local writing, saving, exporting, or
on-device features. Sending a document through Pica's service requires separate
consent from sending it directly to Google with a personal key.

### Development commands

```bash
npm run install:all      # root + client dependencies
npm run dev              # the editor in a browser at http://localhost:3000 (scripts kept in browser storage)
npm test                 # the editor's test suite
npm run app:install      # build the Mac app and put it in /Applications (needs Xcode and XcodeGen)
```

## Contributing

We welcome contributions!  Please read **Agents.md** for guidelines on environment setup, coding standards and the development workflow.  Before starting work, review the open issues and the design document.  For major changes, open a discussion or issue first to ensure it aligns with the project roadmap.

## License

This project is released under the MIT License (or the license specified in `LICENSE`).  See the `LICENSE` file for details.
