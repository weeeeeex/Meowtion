# Publication checklist

The current artifacts are **local release candidates**, not a statement that all distribution/legal checks are complete.

- [x] Separate allowlisted source and binary-package inputs.
- [x] PolyForm Noncommercial 1.0.0 with the requested weex copyright notice.
- [x] Original unmodified HarmonyOS Sans files, Huawei agreement and visible in-app attribution.
- [x] Registry-only frontend lockfile; unrelated workspace dependency patches omitted.
- [x] App-owned data paths and provider configuration; isolated child-engine environment.
- [x] Generic first launch, DPAPI provider storage, loopback AI and restart/persistence test.
- [x] Third-party license inventory and MPL-covered runtime source in the companion source archive.
- [ ] Confirm the selected OpenCode executable against an official v2.6.7 release asset; the prepared copy was identified locally by version and hash, not downloaded or byte-compared with the official archive.
- [ ] Complete the bundled engine's own transitive dependency/native-runtime notice review. Its top-level MIT license is included, but is not a complete software-composition/legal audit of the executable.
- [ ] Review original-code ownership/provenance before licensing it publicly; legacy/reference workspace licenses are not proof of ownership of this app.
- [ ] Test the standalone pnpm frozen-lockfile install from a fresh standard pnpm 10.33.0 environment. Preparation built from independently integrity-verified, pristine local registry cache files; the installed newer pnpm's offline metadata-policy check could not use the older cache.
- [ ] Build the native x64 EXE and compare all embedded files against the clean stage. Check the SHA-256 list and run the read-only package check.
- [ ] Clean Windows x64 VM check with WebView2 present and missing. Test migration from an MSI, fresh EXE installation, a later update, cancellation, recovery and removal with a disposable account and secondary drive.
- [ ] Optional signing/reputation setup. Keep certificates and signing secrets out of Git.
- [ ] Review the final privacy report and hashes; publish only the intended archives and clean source.

No GitHub repository, commit, push, tag or release is made automatically. Do not publish `_work` or your personal app workspace. Distribute the companion source archive with the binary candidate so MPL-covered source remains available.

## GitHub layout for 1.0.0

1. The repository root contains this project's `README.md`, `.gitignore`, `.gitattributes`, notices, license, `notebook/`, `docs/`, `installer/`, `licenses/`, `scripts/`, `third-party/` and `tools/`. Include `notebook/resources/AGENTS.md` and `Welcome.md` as shipped. These are the defaults for new notebooks. Inspect the Git file list before committing. Use Git for the full tree so the thousands of emoji images and nested dependency sources are preserved.
2. Keep the build outputs separate. In GitHub Releases, use tag `v1.0.0`. Attach `Meowtion-1.0.0-x64.exe`, `Meowtion-1.0.0-source.zip`, `SHA256SUMS-1.0.0.txt`, `RELEASE-1.0.0.md` and `VALIDATION-1.0.0.json` from the same verified build. Paste the release notes into the release description. The source ZIP is for developers; the EXE installs the application.
3. Verify the trusted update URL **before** compiling the public installer. Rebuild, revalidate and regenerate the checksums together if any file changes. Never reuse a published version for a changed installer.

## Windows update channel

The default channel is [weeeeeex/Meowtion Releases](https://github.com/weeeeeex/Meowtion/releases). Earlier offline builds need one manual upgrade using a higher version. GitHub Actions artifacts are for people with repository access; the app only detects public stable Releases. To keep development private, use a separate public release repository and set `MEOWTION_RELEASES_URL` in the workflow to its exact `https://github.com/OWNER/REPO/releases` URL before building. Never embed a GitHub token.

**Actions → Build Windows installer → Run workflow** builds the selected branch on Windows x64. An optional version input changes the runner copy and its accompanying source ZIP only. Record permanent version changes in `notebook/package.json`, `notebook/tauri.conf.json`, `notebook/Cargo.toml` and the `meowtion-desktop` package entry in `notebook/Cargo.lock`. Always pick a higher version than the last one distributed. The downloadable artifact expires after seven days. Prepare the release notes and complete the outstanding checks before distributing an installer.

For each new Windows release, follow `installer/README.md`. Test manual upgrades and the **Install and close** handoff in a disposable Windows VM. Verify that the updated app can detect the next test release, that only one Apps entry is visible and that shortcuts still work. Old MSI-only clients require a manual transition.

Publish a stable release tagged `vMAJOR.MINOR.PATCH` or `MAJOR.MINOR.PATCH`. Attach `Meowtion-MAJOR.MINOR.PATCH-x64.exe`. The updater requires GitHub's asset size, SHA-256 digest and matching release URL. It accepts only a newer stable version, checks the downloaded bytes, Windows x64 GUI header, Meowtion Setup identifier, exact version and internal digest, and repeats verification before launch. Checks never install automatically.

The publisher's GitHub repository and HTTPS metadata are the trust source. The digest verifies integrity; this implementation has no independent publisher signature pin. Protect the release account and review code signing and signing-key custody before public distribution. Exercise the configured feed, interruption recovery, real upgrades and rollbacks in a disposable Windows VM before publishing.
