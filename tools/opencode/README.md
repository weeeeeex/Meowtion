# Bundled AI engine

The binary release includes OpenCode v2.6.7 as a separate executable at `tools/opencode/opencode.exe`. No author profile or credentials belong here. The executable is intentionally excluded from Git.

Obtain the Windows x64 release from https://github.com/anomalyco/opencode/releases/tag/v2.6.7 and verify its published archive digest before extracting. Supply the extracted executable's approved SHA-256 explicitly to `scripts/package.ps1`. That script does not download an engine.

Upstream license: `licenses/OpenCode-MIT.txt`. OpenCode and its dependencies retain their own terms. Upgrading the engine requires retesting ACP, providers, permissions, profile isolation and third-party notices; do not silently auto-update it.
