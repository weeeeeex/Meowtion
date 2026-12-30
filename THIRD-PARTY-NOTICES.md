# Third-party notices

Meowtion's original code is PolyForm Noncommercial 1.0.0. The restriction does not relicense the following components. Each retains its own terms and copyright notices.

- **OpenCode v2.6.7** — MIT; Copyright (c) 2025 opencode. Separate bundled AI executable. [License](licenses/OpenCode-MIT.txt), [upstream release](https://github.com/anomalyco/opencode/releases/tag/v2.6.7). Its full transitive/native-runtime notice review and byte-for-byte official release provenance remain publication checks; the top-level MIT license alone is not represented as that complete review.
- **HarmonyOS Sans** — Huawei font agreement, not an open-source font license. Original files are unmodified and bundled only as part of Meowtion. Copyright 2021–2025 Huawei Device Co., Ltd. [Agreement](licenses/HarmonyOS-Sans.txt). Agreement source: https://github.com/openharmony/utils_system_resources/blob/master/LICENSE_Fonts . Official design resource: https://developer.huawei.com/consumer/en/design/resource/ . No subsetting, conversion or standalone font package is produced.
- **BlockNote core/react/mantine 0.46.2** — MPL-2.0. Unmodified registry package contents, without the unrelated development workspace's patches. Covered source is supplied in the companion source archive under `third-party/MPL-sources/npm/`.
- **MPL-covered Rust libraries** — cssparser, cssparser-macros, dtoa-short, option-ext and selectors. Covered source is supplied under `third-party/MPL-sources/cargo/` in the companion source archive. Meowtion changes one entry in cssparser's nested `.gitignore` to retain the upstream `Cargo.lock` in Git. No library code changed. These files retain their original licenses.
- **Tauri and Wry** — Apache-2.0 OR MIT. Vendored Wry 0.55.1 and its original license files are included in `notebook/wry/`; local changes are part of that vendored tree, not a claim of upstream endorsement.
- **React, Mantine, Phosphor and other frontend dependencies** — original licenses and notices in `licenses/dependencies/`. Supplemental Mantine terms are copied from its upstream 8.3.14 license.
- **Microsoft Fluent Emoji** — MIT, included in `notebook/ui/fluent/LICENSE` and copied into the legal notices.
- **Emoji Mart data 1.2.1** — MIT, Copyright (c) Missive. The original notice is retained in `notebook/ui/emojiCatalog.ts` and copied into the legal notices.

The [inventory](licenses/DEPENDENCIES.md) and [machine-readable inventory](licenses/dependency-inventory.json) include production and build/test dependencies; listing does not mean every component ships in the executable. License files from cached registry packages/crates are retained. Selected packages that omit notice files have supplemental upstream notices or standard declared-license terms, described in their notice file. `use-composed-ref` declares MIT in its registry metadata but ships no separate copyright line; none is invented here.

Microsoft Windows and the separately installed WebView2 runtime are not redistributed in this package. Their licenses apply separately. No endorsement by any upstream author or company is implied.
# Google Noto 3D emoji artwork

Copyright 2022 Google Inc. The local lossless WebP emoji images are bitmap glyphs extracted from the official **Noto-3D-128.ttf**, version 3.054, licensed in its embedded metadata and `3D/fonts/LICENSE` under the **SIL Open Font License 1.1**. This is a format-converted part of the Font Software, distributed under that same license, not a claim that the separate upstream `3D/png` directory has independently clarified terms. Full terms: `licenses/Noto-3D-OFL-1.1.txt`. Pinned source and derivation: `notebook/ui/noto3d/README.md`. The original font is not installed or bundled. Google has not endorsed Meowtion.

