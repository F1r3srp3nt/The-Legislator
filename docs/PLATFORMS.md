# The Legislator ★ — Platforms

*a Hakmi Capital Group production*

The Legislator ships as five clients over **one** compliance engine:

- the web dashboard
- a macOS app and a Windows app
- an iOS app and an Android app

None of the native apps contains its own compliance engine. Each app is a shell around one shared
client UI. Evaluation, rule packs, evidence, findings and audit history stay on the Legislator
server. Scans are performed by **runners** that use the same versioned job contracts.

## ADR-002 — Cross-platform architecture

**Context.** The product requirements are installable macOS, Windows, iOS and Android apps. The
web dashboard also stays. The existing implementation is TypeScript throughout:
- a pure evaluation core (`src/core`)
- a `node:http` API with RBAC and organization isolation (`src/server`)
- a dependency-free TypeScript SPA (`src/web`)
- inspectors that run on Node (`src/scanner`, `src/connectors`)

The requirement is to avoid four separate compliance engines.

**Decision.**

| Layer | Choice | Reason |
|---|---|---|
| Shared client UI | `src/client/ui.ts`: the existing SPA, refactored to run behind a `Platform` adapter (`src/client/platform.ts`) | One UI and one set of screens for every client. Platform differences are limited to transport, credential storage, folder access, the local runner and report sharing. |
| Desktop (macOS, Windows) | **Electron 45**, packaged with electron-builder | The runner and inspectors are Node code. Electron runs them unchanged in the main process, so a desktop computer can be a real scanning runner. It also provides native folder dialogs and OS keystores through `safeStorage`. |
| Mobile (iOS, Android) | **Capacitor 9** (WKWebView / Android WebView) | Wraps the same UI bundle in genuine native projects (`ios/`, `android/`). Plugins provide native HTTP, Keychain/Keystore storage and the share sheet. |
| Scanning | Runners: the server's embedded runner, the standalone CLI runner (`legislator runner`) and the desktop app's runner | One implementation (`src/runner/remote.ts` with the shared inspectors). Runners speak `legislator.runner-job/v1` and `legislator.runner-result/v1`. The server evaluates submitted inputs with the assessment's pinned rules. |
| Evaluation | Server only (`src/core` through `src/server`) | Runners send redacted inspection inputs, never verdicts. The same rule versions, evidence model and audit trail apply whichever runner scanned. |

**Rejected options.**

- **Native Swift/SwiftUI and Kotlin apps (plus a separate Windows app).**
  - Three or four UI codebases to keep consistent with legal-review semantics.
  - The inspectors would need reimplementing in a second language, or would be lost on desktop.
- **Tauri for desktop.**
  - The runner would need a Node sidecar binary per OS; Electron runs it directly.
  - The WebView differs across platforms (WebView2, WKWebView, WebKitGTK).
- **React Native / Flutter.**
  - A UI rewrite with no gain for an evidence-heavy, form-and-table interface.
  - Still no in-process Node runner on desktop.
- **Running scans on phones.** Rejected deliberately; see "Mobile restrictions" below.

**Consequences.**

- Every screen fix lands on all five clients.
- Desktop downloads are larger (they bundle Chromium).
- The mobile apps depend on the system WebView and on three Capacitor plugins.
- Server-side permission checks are the only authority; client UIs merely hide controls a role
  cannot use.

```
 Web dashboard        Desktop app (macOS/Windows)            Mobile app (iOS/Android)
 src/web/main.ts      src/desktop/{main,preload,renderer}.ts src/mobile/main.ts
 sessionStorage       safeStorage: Keychain / DPAPI          Keychain / Keystore plugin
 fetch (same origin)  IPC → main process → HTTPS             CapacitorHttp (native HTTP)
        \                       |                                    /
         └──────────── shared UI: src/client/ui.ts ─────────────────┘
                                 |  /api/v1 (versioned JSON API, RBAC, org isolation)
                     ┌───────────▼────────────────────────────────┐
                     │ Legislator server: rules, evaluation,      │
                     │ evidence, findings, audit log, job queue   │
                     └───────────▲────────────────▲───────────────┘
              runner-job/v1 ↓    │ runner-result/v1│ (redacted inputs)
        ┌─────────────────┐ ┌────┴────────────┐ ┌─┴────────────────────┐
        │ embedded runner │ │ standalone CLI  │ │ desktop app runner   │
        │ (in the server) │ │ runner (server, │ │ (user-picked folders │
        │                 │ │ CI machine)     │ │ only)                │
        └─────────────────┘ └─────────────────┘ └──────────────────────┘
```

