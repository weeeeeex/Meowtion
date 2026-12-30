# Meowtion 1.0.0 release validation

Meowtion uses a native per-user Windows EXE installer. The validation receipt lists the tests run for this build and its artifact hashes. This checklist also includes broader regression tests for public distribution.

## Scope of checks

- Verify the single-pixel window edge, unchanged layout and maximized style. Check that **Settings → Appearance** shows only Getting started and Window, that **Update** shows version 1.0.0, and that **Legal** contains the copyright and font notices.
- Check one-time transition guidance for 0.2.8 and the EXE update path from 0.2.9 to 1.0.0 and a later test version. Confirm that **Cancel** has initial focus and only an explicit **Update** accepts a manual upgrade. Exercise manifest checks, conflicting files, locked files, downgrade refusal, registration errors and recovery on both sides of the folder swap. Check the downloaded EXE, retry and installer arguments in a disposable profile.
- New notebook rules match the supplied seed byte for byte. Personal edits replace the suffix and clearing them restores the original bytes. Revision conflicts preserve external edits. A loopback provider receives the complete instructions.
- Page clicks place the actual editing position immediately. The thin line moves horizontally and across paragraphs, with native fallback for selections and reduced motion. Typing and deletion retain the existing animation.

- TypeScript, JavaScript regressions, Python release-pipeline tests, Rust unit tests and production frontend/native builds, using existing offline dependencies with no dependency version changes.
- Real-component headless tests for the onboarding guide, Welcome import link routing, emoji loading and existing composer/setup/caret behavior. Checks use fake local IPC and disposable profiles, not personal notes or credentials.
- Hidden disposable native WebView checks of the packaged app, including a fresh Welcome link opening **Settings → Import**, keyboard activation, unchanged note bytes and preservation of an edited Welcome on restart.
- Existing bundled-engine loopback integration, MCP permission modes, manual compaction, animation, caret and data-location regression suites. No real model credentials or external provider requests are needed.
- Check Update scheduling and the GitHub Releases link. A private repository or missing stable release should explain why the check failed. Test a newer public stable release, progress, save-before-install, cancellation and rejection of incorrect download digests.
- Independent scrolling in personal instructions and the rules preview and editor. Focus feedback on model search, other search fields and tour targets.
- Hidden Win32 Setup tabs, migration instructions, default launch state, progress, uninstaller selection and permanent deletion confirmation. Check the native EXE version, run its read-only package check and compare every embedded file with the clean stage. Exercise the same installation engine in a temporary folder with in-memory registration and disposable shortcuts.
- Source/package hygiene and matching source archive hashes. Personal provider/MCP settings, notes, chat history, browser profiles, build caches and test evidence are excluded from public artifacts.

## Emoji provenance

The local Noto 3D images come from the officially OFL-licensed `Noto-3D-128.ttf` font, version 3.054. Bitmap glyphs were extracted and converted to lossless WebP. All 4,001 output images were decoded and checked pixel-for-pixel against their source glyph, with 4,006 comparisons including five duplicate upstream filename aliases. The original font is neither installed nor bundled. See [asset provenance](../notebook/ui/noto3d/README.md), the per-image manifest and the included OFL license. The separate upstream PNG directory supplies only the Unicode filename index, avoiding reliance on its less explicit license documentation.

Opening the Import tab never imports files automatically. The Welcome text is a seed for new notebooks only; existing Welcome files are not replaced. The guide's import step uses the same settings surface as the normal settings navigation.

## Limits

- No removal of a live MSI, real Windows Apps registration or interactive installation. Test these in a disposable Windows VM before publishing.
- No clean-Windows or missing-WebView2 VM certification, ARM64/other-OS support verification, or real-provider authentication/billing test.
- Unsigned; code-signing reputation, malware certification, full original-code ownership review and complete bundled-engine/transitive license review are not established here. See [PUBLISHING.md](PUBLISHING.md).
- The fresh standard-pnpm frozen-lockfile install and official engine-release byte comparison remain separate publication checklist items.

No GitHub repository, push, tag or release is created automatically. Publish only clean source and explicitly selected release assets, never sibling development archives or private configuration.
