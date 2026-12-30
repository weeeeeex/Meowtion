<p align="center"><img src="notebook/icons/icon.png" width="108" height="108" alt="Meowtion cat"></p>
<h1 align="center">Meowtion</h1>
<p align="center">A Markdown notebook for Windows. Keep your notes on your PC and bring your own AI.</p>
<p align="center"><strong><a href="https://github.com/weeeeeex/Meowtion/releases">Download for Windows x64</a></strong></p>

![In Meowtion, a note about Riga becomes a three-stop walking route. The AI exchange is scripted for this demo.](docs/media/showcase.webp)

## Why Meowtion?

- No Meowtion subscription or account required
- A familiar interface with a sidebar, tabs and a page editor
- Built with Rust, Tauri and React
- Fast navigation and fluid animations
- Designed for low RAM, CPU and GPU usage

![A Riga travel plan with formatted text and an illustration, alongside the page list and AI chat.](docs/media/notebook.webp)

## What can you do?

- **Pages** | Give a trip, a class or a project its own page.
- **Rich formatting** | Mix headings, lists, links, tables and images on the same page.
- **Notion import** | Bring your notes and attachments into Meowtion.
- **Optional AI chat** | Connect your preferred provider with your own API key or use a local model. Provider charges may apply.
- **MCP tools** | Connect your browser, GitHub or filesystem when you need them.

![Switching notes from the sidebar, closing a tab and typing Hello as a heading.](docs/media/pages.webp)

## Moving from Notion and other notebook apps

<img align="right" src="docs/media/import.webp" width="320" alt="Choosing a Notion ZIP, reviewing four pages and completing the import">

Export your Notion pages as **Markdown & CSV** with files and images included. In Meowtion, open **Settings → Import**, click **Choose files** and select your ZIP archive. Review the pages and attachments, then click **Import pages**. Your existing pages stay unchanged.

<br clear="right">

## Getting started

<details>
<summary>Install Meowtion and set up optional AI tools</summary>

1. Download `Meowtion-1.0.0-x64.exe` from the project's GitHub Releases page. The companion `Meowtion-1.0.0-source.zip` contains the code for developers.
2. If you have an older MSI, read the transition instructions below first. Open the EXE, follow Setup and open **Meowtion** from Start.
3. Write notes immediately. To bring existing notes, click **Import your notes** on the Welcome page or open **Settings → Import**; the quick tour also includes importing. For AI, open **Settings → AI → Add provider** and enter your own endpoint, key and exact model IDs.
4. Optionally open **Settings → MCP** (or type **`/mcp`** in AI chat) to add tool servers. New servers start disabled; enable only servers you trust. See [MCP setup](docs/MCP.md).
5. Send **`/compact`** in an existing AI chat to compact older model context. It uses your selected provider and may incur normal API charges. Pages and visible chat history are kept; success is shown only after the engine confirms completion.

Requires Windows x64 and the **Microsoft Edge WebView2 Evergreen Runtime**. WebView2 is not bundled: using the installed shared runtime keeps the download much smaller. The app executable embeds its frontend, but is not the complete AI-enabled distribution on its own. The separate OpenCode v2.6.7 engine is bundled in binary releases; no Node.js, Rust or pnpm installation is needed to run the app.

The 1.0.0 candidate is unsigned. Windows may show a reputation warning. See [release validation](docs/release-validation.md), [EXE build instructions](installer/README.md), and the [publication checklist](docs/PUBLISHING.md).

</details>

<details>
<summary>Updates and migration from an older installer</summary>

**What's new in 1.0.0:** The frameless window has no extra outline, search filters keep their dark fill while typing, and the Welcome page is shorter. **Settings → Appearance** contains the quick tour, window background and animation switch. See **Update** for the version and **Legal** for copyright and license information.

**Switching from an MSI (through 0.2.8):** Back up your notebook and quit Meowtion from the system tray. Open the new EXE under the same Windows account. Keep its transition screen open while you go to **Windows Settings → Apps → Installed apps → Meowtion → Uninstall**. Select **Uninstall app only**. When removal is complete, close the old uninstaller, return to Setup and choose **Continue**. Check the prefilled folders and choose **Install**. Setup remembers the MSI folder choices while open and keeps your registered notebook location. Cancelling Setup does not undo a separate uninstall. Windows Installer can still show its rollback warning during the old product's removal. If removal fails, stop and check Windows Apps before retrying. Leave Windows folder permissions alone.

**Updating an EXE installation:** Quit Meowtion from the tray and open the newer x64 EXE. Review the version and choose **Update** or **Cancel**. Setup reuses both folders and stages the new files beside the existing app, so leave space for a full copy. Keep the installer and personal files outside the application folder. If a swap is interrupted, reopen Setup to recover before starting Meowtion. Check the installed version under **Settings → Update**.

