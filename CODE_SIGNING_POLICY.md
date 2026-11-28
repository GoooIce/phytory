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
3. Published `SHA256SUMS.txt` and build provenance attestation attached to the immutable GitHub Release.

## Privacy Policy

- Phytory collects **zero telemetry**, **zero analytics**, and **zero usage tracking** at build time or runtime.
- Crash diagnostics, update logs, and local workspace databases stay exclusively on the user's machine unless manually exported by the user.
- Raw files and local datasets referenced from the canvas are never uploaded without an explicit user-triggered tool/prompt submission to a user-configured model provider.