## Capability model

| Capability | Web | macOS / Windows | iOS / Android |
|---|---|---|---|
| Product setup, inventory, applicability questions | ✓ | ✓ | ✓ |
| Request an assessment on a chosen runner | ✓ | ✓ | ✓ (server or desktop runners only) |
| Monitor jobs and progress | ✓ | ✓ | ✓ (polls while open; the job continues on the runner when the app is closed) |
| Review findings and redacted evidence | ✓ | ✓ | ✓ |
| Triage, human review tasks | ✓ (by role) | ✓ (by role) | ✓ (by role) |
| Legal review (`legal_reviewer` only) | ✓ | ✓ | ✓ |
| Report export / sharing | download | native save dialog | native share sheet |
| Select local repositories and permitted folders | — | ✓ native folder dialog | — |
| Run supported local checks (repository inspection) | — | ✓ desktop runner | — |
| Be a runner (accept jobs from other clients) | — | ✓ while the app is open | — |
| Register and revoke standalone runners | ✓ (`runner:manage`) | ✓ | ✓ |
| Release gate, rule-change review, audit log | ✓ | ✓ | ✓ |
| Credential storage | tab-scoped `sessionStorage` | Keychain (macOS) / DPAPI (Windows) through `safeStorage`; memory only if no keystore | iOS Keychain / Android Keystore-backed storage |

"By role" means the server enforces the permission. The UI hides controls only as a convenience.
Tests cover API refusals in `test/server.test.ts` and `test/runner.test.ts`.

### Mobile restrictions (stated honestly)

- iOS suspends background apps within seconds. Android restricts background work (Doze, app
  standby, foreground-service rules). A phone cannot reliably run multi-minute crawls or
  continuous monitoring, and it has no access to source repositories.
- The mobile apps therefore **never scan**. They request scans from the embedded server runner or
  a registered desktop or standalone runner. Assessment setup on mobile says so, and so does the
  runners page.
- Progress is polled while the app is in the foreground. Push notifications for completed jobs
  are **not implemented**. They would need APNs/FCM credentials that do not exist yet.
- Heavy scans and continuous monitoring belong on the server runner, or on a standalone runner
  started with `legislator runner` on a server or CI machine. A desktop app runner works only
  while the app is open and the computer is awake.

### Runner and environment on every assessment

Each assessment records two things:

- the **requested runner** (`runnerTarget`)
- the runner that **actually performed** it (`runner`: name, kind, platform/arch, version, label)

It also records its environment and build. All clients, the JSON report (`legislator.report/v1`)
and the HTML report show these.

## Security per platform

