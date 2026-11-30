# Security Policy

## Reporting a Vulnerability

Please do not open a public GitHub issue for security vulnerabilities, credential leaks, or sandbox/path-traversal bypasses.

Report vulnerabilities privately via GitHub Security Advisories:

- <https://github.com/GoooIce/phytory/security/advisories/new>

Include steps to reproduce, affected version or commit SHA, and expected vs. observed behavior. We aim to acknowledge reports within 5 business days.

## Threat Model & Local-First Security Boundaries

Phytory is designed as a local-first scientific workbench with explicit isolation guarantees:

1. **No plaintext API keys in browser storage**: Browser `localStorage` and `IndexedDB` hold UI state only and never persist model provider secrets or credentials (`scripts/check_base_compliance.mjs` enforces this boundary).
2. **Host-controlled persistence**: Canvas graphs, workspace bindings, session associations, and append-only audit ledgers reside in local host-managed storage (`workbench-state`) outside browser caches.
3. **Read-only local inspection**: Raw workspace files, tabular data, and Parquet files inspected via DuckDB (`workbench/dsh/db-probe.py`) are accessed read-only.
4. **Domain pack boundaries**: Pluggable domain packs follow strict pure-asset verification (`hostContractVersion: "1.0.0"`), full-file SHA-256 manifests (`integrity.sha256`), symlink/path-traversal rejection, and zero telemetry.
5. **Manual desktop distribution**: Download installers only from [GitHub Releases](https://github.com/GoooIce/phytory/releases) and verify their SHA-256 against `SHA256SUMS.txt` from the same release before installation. `build-manifest.json` records final hashes and signing modes; `build-provenance.json` provides the build attestation. macOS signing/notarization and Windows SignPath signing are retained; Windows releases with SignPath disabled are explicitly marked `win-unsigned`. Published releases are immutable; corrections require a new version.
6. **No background updates or telemetry**: The desktop app makes no background update requests. Settings exposes read-only installed-version information and opens the exact allowlisted official Releases URL only on a user click. No in-app download or install mechanism is provided. This boundary is recorded in [ADR-0007](docs/adr/0007-manual-release-distribution-and-signing-boundary.md).

## Supported Versions

| Version / Branch | Supported |
|---|---|
| `main` | Active development & security fixes |
| Tagged `v0.x` releases | Latest release branch |
