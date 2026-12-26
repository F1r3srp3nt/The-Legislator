# Local and device qualification

CI proves that the code builds and works on CI machines. It does **not** qualify a real Mac, iPhone or
Windows PC. This page is how a person does that, and what the record must show.

| Target | Status on 2026-12-26 |
|---|---|
| Founder's Mac | **Not done.** Procedure and script ready. |
| Physical iPhone | **Not done.** Project ready for local signing; needs an Apple team, an HTTPS server and an iPhone. |
| Real Windows PC | **Not done.** Same script as the Mac; needs a Windows PC. |

All of it uses development sign-in and synthetic data. HCG Identity is not involved.

## Mac

You need Git and Node.js 22.18 or newer, in the Apple silicon version. Xcode is not needed.

The app is **built on your Mac** instead of downloaded. An app built locally carries no download
quarantine, so there is no Gatekeeper warning to work around, and nothing has to be bypassed.

```bash
git clone --branch claude/legislator-platform-0tbeks https://github.com/F1r3srp3nt/The-Legislator.git legislator-qualification
```

```bash
cd legislator-qualification && npm ci
```

```bash
npm run qualify:desktop -- --hands-on
```

The command:

1. Builds the hardened app and the QA app inside the checkout. It installs nothing and does not
   touch `/Applications`.
2. Runs ten steps against the QA app: launch, sign in, permit a disposable repository, scan it, get
   findings from pinned rules, read evidence, acknowledge a finding, fix and reassess, export reports,
   restart and check that everything is still there.
3. Checks that the hardened app starts and refuses debuggers.
4. Records the result, macOS version, commit, signature state, Gatekeeper's own assessment, and
   whether the Keychain item exists. It never reads the Keychain value.
5. Opens the hardened app with a checklist for the parts a script cannot judge, such as the real
   folder and save dialogs.

The record is `out/qualification/<time>/QUALIFICATION.md`, with screenshots and the exported reports.
Complete its hands-on section: the qualification counts only when a person has filled that in.

To check later that your session and data survived a restart:

```bash
npm run qualify:desktop -- --hands-on-only
```

### Signing on the Mac

The local build has an **ad-hoc** signature: valid on that Mac, but it names no developer. The build never
uses a certificate from your Keychain, even if one is there.

| Goal | What it takes |
|---|---|
| Run on your own Mac | Nothing more. |
| Sign with your own certificate | HCG Executable Maker's "Sign an existing app" accepts `out/desktop/mac-arm64/The Legislator.app` and an identity from your Keychain. Not tested with this app yet. |
| Give it to other people | A Developer ID certificate, the hardened runtime and Apple notarization, on the certificate owner's Mac. The Executable Maker supports this path, but it has not been proven with a real certificate. |

## iPhone

Simulator results do not count here, and the Simulator app cannot be installed on an iPhone.

**Ready in the project**

| Item | State |
|---|---|
| Bundle identifier | `com.hakmicapital.legislator`. Other HCG apps use `com.hakmicapitalgroup.<product>`. **Decide before the first registration with Apple**, because changing it later creates a different app. |
| Entitlements | None needed. The Keychain works with the default access group that signing adds. |
| Keychain | Session and server address, readable after the first unlock |
| Team and provisioning | Automatic signing, no team set |
| Networking | Release builds require HTTPS, with no exceptions |
| Minimum iOS | 16.0, iPhone and iPad |

**You need:** a Mac with Xcode, an Apple ID in Xcode → Settings → Accounts, the iPhone with Developer
Mode on, and a server with an HTTPS certificate that the iPhone trusts. With a free Apple ID, the
installed app stops working after 7 days.

1. Create `ios/App/Signing.local.xcconfig`. Git ignores it.

   ```text
   DEVELOPMENT_TEAM = <your 10-character team ID>
   ```

2. Build the web part and open the project. This needs Node.js 24 or newer.

   ```bash
   npm ci && npm run mobile:sync && open ios/App/App.xcodeproj
   ```

3. In Xcode choose your iPhone, set Product → Scheme → Edit Scheme → Run to **Release**, and run. Xcode
   may register the bundle identifier and the iPhone with your Apple team, so decide the identifier first.

**Server for the phone.** Development sign-in listens only on the Mac itself. To reach it from the
phone, put a TLS proxy that you control in front of it, on a private network. Name its host and set a
passcode; the server refuses to start without one:

```bash
LEGISLATOR_ALLOWED_HOSTS=<proxy host name> LEGISLATOR_DEV_PASSCODE=<12 or more characters> npm start
```

Use synthetic data only, and stop the proxy afterwards.

**Checklist for the record** (iPhone model, iOS version, commit, date)

- [ ] Installs and opens; the development banner is visible
- [ ] An `http://` server address is refused; the HTTPS address works
- [ ] Sign-in needs the passcode; a wrong one is refused
- [ ] Still signed in after force-quitting the app, and after restarting the phone
- [ ] Sign-out returns to the sign-in screen, and the old session no longer works
- [ ] Products, findings, evidence and assessment screens: no sideways scrolling or cut-off text, in
      portrait and landscape and with larger text
- [ ] VoiceOver reads the findings list with its column names
- [ ] An assessment runs on a server or desktop runner and shows progress
- [ ] The HTML report can be shared and opened
- [ ] Airplane mode shows a clear error and loses nothing
- [ ] Repeat on a small and on a large iPhone

## Windows

You need a Windows 10 or 11 x64 PC with Git and Node.js 22.18 or newer. In PowerShell, use the same
`git clone`, `npm ci` and `npm run qualify:desktop -- --hands-on` commands as on the Mac.

The script checks launch, DPAPI storage, the local scan, submission, reports and restart. The
installer is separate:

```powershell
npm run desktop:package
```

```powershell
node e2e/windows-installer.ts "out\desktop\The Legislator Setup 0.1.0.exe"
```

This installs silently for the current user into a temporary folder, runs the app and uninstalls it.
It stops at once if The Legislator is already installed.

**Checklist for the record** (Windows version, commit, date)

- [ ] The hands-on list printed by the script
- [ ] The installer's own windows: folder choice, no administrator prompt, Start menu entry
- [ ] A folder you may not read gives a clear error, and a drive root or your home folder is refused
- [ ] A repository path with spaces and with Norwegian letters works
- [ ] After uninstalling, the program is gone

The installer has no Authenticode signature. It is a **development artifact** and must not be handed to
users: Windows is right to warn about it, and turning off SmartScreen or other protection is not part
of any installation instructions. A release needs a code-signing certificate.
