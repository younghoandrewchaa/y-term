# Y-Term

[![Release downloads, including update checks](https://img.shields.io/github/downloads/younghoandrewchaa/y-term/total?label=release%20downloads)](https://github.com/younghoandrewchaa/y-term/releases)

A macOS terminal built with Electron, xterm.js, and local pseudoterminals. The initial distribution target is Apple Silicon.

Project website: <https://younghoandrewchaa.github.io/y-term/> (source in `site/`, deployed to GitHub Pages by `.github/workflows/pages.yml` on pushes to `main`).

## Develop

Use Node.js 24.13 or later, npm, and Apple's Xcode Command Line Tools (`xcode-select --install`). Native dependency installation needs access to the npm registry and Electron downloads.

```sh
npm install
npm test
npm run typecheck
npm start
```

`npm install` rebuilds node-pty for Electron. After changing Electron or native dependencies, run `npm run rebuild`. The renderer is compiled with esbuild and loaded locally without a development server. Restart `npm start` after editing source.

## Use

Each window has its own **Spaces** in the sidebar. A Space groups tabs and remembers the last selected tab. Switching keeps shells running. Drag to reorder Spaces or tabs, or drop a tab onto a Space or **New Space** to move it. Double-click a name to edit it. Clear a custom tab name to restore automatic naming. Right-click for more actions, including icon and colour choices. A Space can stay empty. The last Space cannot be deleted. Each window supports up to 32 tabs in total.

- ⇧⌘N creates a Space. Enter accepts the name and Escape cancels.
- ⌥⌘[ / ⌥⌘] cycle Spaces. Hold ⌘⌥ to show numbers and use ⌘⌥1–9 to select by position.
- Hold ⌘ for tab numbers. ⌘1–8 select by position within the current Space and ⌘9 selects its last tab.
- ⌘J and ⇧⌘J jump directly to the next or previous Waiting or Error tab across Spaces in this window, oldest first.

By default, Y-Term saves window layouts, Spaces, tabs, names and working directories across quits and updates. Only the selected Space starts shells immediately. The rest start on first visit. Identifiable Claude Code and Codex conversations resume in their original folders when available. Other commands and scrollback are discarded. Settings lets you turn off restoration or just agent resumption. Closing the last window preserves its layout for reopening. Closing one of several windows removes its Spaces after confirmation.

The resizable Agents panel lists running agents by priority or Space. Click a row to focus its tab (rows keep their order while you point at the list), or click the waiting count to visit the next waiting agent. Waiting, Error and unseen completions (Done) count towards the Dock badge. Visiting a completed task changes Done to Idle. Agents with unknown status have no indicator.

Explicit [OSC 7501 reports](https://www.superlogical.com/rex/docs/build/program-status) take priority. For local Claude Code, Codex and Gemini CLI sessions, Y-Term also checks the live terminal for familiar prompts. Screen detection can miss changed or unfamiliar prompts. Remote agents need a report with an app name to appear in the list. For example, `printf '\033]7501;state=working:app=my-agent\033\\'` reports Working, and the same sequence with `state=idle` or `state=done` ends the work. A background finish stays Done until viewed. Use `state=clear` to remove status. Y-Term displays the root record; named child records do not replace its label. Status is cleared on full terminal reset, shell exit, or removal of a previously detected agent. Reports and metadata are untrusted text, and never grant permissions or execute commands. No agent configuration is installed automatically.

The bottom of the sidebar shows the installed app version. Signed Apple Silicon releases check the static update manifest through GitHub’s website download URL (without GitHub API requests) for a newer stable release on startup and when a new tab opens, at most once every five minutes. If one is available, click **Update**, then confirm **Update and Restart**. The app looks up the latest release again, so it skips any versions in between, then downloads the signed update, installs it, and restarts automatically. Startup preferences apply to updates too. Save your work before restarting. Failed checks and downloads offer a retry. Development builds and automated tests do not check or install updates.

Drag the sidebar’s right edge to resize it; the app remembers your width across restarts. Double-click the edge to reset it. You can also focus the divider with Tab and use Left/Right to resize, or Home/End for the minimum/maximum width.

New tabs inherit the active shell’s current working directory. The configured starting directory is used for the first tab, or if the active shell’s directory is unavailable.

- ⌘T creates a tab; ⌘W closes the current tab and immediately terminates its shell and child programs. Control-Tab or ⇧⌘] switches to the next tab; Control-Shift-Tab or ⇧⌘[ switches to the previous tab.
- ⌘C and ⌘V copy and paste using the macOS Edit menu. If an app captures the mouse, hold Option while dragging, then press ⌘C. Control-C remains the shell interrupt key. Multiline paste asks for confirmation.
- Shift+Enter inserts a newline in terminal agents that support modified Enter (CSI u). Enter submits as usual.
- Drag files or folders from Finder into a terminal to insert their quoted absolute paths. Multiple items become separate arguments followed by a space; press Enter yourself to run the command. Paths containing control characters (including tabs and newlines) are rejected.
- ⌘B shows or hides the Spaces sidebar.
- ⌘F searches the active terminal; Enter and Shift-Enter move between matches; Escape closes search.
- ⌘+ / ⌘− change font size, ⌘0 resets it, and ⌘K clears the display.
- ⌘-click or Control-click opens HTTP/HTTPS links in your browser and local file paths in their default macOS app. Relative paths use the terminal session's current directory; quoted paths with spaces and local `file:` hyperlinks are supported.
- After `git status` (also `-s`, `--short`, `-b`, `--branch`, `--long`), each modified, renamed or type-changed file gets a diff button. Clicking it opens a diff in VS Code. Unstaged changes are compared with the staged version (or HEAD if nothing is staged); staged-only changes are compared with HEAD. Untracked, newly added, deleted and conflicted files get no button. Requires the VS Code `code` command (on PATH, in `/usr/local/bin` or `/opt/homebrew/bin`, or inside `/Applications/Visual Studio Code.app`) and zsh shell integration. The previous version is a read-only temporary copy that is removed when Y-Term quits.
- ⌘↑ / ⌘↓ jump to the previous / next prompt (zsh with shell integration; they do nothing otherwise).
- After `git branch` (also `--list`, `--merged`, `--no-merged`), each local branch that is not checked out gets a bin button. Clicking it asks for confirmation and runs `git branch -d`; if the branch is not fully merged, a second confirmation offers `git branch -D`. Needs zsh shell integration.
- ⌘, opens settings. Choose System to follow macOS appearance changes, including the Auto schedule, or keep Dark or Light. Font, theme, and scrollback apply immediately. Shell and initial directory changes apply to new tabs. "Shell integration (zsh)" is on by default and applies to new tabs: Y-Term loads a small script (your dotfiles are untouched) that marks prompts and commands for ⌘↑ / ⌘↓. Untick it to start zsh exactly as before.
- **Y-Term › Keys & Tokens…** stores keys such as `NPM_TOKEN` and sets each one as an environment variable in every new local tab, including restored tabs. Anything running in a tab can read them, including coding agents and install scripts. Tabs that are already open don't change. Stored keys replace values Y-Term inherited at launch, but your shell startup files run later and can override them. Copy puts a value on the clipboard, where it stays until you copy something else; the dialog never shows saved values. Values must be a single line.

Stored keys are kept in `keys.enc` in the same directory as the settings below, encrypted with Electron's `safeStorage` using a key held in the macOS Keychain. Y-Term never saves them as plain text. If they can't be unlocked, tabs open without them and the file is left alone until you try again or choose to delete all keys.

Settings and window placement are stored in `preferences.json` inside Electron's macOS user-data directory (`~/Library/Application Support/Y-Term`). Invalid or corrupt files recover with defaults. Terminal output is not saved, and credentials are saved only if you add them to Keys & Tokens. Quitting ends shells; reopening creates fresh ones.

Known shells start interactively as login shells. Finder launch therefore uses the shell's login configuration for PATH, including macOS `/etc/zprofile`. Custom shell startup files can still replace PATH or fail; verify installed tools from a Finder launch.

## Validate and package

The [CI workflow](.github/workflows/ci.yml) runs on Ubuntu for every pull request (including Dependabot PRs), pushes to `main`, and manual dispatch. It installs the lockfile with `npm ci --ignore-scripts`, typechecks, runs the portable internal logic tests with `npm run test:ci`, and compiles the app with esbuild. The selected tests cover session ownership and flow control, terminal events, settings, URL restrictions, tab order, shell markers through xterm without a display, notifications, agent status, and update handling. CI skips Electron downloads, native rebuilds, GUI tests, and packaging; macOS runtime compatibility still needs the local checks below. To prevent merging a failing dependency update, make **Linux build and logic tests** a required status check in the repository's branch protection or ruleset.

```sh
npm test
npm run typecheck
npm run test:pty
npm run test:e2e
npm run test:updates
npm run test:restore
npm run test:keys
npm run package
npm run test:packaged
```

The smoke test launches real Electron and real PTYs using a temporary settings directory. It executes shell commands, resizes the window, switches and closes independent tabs, and checks URL restrictions. `test:packaged` runs the same checks against `out/Y-Term-darwin-arm64/Y-Term.app/Contents/MacOS/Y-Term`. Packaging unpacks node-pty so its native binding and spawn helper remain accessible.

The smoke suite also checks sidebar scrolling, both themes, search, long titles, minimum window size, and the empty state. Set `Y_TERM_SCREENSHOTS=/private/tmp/y-term-screenshots` when running `npm run test:e2e` to capture the visual checks.

Automated checks supplement these manual packaged-app checks:

- Open the app from Finder with a minimal inherited PATH; run `command -v` for installed tools.
- Exercise zsh and bash, vim or nano, less, top, Ctrl-C, Ctrl-D, window resizing, and scrolling.
- Confirm independent tab working directories and foreground programs; close a tab/window during a foreground child process and check it exits.
- Run sustained high output, switch tabs while it runs, and confirm responsiveness and eventual completion.
- Check Unicode, emoji, wide characters, composition input, non-US keyboard layouts, selection, and multiline paste.
- Relaunch after changing settings and after disconnecting an external display.
- Test the distributable on a second Apple Silicon Mac without developer tooling.

Verified in this workspace: typecheck, build, 21 unit tests, two real-PTY integration tests (zsh/bash, Unicode, resize, sustained output), Apple Silicon packaging/ZIP creation, and native PTY loading from the packaged ASAR. The user also reports `npm run test:packaged` passes from their normal terminal, covering displayed output, PTY resizing, tab switching, foreground process cleanup, and URL rejection. Manual acceptance remains pending. Launching GUI Electron from the agent sandbox aborts during macOS Launch Services registration before app code runs; run GUI smoke tests from a normal local terminal. See the [execution ledger](docs/superpowers/plans/implementation-progress.md) for exact results.

For offline packaging with an already downloaded Electron archive, set `ELECTRON_MAC_RELEASE_ZIP_DIR` to the directory containing the matching `electron-v<version>-darwin-arm64.zip` before running `npm run package`.

## Public release

From a clean, committed checkout on macOS, authenticate the GitHub CLI with `gh auth login`, then run:

```sh
npm run release -- "Release notes"
```

Releases use [electron-mac-release](https://www.npmjs.com/package/electron-mac-release), configured by the `macRelease` block in `package.json`. It rebuilds node-pty for Electron, runs the unit tests, typechecking and build, then packages, signs, notarizes and staples the Apple Silicon app and checks it with `codesign`, `stapler` and `spctl`. It zips the app to `out/make/Y-Term-darwin-arm64-<version>.zip`, tags the current commit as `v<package.json version>`, pushes the tag to `origin`, uploads the files through a draft GitHub release and then publishes it as the latest release. An existing draft can be retried; a public release is never overwritten. Bump the package version before creating another release. Without the notes argument, it prompts in an interactive terminal.

Releases require an installed Developer ID Application certificate; `APPLE_SIGN_IDENTITY` can select a specific identity. Notarization uses the saved `m-note` Keychain profile. Set `APPLE_KEYCHAIN_PROFILE` to use another profile, or provide `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (also accepts `APPLE_ID_PASSWORD`), and `APPLE_TEAM_ID`. Do not commit credentials. Over SSH, unlock the login keychain first (`security unlock-keychain`) so `codesign` can use the certificate.

Run `npx electron-mac-release package --sign` to build a signed, notarized app without publishing it. Plain `npm run package` builds an unsigned app. Gatekeeper assessment of the downloaded release and clean-machine validation remain manual checks. Intel builds are outside the current target.

The release also generates and uploads `update-darwin-arm64.json`, a static Squirrel.Mac manifest pointing to that release's signed ZIP. Releases without this manifest are skipped by the update checker. Install the first release containing the updater manually; subsequent releases made with `npm run release` support in-app updates. Before shipping, validate a real update between two signed releases installed in a writable Applications folder, including signature rejection, offline retry, terminal cleanup and relaunch. Unit and GUI tests simulate the native updater and do not replace this signed-app check.

Split panes, saved live processes, plugins, and dedicated SSH management are outside this first version. Use the installed `ssh` command inside a shell.

Third-party packages and their upstream notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
