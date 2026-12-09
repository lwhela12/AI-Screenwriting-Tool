# Releasing Pica for macOS

`build-app.sh` remains the development build: it creates an ad-hoc signed app.
Use `release-app.sh` for a Developer ID release. Preparing or submitting a new
release rebuilds from the current checkout and creates a new directory under
the gitignored `mac/.build/releases/`. The `--finish` command resumes an
existing submission without rebuilding or uploading again. The workflow never
installs into `/Applications` or overwrites a previous release.

## One-time Apple setup

Install a current **Developer ID Application** certificate with its private key
in the login keychain. Confirm the exact identity before releasing:

```bash
security find-identity -v -p codesigning
```

Create a named notary credential profile interactively. This stores the
credential in the Keychain; do not put Apple credentials in a shell history,
repository file, or CI log:

```bash
xcrun notarytool store-credentials pica-notary
```

The prompts request the Apple ID, Team ID, and app-specific password. See
`xcrun notarytool store-credentials --help` for Apple-supported alternatives
such as App Store Connect API keys.

Install the GitHub CLI and sign in once, so a release can be published:

```bash
gh auth login
```

### Sparkle update key

Installed copies of Pica update themselves with
[Sparkle](https://sparkle-project.org). Each update is signed with an EdDSA key
that lives in your login keychain; the app carries the matching public key and
refuses any update it cannot verify. Create the key once, after the first
build has downloaded Sparkle:

```bash
./build-app.sh
./.build/SourcePackages/artifacts/sparkle/Sparkle/bin/generate_keys
```

It prints a public key. Paste it into `project.yml` as `SPARKLE_PUBLIC_ED_KEY`
and commit that change; release-app.sh refuses to release until it is set.
Back up the private key somewhere safe, outside the repository:

```bash
./.build/SourcePackages/artifacts/sparkle/Sparkle/bin/generate_keys -x ~/pica-sparkle-private-key
```

If the private key is lost, copies already installed can no longer update and
testers must download Pica again by hand.

## Shipping an update

From a clean, pushed `main`, one command builds, signs, notarizes, verifies and
publishes:

```bash
npm run app:release -- --release --version 0.2.0 \
  --identity "Developer ID Application: Your Name (TEAMID)" --notary-profile pica-notary \
  --and-publish --notes path/to/notes.md
```

`--version` is the version testers see and must be new each time; the build
number is the commit count, so every release from `main` is newer than the one
before. Publishing creates the GitHub release `v0.2.0` with `Pica.dmg` and
`appcast.xml` attached. Installed copies look for that appcast on the latest
release, find the newer build, and offer it (Pica > Check for Updates… checks
at once). `--notes` is optional; without it the notes say only the version.

Share this link with testers; it always downloads the newest release:

```
https://github.com/lwhela12/AI-Screenwriting-Tool/releases/latest/download/Pica.dmg
```

A verified release that was not published yet can be published later:

```bash
npm run app:release -- --publish mac/.build/releases/Pica-... --notes path/to/notes.md
```

Publishing refuses previews, unverified releases, builds made from uncommitted
changes, commits not yet on GitHub, and a version that already has a release.

## Commands

Create a local-review artifact only:

```bash
npm run app:release:prepare
```

This DMG is intentionally labeled **UNNOTARIZED PREVIEW** and must not be used
for public distribution.

Build, sign, notarize, staple, and verify a release:

```bash
npm run app:release -- --release --version 0.2.0 --identity "Developer ID Application: Your Name (TEAMID)" --notary-profile pica-notary
```

The workflow checks both `x86_64` and `arm64` in the app executable, signs
Sparkle's helpers inside out, applies the hardened runtime and secure timestamps, verifies code signatures, creates a
DMG containing `Pica.app` and an `Applications` shortcut, then submits it to
Apple. It marks the release verified only after Apple reports `Accepted`, the
ticket staples and validates, and Gatekeeper assesses both the DMG and staged
app.

For a long pending job, submit once and finish later without a second upload:

```bash
npm run app:release -- --submit --version 0.2.0 --identity "Developer ID Application: Your Name (TEAMID)" --notary-profile pica-notary
npm run app:release -- --finish mac/.build/releases/Pica-... --notary-profile pica-notary
```

`notary-submission-id.txt`, Apple JSON responses and log, `provenance.txt`, and
`SHA256SUMS.txt` stay beside the DMG. If notarization is rejected, inspect the
saved response and log. The normal release wait is bounded to five minutes;
finish a still-pending submission later from the repository root with the
same root-relative path. The script verifies the saved SHA-256 receipt before
it queries or staples a resumed submission.

To retrieve a log manually:

```bash
xcrun notarytool log "$(cat mac/.build/releases/Pica-.../notary-submission-id.txt)" --keychain-profile pica-notary
```

## Connecting the AI service

Deploy and verify the service following [`service/README.md`](../service/README.md)
before enabling subscriptions in a customer build. Set the public HTTPS service
origin when building; it is public configuration, never an API key:

```bash
PICA_SERVICE_URL=https://api.example.com npm run app
PICA_SERVICE_URL=https://api.example.com npm run app:release -- --release --version 0.2.0 --identity "Developer ID Application: Your Name (TEAMID)" --notary-profile pica-notary --and-publish
```

Replace the example origin with the verified Pica service. The value is embedded
as `PicaServiceURL` in the app's Info.plist. Credentials, paths, query strings,
fragments, and non-HTTPS origins are rejected. When it is unset, the app does not
offer subscription signup; existing Gemini-key and on-device features still work.
The service origin is bound to saved credentials, preventing a build pointed at a
different service from reusing another service's tokens.

For a Debug build only, `PICA_AI_SERVICE_URL=http://127.0.0.1:8080` can be supplied
when launching the executable for local development. The Release build ignores
that environment override. To set a public endpoint with a direct `xcodebuild`
invocation, pass `PICA_SERVICE_URL=https://api.example.com` as a build setting.

Before publishing, test an email-code login, a Stripe **test-mode** checkout,
account refresh after payment, one Gemini response, exhausted allowance, sign-out,
and reopening the app. Verify that cancellation still permits local editing and
exporting, and that changing AI funding sources prompts for fresh document
consent. Run the live-provider checks with a synthetic script. These checks are
separate from notarization and from the offline unit/integration test suite.

For the invite-only Beta release, deploy the service with `BETA_PRO_MODE=true`,
`TRIAL_CREDITS=10000`, and `TEST_ACCOUNT_EMAILS` set to the comma-separated
tester allowlist (omit `STRIPE_*` keys so billing remains disabled). Verify an
invited email-code login, confirm the Mac UI shows **Pica Beta (Pro access)**
with 10,000 free credits and no credit card prompt, verify a non-allowlisted
email is rejected, test one Room response and one Stop/Cancel mid-stream, and
confirm signing out still permits local editing and exporting.

For the Plus/Pro release, also verify the card-free 1,000-credit trial, its
30-day expiry and exhausted state, Plus/Pro checkout amounts and exact 30-day
intervals, and paid renewal without a calendar-month reset. Check that a credit
pack appears only after confirmed payment, is not granted twice on webhook
replay, survives renewal/cancellation, and is adjusted on refund. Check plan
changes against a paid invoice before granting additional credits. Verify both
the included allowance and purchased balance in the Mac UI, including an account
whose subscription has ended but still has purchased credits. Test legacy
account responses before replacing the currently deployed service.

## First-install verification

On a clean or separate macOS account, download the final DMG, open it, drag
Pica to Applications, and launch it normally. Confirm Gatekeeper presents no
unidentified-developer warning, the welcome screen appears, and a new script
can be created and reopened. Keep this manual check separate from the local
signature and Gatekeeper assessment performed by the script.
