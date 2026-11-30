# Code Signing Policy

This repository serves as the open-source MIT base for **Phytory (`org.phytory.desktop`)**.

## SignPath Foundation Declaration

- Free code signing on Windows is intended to be provided by **SignPath.io**, with code signing certificates issued by the **SignPath Foundation**.
- Code signing is applied only to reproducible, tagged release artifacts built directly from public commits in this repository (`GoooIce/phytory`).

## Roles & Approval Governance

| Role | Responsibility |
|---|---|
| **Committers** | Maintainers with write access to `GoooIce/phytory` (`GoooIce`) |
| **Reviewers** | Review pull requests, dependency license gates, and build provenance before merge |
| **Approvers** | Explicitly verify tagged release candidates and approve signing jobs on SignPath |

Release signing triggers require:
1. Public build execution exclusively on hosted GitHub Actions runners (`windows-latest` / `macos-15`) from protected tags.
2. Passing compliance checks (`node scripts/check_base_compliance.mjs`) confirming OSI/MIT compatibility and zero private or proprietary assets.
3. Published `SHA256SUMS.txt`, `build-manifest.json`, and build provenance attestation attached to the immutable GitHub Release. Hashes are computed from the final signed artifacts (or explicitly marked unsigned Windows artifacts).

## Manual Distribution

Download installers manually from [GitHub Releases](https://github.com/GoooIce/phytory/releases) and compare their SHA-256 hashes with `SHA256SUMS.txt` from that release before installing. `release.yml` retains macOS Developer ID signing, notarization and stapling, and Windows SignPath signing for both core PE files and the NSIS installer. When `SIGNPATH_ENABLED` is not `true`, release notes and `build-manifest.json` explicitly label Windows artifacts as `win-unsigned`; hashes and provenance still apply. `build-provenance.json` contains the attestation bundle for verification.

The desktop app only displays the installed version and opens the allowlisted official Releases page on an explicit Settings click. There is no background update polling, download, or in-app installer handoff. See [ADR-0007](docs/adr/0007-manual-release-distribution-and-signing-boundary.md).

## Privacy Policy

- Phytory collects **zero telemetry**, **zero analytics**, and **zero usage tracking** at build time or runtime.
- Crash diagnostics and local workspace databases stay exclusively on the user's machine unless manually exported by the user.
- Raw files and local datasets referenced from the canvas are never uploaded without an explicit user-triggered tool/prompt submission to a user-configured model provider.
