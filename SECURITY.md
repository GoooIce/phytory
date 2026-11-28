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

## Supported Versions

| Version / Branch | Supported |
|---|---|
| `main` | Active development & security fixes |
| Tagged `v0.x` releases | Latest release branch |