**Settings → Update** shows the installed version and the last successful check. Choose **Every start**, **Daily**, **Every 2 days** (default), **Weekly** or **Never**. Checks run only while Meowtion is open. When a newer release is available, **Update** downloads a newer installer with progress. **Install and close** saves your work and starts Meowtion Setup. You can reopen Meowtion from Start afterward.

The app checks [Meowtion Releases](https://github.com/weeeeeex/Meowtion/releases) without signing in. Checks need a public, stable release. If the repository is private, download the installer from **Actions** while signed in. Older builds with online checks disabled need a manual upgrade to a higher version. See [Publishing](docs/PUBLISHING.md).

</details>

<details>
<summary>Your data, storage and uninstallation</summary>

Click the small cat beside **Meowtion** in the sidebar to choose a workspace emoji. **Remove** restores the cat. The Meowtion logo is also available in the emoji menu. Page icons are independent.

In **Personalize AI → Global**, the upper editor holds your personal instructions. **Done** saves them at the end of the notebook's `AGENTS.md`, after the Meowtion rules. Clearing the personal editor removes that section. The two boxes scroll independently. Scroll inside **Meowtion Default Rules** to read the full text. Editing the rules requires confirmation. New notebooks start with the bundled rules and an empty personal editor. On startup, only a byte-for-byte match for the original 0.2.6 stock file is upgraded automatically. Custom unmarked files remain intact and appear in the rules editor.

| Data | Location |
| --- | --- |
| Notes, attachments and Global instructions | `%LOCALAPPDATA%\Meowtion\notebook` |
| UI state, conversations, protected provider/MCP settings and AI runtime | `%LOCALAPPDATA%\Meowtion\desktop` |
| Optional advanced provider/MCP JSON | `%LOCALAPPDATA%\Meowtion\config\opencode.json` |

These are defaults. Setup offers separate application and data folders. On first launch, existing default-folder data is copied and verified before a custom data folder is activated. On upgrades, an already-selected data folder is kept. Change it later in **Settings → Storage**: choose an empty destination, confirm, then **Move data and restart**. Meowtion saves, closes, copies the entire data tree (including WebView settings, chat history and protected credentials), verifies every byte and switches only after success. The old folder remains as a recovery copy; remove it manually only after checking your new notebook and backups. No files are merged or overwritten. Linked/junction folders, occupied destinations and files still open for writing are refused.

The live data-folder pointer is stored per user at `HKCU\Software\weex\Meowtion\DataRoot`. Small relocation controls/results stay in `%LOCALAPPDATA%\Meowtion-Location`. App-only removal keeps these; confirmed data removal resets them (the empty lock file may remain). Do not manually change the pointer while Meowtion is running. A failed copy keeps the original root active and reports the failure in Storage; an incomplete `.meowtion-moving-*` staging folder may remain beside the destination for recovery. Data relocation requires enough free space for a complete verified copy.

The public edition does **not** automatically import another application's OpenCode profile. Its child engine uses an independent home, configuration, state and cache; project-config and Claude-profile discovery are disabled. Only explicitly referenced environment variables are passed for advanced provider setup. Machine-managed OpenCode policies may still apply on administratively managed PCs.

Open **`Uninstall Meowtion.exe`** in the app folder, **Uninstall Meowtion** in Start, or **Windows Settings → Apps → Meowtion → Uninstall**. Choose **app only** (keep data), **app and data**, or **data only** (keep the installed app). Quit Meowtion first. Permanent data deletion has a separate confirmation listing exact recognized folders; back up first. Local key deletion does not revoke provider keys. Manual backups and cloud Notion are not touched. See [PRIVACY.md](PRIVACY.md).

</details>

<details>
<summary>Build from source and run tests</summary>

**Build in your browser:** Open [github.dev](https://github.dev/weeeeeex/Meowtion) to edit and commit changes, then open [Actions → Build Windows installer](https://github.com/weeeeeex/Meowtion/actions/workflows/windows.yml) and select **Run workflow**. For an upgrade, enter a version higher than the one installed (for example `1.0.1`). Leave the field blank to use the project version. When the job succeeds, download **Meowtion-Windows-x64** under **Artifacts** and extract the ZIP. It contains Setup, matching source, a verification report and checksums. Keep a copy: artifacts expire after seven days. This manual build uses Windows runner minutes and does not publish a Release.

`notebook/ui/` contains the React interface, `notebook/src/` the Rust application and Windows setup code, and `notebook/qa/` the local tests. New notebooks start with [the default assistant rules](notebook/resources/AGENTS.md) and a [Welcome page](notebook/resources/Welcome.md). The [engine instructions](tools/opencode/README.md) explain how to supply the optional AI engine for packaging. Keep your working notebook in a separate directory.

Prerequisites you install separately: Node.js 20.19+ or 22.12+ (a currently supported Node release is recommended), pnpm **10.33.0**, a current Rust MSVC toolchain supporting edition 2024, and the Microsoft C++ build tools/Windows SDK required by Tauri. The prepared candidate was tested with Node 26.14.0 and Rust 1.99.1 on Windows x64.

```powershell
./scripts/build.ps1
```

Use `-Offline` only when all locked dependencies are already cached. The script uses normal dependency registries unless offline is selected; it does not install tools. It type-checks, builds the frontend, runs focused JavaScript and Rust tests, and produces `notebook/target/release/meowtion-desktop.exe` unless you set `CARGO_TARGET_DIR`.

`notebook/pnpm-lock.yaml` is a standalone registry-only lockfile, not the earlier development workspace's lockfile. No unrelated workspace patches are included. `notebook/wry` is a vendored Wry 0.55.1 tree with the app's Windows WebView customization and original dual-license notices.

To package the installer, use Python 3.11+ and a separately verified OpenCode v2.6.7 Windows x64 engine, then run:

```powershell
./scripts/package.ps1 -Engine ./tools/opencode/opencode.exe -EngineSha256 <APPROVED_EXECUTABLE_SHA256>
```

Do not replace the placeholder with an archive digest: the parameter is the extracted executable's SHA-256. Supply `-Executable` when using a custom Cargo target directory. Packaging is allowlisted and refuses to reuse an existing output folder.

For a hidden disposable end-to-end test against a loopback-only AI fixture:

```powershell
cd notebook
node qa/public-release.mjs ../artifacts/Meowtion-1.0.0-windows-x64/Meowtion.exe ../artifacts/Meowtion-1.0.0-windows-x64 --mcp --compact
node qa/animations.mjs ../artifacts/Meowtion-1.0.0-windows-x64/Meowtion.exe ../artifacts/Meowtion-1.0.0-windows-x64 --setup
node qa/fieldCaret.mjs
node qa/personalRules.mjs
node qa/workspaceIcon.mjs
node qa/tooltips.mjs
node qa/fieldCaretNative.mjs ../artifacts/Meowtion-1.0.0-windows-x64/Meowtion.exe ../artifacts/Meowtion-1.0.0-windows-x64
node qa/polish.mjs
node qa/dataLocation.mjs ../artifacts/Meowtion-1.0.0-windows-x64/Meowtion.exe ../artifacts/Meowtion-1.0.0-windows-x64
node qa/setupCopy.mjs
node qa/importOnboarding.mjs
node qa/tutorial.mjs
```

This test creates generic disposable data; it does not automate the desktop or use a real API key. Its optional remote-debugging port exists only in that test launch. Do not use test/debug variables for normal personal sessions.

The animation suite checks typing and deletion, caret motion between clicks, tab timing, send/reply/scroll/panel/menu/dialog/access effects, and reduced-motion fallbacks. The app's **Settings → Appearance → Interface animations** switch and Windows accessibility settings can disable animation.

</details>

## License

Copyright: weex / https://github.com/weeeeeex

Meowtion is source-available under [PolyForm Noncommercial 1.0.0](LICENSE). You may use, modify and redistribute the original code for permitted noncommercial purposes under the license terms. Retain the [required attribution](NOTICE). Commercial use of the original code requires separate permission from the copyright holder. Third-party components keep their own licenses.

<details>
<summary>Fonts, emoji and third-party notices</summary>

The interface uses **Huawei HarmonyOS Sans**, with original font files retained unmodified. Copyright 2021–2025 Huawei Device Co., Ltd. The [font agreement](licenses/HarmonyOS-Sans.txt) permits bundling unmodified fonts with software and prohibits standalone font redistribution and modification. See **Settings → Legal** for attribution and the full font terms.

Page icons use locally bundled **Google Noto 3D** artwork, extracted from the official Noto 3D font (version 3.054) and converted losslessly to WebP under the [SIL Open Font License 1.1](licenses/Noto-3D-OFL-1.1.txt). No emoji font installation or runtime CDN is needed. Only displayed images are decoded; native Unicode remains in Markdown. Existing optional personal icon overlays are preserved. See [asset provenance](notebook/ui/noto3d/README.md).

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), the [component inventory](licenses/DEPENDENCIES.md), and `licenses/`. The companion source archive contains cached, unmodified source for the MPL-covered runtime libraries under `third-party/MPL-sources/`; distribute that source archive alongside the binary candidate. The independent engine's upstream notices/provenance must also be checked before final public release.

</details>
