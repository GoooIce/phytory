/**
 * Strict SemVer 2.0 parsing, range matching, and hostContract/pythonMinor
 * compatibility gating for D6 domain packs (ADR-0008 / ADR-0017 / ADR-0024).
 *
 * Kept strictly zero-import so `sync-sdk.mjs` can snapshot this module verbatim
 * into external Domain Packs' offline `vendor/phytory-pack-sdk/semver-contract.mjs`.
 */
export const DEFAULT_HOST_CONTRACT_VERSION = '2.0.0';
export const DEFAULT_PYTHON_MINOR = '3.13';

export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    raw: trimmed,
  };
}

function compareIdentifiers(a, b) {
  const aNum = typeof a === 'number';
  const bNum = typeof b === 'number';
  if (aNum && bNum) return a === b ? 0 : a < b ? -1 : 1;
  if (aNum) return -1;
  if (bNum) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

export function compareSemver(aRaw, bRaw) {
  const a = typeof aRaw === 'string' ? parseSemver(aRaw) : aRaw;
  const b = typeof bRaw === 'string' ? parseSemver(bRaw) : bRaw;
  if (!a || !b) {
    throw new TypeError(`Invalid SemVer comparison: "${String(aRaw)}" vs "${String(bRaw)}"`);
  }
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const cmp = compareIdentifiers(aPre[i], bPre[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function expandComparatorToken(token) {
  if (token === '*' || token === 'x' || token === 'X') {
    return [{ op: '>=', ver: parseSemver('0.0.0') }];
  }
  if (token.startsWith('^')) {
    const base = parseSemver(token.slice(1));
    if (!base) return null;
    let upper;
    if (base.major > 0) {
      upper = `${base.major + 1}.0.0-0`;
    } else if (base.minor > 0) {
      upper = `0.${base.minor + 1}.0-0`;
    } else {
      upper = `0.0.${base.patch + 1}-0`;
    }
    return [
      { op: '>=', ver: base },
      { op: '<', ver: parseSemver(upper) },
    ];
  }
  if (token.startsWith('~')) {
    const base = parseSemver(token.slice(1));
    if (!base) return null;
    const upper = `${base.major}.${base.minor + 1}.0-0`;
    return [
      { op: '>=', ver: base },
      { op: '<', ver: parseSemver(upper) },
    ];
  }
  const opMatch = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!opMatch) return null;
  const op = opMatch[1] || '=';
  const ver = parseSemver(opMatch[2]);
  if (!ver) return null;
  return [{ op, ver }];
}

function matchesComparatorClause(version, clauseTokens) {
  const comparators = [];
  for (const token of clauseTokens) {
    const expanded = expandComparatorToken(token);
    if (!expanded) return { valid: false, matched: false };
    comparators.push(...expanded);
  }

  if (version.prerelease.length > 0) {
    const hasSameTuplePrerelease = comparators.some(
      (c) =>
        c.ver.prerelease.length > 0 &&
        c.ver.major === version.major &&
        c.ver.minor === version.minor &&
        c.ver.patch === version.patch,
    );
    if (!hasSameTuplePrerelease) return { valid: true, matched: false };
  }

  for (const { op, ver } of comparators) {
    const cmp = compareSemver(version, ver);
    if (op === '=' && cmp !== 0) return { valid: true, matched: false };
    if (op === '>=' && cmp < 0) return { valid: true, matched: false };
    if (op === '>' && cmp <= 0) return { valid: true, matched: false };
    if (op === '<=' && cmp > 0) return { valid: true, matched: false };
    if (op === '<' && cmp >= 0) return { valid: true, matched: false };
  }
  return { valid: true, matched: true };
}

export function isValidSemverRange(rangeStr) {
  if (typeof rangeStr !== 'string' || !rangeStr.trim()) return false;
  const orClauses = rangeStr.split('||').map((s) => s.trim()).filter(Boolean);
  if (orClauses.length === 0) return false;
  for (const clause of orClauses) {
    const tokens = clause.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    for (const token of tokens) {
      if (!expandComparatorToken(token)) return false;
    }
  }
  return true;
}

export function satisfiesSemverRange(versionStr, rangeStr) {
  const version = parseSemver(versionStr);
  if (!version || typeof rangeStr !== 'string' || !rangeStr.trim()) return false;
  const orClauses = rangeStr.split('||').map((s) => s.trim()).filter(Boolean);
  if (orClauses.length === 0) return false;

  for (const clause of orClauses) {
    const tokens = clause.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const res = matchesComparatorClause(version, tokens);
    if (!res.valid) return false;
    if (res.matched) return true;
  }
  return false;
}

/**
 * Determine whether a domain pack manifest depends on the bundled Python runtime:
 * true only when declaring a `sidecar` or a `runtime: "python"` MCP server (ADR-0017 / ADR-0019).
 */
export function manifestRequiresPython(manifest) {
  if (!manifest || typeof manifest !== 'object') return false;
  if (manifest.sidecar !== undefined && manifest.sidecar !== null) return true;
  if (Array.isArray(manifest.mcpServers)) {
    return manifest.mcpServers.some(
      (srv) => srv && typeof srv === 'object' && srv.runtime === 'python',
    );
  }
  return false;
}

export function checkPackCompatibility({
  manifest,
  hostContractVersion = DEFAULT_HOST_CONTRACT_VERSION,
  pythonMinor = DEFAULT_PYTHON_MINOR,
  appVersion = null,
}) {
  const reasons = [];
  const warnings = [];

  if (!manifest || typeof manifest !== 'object') {
    return { compatible: false, reasons: ['Missing pack manifest'], warnings };
  }

  if (
    typeof manifest.compatibleHostContract !== 'string' ||
    !satisfiesSemverRange(hostContractVersion, manifest.compatibleHostContract)
  ) {
    reasons.push(
      `hostContract mismatch: pack requires ${String(manifest.compatibleHostContract)}, host provides ${hostContractVersion}`,
    );
  }

  if (manifestRequiresPython(manifest) && manifest.pythonMinor !== pythonMinor) {
    reasons.push(
      `pythonMinor mismatch: pack requires ${String(manifest.pythonMinor)}, host provides ${pythonMinor}`,
    );
  }

  if (typeof manifest.minAppVersion === 'string' && manifest.minAppVersion.trim() && appVersion) {
    const minVer = parseSemver(manifest.minAppVersion);
    const curVer = parseSemver(appVersion);
    if (minVer && curVer && compareSemver(curVer, minVer) < 0) {
      warnings.push(
        `App version ${curVer.raw} is below recommended minAppVersion ${minVer.raw}`,
      );
    }
  }

  return {
    compatible: reasons.length === 0,
    reasons,
    warnings,
  };
}