| Control | Web | Desktop | Mobile |
|---|---|---|---|
| Credential storage | `sessionStorage` (cleared when the tab closes) | Electron `safeStorage`; memory only if no OS keystore | `capacitor-secure-storage-plugin` (Keychain / Android Keystore) |
| Token exposure to UI code | page script holds the token | **never**: the main process attaches it; the renderer only calls `api:request` over IPC | WebView script calls the native HTTP plugin; the token lives in the native secure store and in memory |
| Transport | same origin, strict CSP | HTTPS; plain HTTP only to loopback development hosts; redirects refused | native HTTP; HTTPS. Android release builds forbid cleartext; debug builds allow it only to `10.0.2.2`, `localhost` and `127.0.0.1`; iOS Release builds require HTTPS; Debug builds allow plain HTTP to local hosts |
| Renderer hardening | CSP `default-src 'self'` | `contextIsolation`, `sandbox`, no Node integration, CSP with `connect-src 'none'`, navigation and new windows refused (https links open in the system browser), permission requests denied, IPC sender checked against the bundled renderer URL, single instance, Electron fuses (`runAsNode`, `NODE_OPTIONS` and the inspector off; asar-only loading with integrity check), no developer tools, exits when started with remote debugging | bundled files only; CSP; Android backups disabled |
| Local file access | none | only folders chosen in the native dialog. A drive root or the whole home folder is refused. The runner enforces the list regardless of what the server requests | none |
| Runner identity | — | separate `lgr_` runner token, registered via `POST /runners` (`runner:manage`), stored in `safeStorage`, revocable from any client | — |

Development sign-in is visible as such on every client:
- a banner on the sign-in screen and on every page
- a label in the account panel

The server refuses it in production (`LEGISLATOR_ENV=production`). HCG Identity appears as a
disabled "planned" option until verified contracts exist ([integrations/HCG.md](integrations/HCG.md)).

## Build instructions

The prerequisites are Node.js 22.18+ for the server, web, desktop and tests, and Node.js **24+**
for the Capacitor CLI (mobile). Run `npm ci` first.

### Web dashboard

```bash
npm run build:web
```

```bash
npm start
```

The server serves `dist/web` at `http://127.0.0.1:8787` in development.

### Desktop (macOS, Windows; Linux for development)

Run from source:

```bash
npm run desktop
```

This starts the debuggable QA build, which has its own name and profile.

Package for the current OS, without a developer signature:

```bash
npm run desktop:package
```

There are two packages. The default one is hardened: no debugger, no developer tools. The QA package
(`npm run desktop:package:qa`) is for automated tests only and is never distributed.

Outputs go to `out/desktop/`:
- macOS: `.zip` and `.dmg`, arm64 and x64
- Windows: NSIS installer and `.zip`, x64 and arm64
- Linux: unpacked directory and AppImage

electron-builder builds macOS packages only on macOS and Windows installers only on Windows or
with Wine. CI builds each on its own OS.

Run the end-to-end workflow:
- against a dev build: `npm run build:desktop:qa`, then `npm run e2e:desktop`
- against a packaged build: set `LEGISLATOR_DESKTOP_EXECUTABLE` to the packaged QA binary first
- hardened package: `node e2e/desktop-hardened.ts` with `LEGISLATOR_DESKTOP_EXECUTABLE` set to it

To qualify a real Mac or Windows PC, use `npm run qualify:desktop` ([QUALIFICATION.md](QUALIFICATION.md)).

On Linux without a display, use `xvfb-run -a npm run e2e:desktop`.

### Android

Requirements: JDK 21 and the Android SDK (compileSdk 37).

```bash
npm run mobile:sync
```

```bash
cd android && ./gradlew assembleDebug
```

To test on an emulator, use the `android.yml` CI job, or run locally:

```bash
APK=android/app/build/outputs/apk/debug/app-debug.apk node e2e/android.e2e.ts
```

In the emulator, connect to `http://10.0.2.2:<port>`. Debug builds only.

### iOS

Requirements: macOS with Xcode.

```bash
npm run mobile:sync
```

```bash
xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -configuration Debug -derivedDataPath ios/build CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= build
```

Simulator builds must be at least ad-hoc signed (identity `-`, Xcode's "Sign to Run Locally"; no
certificate or team needed). A build made with `CODE_SIGNING_ALLOWED=NO` has no entitlements: the
Keychain then fails with error -34018 and Web Inspector lists no pages.

Alternatively, open `ios/App/App.xcodeproj` in Xcode. The end-to-end workflow needs Appium 3
with the XCUITest driver and `webdriverio`; the `ios.yml` CI job shows the exact steps. It first
tries to attach to the WebView (Debug test build only) and otherwise drives the same workflow
through the native accessibility tree; the mode used is written to `out/e2e/ios/MODE.txt`.

### Installing the CI builds (testing only; nothing is released)

The CI artifacts are test builds. None is signed for distribution.

- **macOS** and **Windows** (`desktop-package-*`): for developers inspecting a build. They have no
  developer signature, so macOS and Windows warn about them or block them. That is correct for a
  downloaded app without a known publisher. Do not switch those protections off. To try the app, build
  it on the computer itself ([QUALIFICATION.md](QUALIFICATION.md)).
- **Android** (`android-apks`): install `debug/app-debug.apk`, which is signed with the Android
  debug key. Allow installs from unknown sources, or use `adb install app-debug.apk`.
  `release/app-release-unsigned.apk` cannot be installed until it is signed. A phone cannot reach
  `localhost` on your computer: run `adb reverse tcp:8787 tcp:8787` and connect to
  `http://localhost:8787`, or use an HTTPS server.
- **iOS Simulator** (`ios-simulator-app-NOT-FOR-IPHONE`): unzip, then
  `xcrun simctl install booted "App.app"`. This build runs **only in the iOS Simulator** on a Mac.
- **Physical iPhone**: no signed `.ipa` exists. See [QUALIFICATION.md](QUALIFICATION.md#iphone) for
  signing the app with your own Apple team.

### CI

| Workflow | Runner | What it does |
|---|---|---|
| `core.yml` | ubuntu-24.04 | typecheck, build all clients, rule-pack validation, unit/integration tests, demo, layout and accessibility check at five widths |
| `desktop.yml` | macos-latest, windows-latest, ubuntu-24.04 | typecheck and tests on each system; package the hardened and QA builds; run the ten-step workflow **against the packaged QA app**; check that the hardened app starts and refuses debuggers; macOS signature check; Windows installer install, run and uninstall; upload screenshots and the hardened packages as 7–14-day CI artifacts |
| `android.yml` | ubuntu-24.04 (KVM emulator, API 34) | Gradle debug build; E2E workflow on the emulator; unsigned release APK; artifacts |
| `ios.yml` | macos-latest (iOS Simulator) | unsigned device build and ad-hoc signed simulator builds; checks that Release builds do not enable WebView inspection and allow no plain HTTP; install, launch and screenshot; Appium E2E workflow; Release runtime inspection check; artifacts |

No workflow publishes a release.

## Verification status (2026-12-02)

Evidence comes from GitHub Actions runs on this branch. Screenshots are in `docs/screenshots/`,
and each folder's `SOURCE.txt` records the exact tested commit and run. A browser preview or a
passing shared-core test is not counted as evidence for a native app.

**Tested commit: `065c160`** (065c160acc1af256b4a3ee3c13cb8c708139f37a). Later commits change docs and screenshots only. Runs: core 46850616601, desktop 46850616616, android 46850616607, ios 46850616633 (attempt 2; attempt 1 was never picked up by a macOS runner).

| Platform | Source | Compiled | Launched & visually inspected | Vertical workflow tested | Package | Signed | Physical device |
|---|---|---|---|---|---|---|---|
| Web dashboard | ✓ | ✓ (`core.yml`) | ✓ local Chromium (`web-products.png`, `web-runners.png` at 5f63807; phone-width sign-in re-checked at bc8e25b, the last app-code change) | smoke-tested in the web shell (sign-in, products, runners, role gating); the full workflow runs through the same shared UI on desktop and mobile | served by the server | n/a | n/a |
| macOS | ✓ | ✓ arm64 and x64 | ✓ packaged arm64 `.app`, macOS 25.6 CI runner (`desktop-macos/`) | ✓ against the packaged arm64 app, including the local repository scan, with the Keychain in use | ✓ `.dmg` and `.zip`, arm64 and x64 (x64 not launched), CI artifact | ✗ unsigned: no Developer ID, not notarized | ✗ CI virtual machine only |
| Windows | ✓ | ✓ x64 and arm64 | ✓ packaged x64 app, Windows 10.0.26100 CI runner (`desktop-windows/`) | ✓ against the packaged x64 app (`win-unpacked`), including the local scan, with DPAPI in use | ✓ NSIS installer (x64 + arm64) and a `.zip` per architecture, CI artifact; the installer and the arm64 build were not run | ✗ unsigned: no Authenticode certificate | ✗ CI virtual machine only |
| Linux (development) | ✓ | ✓ | ✓ packaged, Xvfb (`desktop-linux/`) | ✓ (memory-only tokens: no keyring on the runner) | ✓ unsigned AppImage | n/a | n/a |
| Android | ✓ | ✓ debug and release (Gradle) | ✓ emulator API 34, Pixel 6 profile (`android/`) | ✓ on the emulator against a local server | ✓ debug APK (debug key) and **unsigned** release APK, CI artifact | ✗ no upload keystore / Play account | ✗ none available |
| iOS | ✓ | ✓ Simulator (Debug and Release, ad-hoc "Sign to Run Locally") and device (Release, **unsigned**) | ✓ iPhone 17 Simulator, iOS 26.5 (`ios/`) | ✓ on the Simulator against a local server, attached through Web Inspector (Debug test build) | Simulator `.app` only, CI artifact. **No `.ipa`** | ✗ no Apple certificate or provisioning profile | ✗ none available |

WebView inspection is limited to debug/test builds, and CI checks this on every run:
- **Android.** The release APK is not debuggable (`aapt2`), while the debug APK is, as a control. The release config does not override `webContentsDebuggingEnabled`.
- **iOS.** The Release bundles do not set `ios.webContentsDebuggingEnabled`, and the Release configuration does not define `DEBUG`. At runtime the Release Simulator build exposes no WEBVIEW context, while the same harness finds one in the Debug test build.

Every check used **local development authentication** (`/dev/login`, seeded `*.hcg.local`
identities) and runner `lgr_` tokens. None exercised real HCG Identity, which is not integrated
pending a verified contract.

iOS history. Runs on 34d62b6 and 61cdd2b failed because CI built the Simulator app with
`CODE_SIGNING_ALLOWED=NO`, so the app had no entitlements:
- Web Inspector listed no pages ("Empty page dictionary received").
- When the native-accessibility fallback tapped Connect, the app reported Keychain error -34018.

Ad-hoc signing the Simulator builds (79b7b36) fixed both. The app source did not change for this.

Not available to this work:
- physical iPhones, iPads and Android devices
- Apple Developer, Google Play and Authenticode signing credentials
- a local macOS or Windows machine; macOS, Windows and iOS results come only from CI runners
- a local Android SDK: `dl.google.com` is not reachable from the development container, which also
  lacks KVM, so Android builds run only in CI

## Release blockers

Done since the first native builds: the desktop inspector and developer tools are off in the default
package, iOS Release builds have no plain-HTTP exception, and development sign-in is confined to
loopback (see [SECURITY.md](SECURITY.md)).

Still blocking a release:

- **HCG Identity.** Production has no sign-in until the owner publishes the issuer and registers the
  clients ([integrations/HCG-IDENTITY.md](integrations/HCG-IDENTITY.md)).
- **Rules.** No rule is verified against its full authoritative text by a named person.
- **Signing.** None of these exist for this project: Apple Developer ID certificate and notarization
  (with the hardened runtime), Windows Authenticode certificate, Apple distribution certificate and
  profiles, Android upload keystore.
- **Bundle identifier.** `com.hakmicapital.legislator` differs from the identifiers of other HCG apps.
  It must be settled before the first registration with Apple, Google or HCG Connect.
- **Real devices.** No qualification on a person's Mac, a Windows PC, an iPhone or an Android phone
  ([QUALIFICATION.md](QUALIFICATION.md)).
- **Server.** No production host, backup and restore plan, or per-user rate limiting. The audit chain
  needs an anchor outside the server.

Not blocking: push notifications for finished jobs, which need APNs and FCM credentials.
