"""Deterministic Python + optional R clinical statistical modeling engine (ADR 0036).

Covers all 10 clinical/statistical modeling chart families and emits strictly
typed `analysis-chart/1` payloads with reproducible scripts, SHA-256 data
digests, exact runtime/package versions, and optional journal-grade SVG assets.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Mapping, Sequence

import numpy as np
import pandas as pd
from scipy import optimize, stats
from sklearn import metrics as sk_metrics
from sklearn.model_selection import StratifiedKFold

SCHEMA_VERSION = "analysis-chart/1"
CHART_FAMILIES = (
    "meta_forest", "km_survival", "roc_curve", "pr_curve", "calibration_curve",
    "dca_curve", "cic_curve", "rcs_curve", "bland_altman", "nomogram",
)


class MissingStatRuntimeError(RuntimeError):
    """Raised when an explicit R runtime or required R package is unavailable."""


class StatChartInputError(ValueError):
    """Raised when required columns or data values are missing or invalid."""


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _python_packages() -> list[str]:
    names = ["numpy", "pandas", "scipy", "scikit-learn", "lifelines", "statsmodels"]
    versions: list[str] = []
    for pkg in names:
        try:
            ver = importlib.metadata.version(pkg)
            versions.append(f"{pkg}=={ver}")
        except importlib.metadata.PackageNotFoundError:
            continue
    return versions


def detect_r_runtime(required_packages: Sequence[str] = ()) -> dict[str, Any]:
    """Probe local `Rscript` and packages for an explicit meta_forest R request."""
    rscript = shutil.which("Rscript")
    req = list(dict.fromkeys(required_packages))
    if not rscript:
        return {
            "available": False,
            "rscript": None,
            "r_version": None,
            "installed": {},
            "missing_packages": req,
            "reason": "Rscript not found on PATH",
        }
    pkg_vec = ", ".join(f'"{p}"' for p in req)
    expr = (
        f"pkgs <- c({pkg_vec}); "
        'inst <- list(); '
        'for (p in pkgs) { if (requireNamespace(p, quietly=TRUE)) inst[[p]] <- as.character(packageVersion(p)) }; '
        'cat(sprintf(\'{"r_version":"%s","installed":{%s}}\', paste(R.version$major, R.version$minor, sep="."), '
        'paste(sprintf(\'"%s":"%s"\', names(inst), unlist(inst)), collapse=",")))'
    )
    try:
        proc = subprocess.run(
            [rscript, "-e", expr],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return {
                "available": False,
                "rscript": rscript,
                "r_version": None,
                "installed": {},
                "missing_packages": req,
                "reason": proc.stderr.strip() or f"Rscript exited with code {proc.returncode}",
            }
        parsed = json.loads(proc.stdout.strip().splitlines()[-1])
        installed = parsed.get("installed") or {}
        missing = [p for p in req if p not in installed]
        return {
            "available": len(missing) == 0,
            "rscript": rscript,
            "r_version": str(parsed.get("r_version") or ""),
            "installed": installed,
            "missing_packages": missing,
            "reason": None if not missing else f"Missing R packages: {', '.join(missing)}",
        }
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as exc:
        return {
            "available": False,
            "rscript": rscript,
            "r_version": None,
            "installed": {},
            "missing_packages": req,
            "reason": str(exc),
        }


def _require_columns(df: pd.DataFrame, cols: Sequence[str]) -> None:
    missing = [c for c in cols if c not in df.columns]
    if missing:
        raise StatChartInputError(f"输入数据缺少必需列：{', '.join(missing)}")


def _load_table(data_path: Path) -> pd.DataFrame:
    if not data_path.is_file():
        raise StatChartInputError(f"输入数据文件不存在：{data_path}")
    suffix = data_path.suffix.lower()
    if suffix == ".tsv":
        return pd.read_csv(data_path, sep="\t")
    if suffix == ".json":
        return pd.read_json(data_path)
    return pd.read_csv(data_path)


def _xml_escape(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _render_vector_svg(
    title: str,
    subtitle: str,
    series: Sequence[tuple[str, Sequence[tuple[float, float]]]],
    *,
    x_label: str = "",
    y_label: str = "",
    notes: Sequence[str] = (),
    width: int = 720,
    height: int = 440,
) -> str:
    """Render a deterministic, journal-ready vector SVG plot with axes and curves."""
    palette = ["#2563eb", "#dc2626", "#059669", "#7c3aed", "#d97706"]
    left, right, top, bottom = 72, width - 36, 76, height - 68
    pw, ph = max(80, right - left), max(80, bottom - top)
    all_pts = [pt for _, pts in series for pt in pts if math.isfinite(pt[0]) and math.isfinite(pt[1])]
    svg_parts: list[str] = [
        f'<?xml version="1.0" encoding="UTF-8"?>',
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        f'  <rect x="0" y="0" width="{width}" height="{height}" fill="#ffffff"/>',
        f'  <text x="36" y="34" font-family="Inter, Arial, sans-serif" font-size="16" font-weight="700" fill="#1c1917">{_xml_escape(title)}</text>',
        f'  <text x="36" y="54" font-family="Inter, Arial, sans-serif" font-size="11.5" fill="#57534e">{_xml_escape(subtitle)}</text>',
    ]
    if all_pts:
        xs = [p[0] for p in all_pts]
        ys = [p[1] for p in all_pts]
        x_min, x_max = min(xs), max(xs)
        y_min, y_max = min(ys), max(ys)
        x_span = (x_max - x_min) or 1.0
        y_span = (y_max - y_min) or 1.0
        sx = lambda v: left + ((v - x_min) / x_span) * pw
        sy = lambda v: bottom - ((v - y_min) / y_span) * ph

        svg_parts.append(f'  <line x1="{left}" y1="{bottom}" x2="{right}" y2="{bottom}" stroke="#44403c" stroke-width="1.4"/>')
        svg_parts.append(f'  <line x1="{left}" y1="{top}" x2="{left}" y2="{bottom}" stroke="#44403c" stroke-width="1.4"/>')
        for frac in (0.0, 0.5, 1.0):
            xv = x_min + frac * x_span
            yv = y_min + frac * y_span
            svg_parts.append(f'  <text x="{sx(xv):.1f}" y="{bottom + 18}" text-anchor="middle" font-size="10" fill="#57534e">{xv:.2g}</text>')
            svg_parts.append(f'  <text x="{left - 8}" y="{sy(yv) + 3:.1f}" text-anchor="end" font-size="10" fill="#57534e">{yv:.2g}</text>')
        for idx, (label, pts) in enumerate(series):
            color = palette[idx % len(palette)]
            if len(pts) >= 2:
                coord_str = " ".join(f"{sx(px):.1f},{sy(py):.1f}" for px, py in pts)
                svg_parts.append(f'  <polyline points="{coord_str}" fill="none" stroke="{color}" stroke-width="2.2"/>')
            elif len(pts) == 1:
                svg_parts.append(f'  <circle cx="{sx(pts[0][0]):.1f}" cy="{sy(pts[0][1]):.1f}" r="3.5" fill="{color}"/>')
            lx = left + idx * 145
            if lx + 120 < right:
                svg_parts.append(f'  <rect x="{lx}" y="{top - 14}" width="10" height="3" fill="{color}"/>')
                svg_parts.append(f'  <text x="{lx + 14}" y="{top - 9}" font-size="10" fill="#292524">{_xml_escape(label[:22])}</text>')
        if x_label:
            svg_parts.append(f'  <text x="{(left + right) / 2:.1f}" y="{bottom + 36}" text-anchor="middle" font-size="11" fill="#292524">{_xml_escape(x_label)}</text>')
        if y_label:
            svg_parts.append(f'  <text x="20" y="{(top + bottom) / 2:.1f}" text-anchor="middle" font-size="11" fill="#292524" transform="rotate(-90 20 {(top + bottom) / 2:.1f})">{_xml_escape(y_label)}</text>')
    else:
        y = 92
        for line in notes[:10]:
            svg_parts.append(f'  <text x="36" y="{y}" font-family="Inter, Arial, sans-serif" font-size="12.5" fill="#292524">{_xml_escape(line)}</text>')
            y += 24
    if notes and all_pts:
        svg_parts.append(f'  <text x="36" y="{height - 14}" font-size="10.5" fill="#57534e">{_xml_escape(" | ".join(notes[:3]))}</text>')
    svg_parts.append("</svg>")
    return "\n".join(svg_parts)


def _render_simple_svg(title: str, subtitle: str, lines: Sequence[str], width: int = 720, height: int = 420) -> str:
    return _render_vector_svg(title, subtitle, [], notes=lines, width=width, height=height)


# ---------------------------------------------------------------------------
# 1. Meta-analysis & stratified regression forest plots
# ---------------------------------------------------------------------------

def _pool_inverse_variance(effects: np.ndarray, variances: np.ndarray, model: str) -> dict[str, Any]:
    variances = np.maximum(variances, 1e-10)
    w_fe = 1.0 / variances
    theta_fe = float(np.sum(w_fe * effects) / np.sum(w_fe))
    k = len(effects)
    q_stat = float(np.sum(w_fe * (effects - theta_fe) ** 2))
    df = max(1, k - 1)
    q_p = float(1.0 - stats.chi2.cdf(q_stat, df)) if k > 1 else 1.0
    i2 = float(max(0.0, (q_stat - (k - 1)) / q_stat * 100.0)) if (k > 1 and q_stat > 0) else 0.0
    c_val = float(np.sum(w_fe) - np.sum(w_fe ** 2) / np.sum(w_fe)) if k > 1 else 1.0
    tau2 = float(max(0.0, (q_stat - (k - 1)) / c_val)) if (k > 1 and c_val > 0) else 0.0

    if model == "random":
        weights = 1.0 / (variances + tau2)
    else:
        weights = w_fe
    theta = float(np.sum(weights * effects) / np.sum(weights))
    se = float(math.sqrt(1.0 / np.sum(weights)))
    z_stat = float(theta / se) if se > 0 else 0.0
    p_val = float(2.0 * (1.0 - stats.norm.cdf(abs(z_stat))))
    pct_weights = (weights / np.sum(weights)) * 100.0
    return {
        "theta": theta,
        "se": se,
        "ci_low": theta - 1.95996398454 * se,
        "ci_high": theta + 1.95996398454 * se,
        "weights_pct": pct_weights,
        "i2": i2,
        "q_stat": q_stat,
        "q_p": q_p,
        "tau2": tau2,
        "z_stat": z_stat,
        "p_value": p_val,
    }


def _compute_meta_forest(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    mode = str(req.get("mode") or "two_arm_rate")
    model = str(req.get("model") or "random")
    if model not in ("fixed", "random"):
        raise StatChartInputError(f"不支持的 Meta 模型：{model}")
    cols = req.get("columns") or {}
    label_col = cols.get("label", "study")
    subgroup_col = cols.get("subgroup")
    _require_columns(df, [label_col])

    raw_effects: list[float] = []
    raw_vars: list[float] = []
    study_meta: list[dict[str, Any]] = []
    log_scale = False
    null_value = 0.0
    effect_measure = "Effect"

    if mode == "two_arm_rate":
        req_cols = [cols.get("events_t", "events_t"), cols.get("n_t", "n_t"), cols.get("events_c", "events_c"), cols.get("n_c", "n_c")]
        _require_columns(df, req_cols)
        log_scale = True
        null_value = 1.0
        effect_measure = "OR"
        for _, row in df.iterrows():
            a = float(row[req_cols[0]])
            n1 = float(row[req_cols[1]])
            c = float(row[req_cols[2]])
            n2 = float(row[req_cols[3]])
            b = n1 - a
            d = n2 - c
            corr = 0.5 if min(a, b, c, d) <= 0 else 0.0
            a_, b_, c_, d_ = a + corr, b + corr, c + corr, d + corr
            lor = math.log((a_ * d_) / (b_ * c_))
            var = 1.0 / a_ + 1.0 / b_ + 1.0 / c_ + 1.0 / d_
            raw_effects.append(lor)
            raw_vars.append(var)
            study_meta.append({"events": a, "n": n1, "eventsControl": c, "nControl": n2})
    elif mode == "single_rate":
        ev_col = cols.get("events", "events")
        n_col = cols.get("n", "n")
        _require_columns(df, [ev_col, n_col])
        log_scale = False
        null_value = 0.0
        effect_measure = "Proportion"
        for _, row in df.iterrows():
            ev = float(row[ev_col])
            n = float(row[n_col])
            p = min(max((ev + 0.5) / (n + 1.0) if ev in (0, n) else ev / n, 1e-6), 1 - 1e-6)
            logit_p = math.log(p / (1.0 - p))
            var = 1.0 / (n * p * (1.0 - p))
            raw_effects.append(logit_p)
            raw_vars.append(var)
            study_meta.append({"events": ev, "n": n})
    elif mode == "single_arm_mean":
        m_col, sd_col, n_col = cols.get("mean", "mean"), cols.get("sd", "sd"), cols.get("n", "n")
        _require_columns(df, [m_col, sd_col, n_col])
        effect_measure = "Mean"
        for _, row in df.iterrows():
            m, sd, n = float(row[m_col]), float(row[sd_col]), float(row[n_col])
            raw_effects.append(m)
            raw_vars.append((sd ** 2) / max(n, 1.0))
            study_meta.append({"mean": m, "sd": sd, "n": n})
    elif mode == "two_arm_mean":
        req_cols = [
            cols.get("mean_t", "mean_t"), cols.get("sd_t", "sd_t"), cols.get("n_t", "n_t"),
            cols.get("mean_c", "mean_c"), cols.get("sd_c", "sd_c"), cols.get("n_c", "n_c"),
        ]
        _require_columns(df, req_cols)
        effect_measure = "MD"
        for _, row in df.iterrows():
            m1, sd1, n1 = float(row[req_cols[0]]), float(row[req_cols[1]]), float(row[req_cols[2]])
            m2, sd2, n2 = float(row[req_cols[3]]), float(row[req_cols[4]]), float(row[req_cols[5]])
            raw_effects.append(m1 - m2)
            raw_vars.append((sd1 ** 2) / max(n1, 1.0) + (sd2 ** 2) / max(n2, 1.0))
            study_meta.append({"mean": m1, "sd": sd1, "n": n1, "meanControl": m2, "sdControl": sd2, "nControl": n2})
    elif mode == "stratified_regression":
        eff_col, lo_col, hi_col = cols.get("effect", "effect"), cols.get("ci_low", "ci_low"), cols.get("ci_high", "ci_high")
        _require_columns(df, [eff_col, lo_col, hi_col])
        log_scale = bool(req.get("log_scale", True))
        null_value = 1.0 if log_scale else 0.0
        effect_measure = str(req.get("effect_measure") or ("HR" if log_scale else "Beta"))
        for _, row in df.iterrows():
            ef, lo, hi = float(row[eff_col]), float(row[lo_col]), float(row[hi_col])
            t_ef = math.log(max(ef, 1e-6)) if log_scale else ef
            se = ((math.log(max(hi, 1e-6)) - math.log(max(lo, 1e-6))) if log_scale else (hi - lo)) / (2 * 1.95996398454)
            raw_effects.append(t_ef)
            raw_vars.append(max(se ** 2, 1e-8))
            study_meta.append({})
    else:
        raise StatChartInputError(f"不支持的 Meta 森林图模式：{mode}")

    eff_arr = np.asarray(raw_effects, dtype=float)
    var_arr = np.asarray(raw_vars, dtype=float)
    pooled_raw = _pool_inverse_variance(eff_arr, var_arr, model)

    def _transform(val: float) -> float:
        if mode == "single_rate":
            return float(1.0 / (1.0 + math.exp(-val)))
        if log_scale:
            return float(math.exp(val))
        return float(val)

    rows_out: list[dict[str, Any]] = []
    for idx, (_, row) in enumerate(df.iterrows()):
        se = math.sqrt(max(var_arr[idx], 1e-10))
        entry: dict[str, Any] = {
            "label": str(row[label_col]),
            "effect": round(_transform(float(eff_arr[idx])), 6),
            "ciLow": round(_transform(float(eff_arr[idx] - 1.95996398454 * se)), 6),
            "ciHigh": round(_transform(float(eff_arr[idx] + 1.95996398454 * se)), 6),
            "weight": round(float(pooled_raw["weights_pct"][idx]), 3),
            **study_meta[idx],
        }
        if subgroup_col and subgroup_col in df.columns and pd.notna(row[subgroup_col]):
            entry["subgroup"] = str(row[subgroup_col])
        rows_out.append(entry)

    subgroups_out: list[dict[str, Any]] = []
    if subgroup_col and subgroup_col in df.columns:
        for sg_name, sg_idx in df.groupby(subgroup_col, sort=False).groups.items():
            idx_list = [df.index.get_loc(i) for i in sg_idx]
            sub_res = _pool_inverse_variance(eff_arr[idx_list], var_arr[idx_list], model)
            subgroups_out.append({
                "subgroup": str(sg_name),
                "label": f"{sg_name} 亚组合并",
                "effect": round(_transform(sub_res["theta"]), 6),
                "ciLow": round(_transform(sub_res["ci_low"]), 6),
                "ciHigh": round(_transform(sub_res["ci_high"]), 6),
                "model": model,
                "i2": round(sub_res["i2"], 2),
                "qStat": round(sub_res["q_stat"], 4),
                "qP": round(sub_res["q_p"], 6),
                "tau2": round(sub_res["tau2"], 6),
                "zStat": round(sub_res["z_stat"], 4),
                "pValue": round(sub_res["p_value"], 6),
            })

    pooled_out = {
        "label": f"总体合并 ({'Random' if model == 'random' else 'Fixed'})",
        "effect": round(_transform(pooled_raw["theta"]), 6),
        "ciLow": round(_transform(pooled_raw["ci_low"]), 6),
        "ciHigh": round(_transform(pooled_raw["ci_high"]), 6),
        "model": model,
        "i2": round(pooled_raw["i2"], 2),
        "qStat": round(pooled_raw["q_stat"], 4),
        "qP": round(pooled_raw["q_p"], 6),
        "tau2": round(pooled_raw["tau2"], 6),
        "zStat": round(pooled_raw["z_stat"], 4),
        "pValue": round(pooled_raw["p_value"], 6),
    }

    model_payload: dict[str, Any] = {
        "kind": "meta_forest",
        "mode": mode,
        "effectMeasure": effect_measure,
        "nullValue": null_value,
        "logScale": log_scale,
        "rows": rows_out,
        "pooled": pooled_out,
    }
    if subgroups_out:
        model_payload["subgroups"] = subgroups_out

    svg = _render_simple_svg(
        str(req.get("title") or f"Meta Forest Plot ({mode})"),
        f"Pooled {effect_measure} = {pooled_out['effect']:.3f} [{pooled_out['ciLow']:.3f}, {pooled_out['ciHigh']:.3f}] | I2={pooled_out['i2']:.1f}% | Q={pooled_out['qStat']:.2f}",
        [f"{r['label']}: {effect_measure}={r['effect']:.3f} [{r['ciLow']:.3f}, {r['ciHigh']:.3f}] (w={r['weight']:.1f}%)" for r in rows_out],
    )
    summary = {"pooled_effect": pooled_out["effect"], "i2": pooled_out["i2"], "q_stat": pooled_out["qStat"], "q_p": pooled_out["qP"]}
    return model_payload, summary, svg


# ---------------------------------------------------------------------------
# 2. Kaplan-Meier survival & cumulative hazard
# ---------------------------------------------------------------------------

def _km_curve_for_group(times: np.ndarray, events: np.ndarray) -> tuple[list[dict[str, Any]], float | None]:
    order = np.argsort(times)
    t_sorted = times[order]
    e_sorted = events[order]
    unique_event_times = np.unique(t_sorted[e_sorted == 1])
    s_val = 1.0
    cum_hazard = 0.0
    greenwood_sum = 0.0
    points = [{
        "time": 0.0,
        "survival": 1.0,
        "ci_low": 1.0,
        "ci_high": 1.0,
        "cum_hazard": 0.0,
        "at_risk": int(len(t_sorted)),
    }]
    median_time: float | None = None
    for t_i in unique_event_times:
        n_risk = int(np.sum(t_sorted >= t_i))
        d_i = int(np.sum((t_sorted == t_i) & (e_sorted == 1)))
        if n_risk <= 0:
            break
        s_val *= (1.0 - d_i / n_risk)
        # Nelson-Aalen cumulative hazard H(t) = sum(d_i / n_i)
        cum_hazard += d_i / n_risk
        if n_risk > d_i:
            greenwood_sum += d_i / (n_risk * (n_risk - d_i))
        se = s_val * math.sqrt(greenwood_sum) if greenwood_sum > 0 else 0.0
        ci_lo = max(0.0, min(1.0, s_val - 1.95996398454 * se))
        ci_hi = max(0.0, min(1.0, s_val + 1.95996398454 * se))
        if median_time is None and s_val <= 0.5:
            median_time = float(t_i)
        points.append({
            "time": float(t_i),
            "survival": round(s_val, 6),
            "ci_low": round(ci_lo, 6),
            "ci_high": round(ci_hi, 6),
            "cum_hazard": round(cum_hazard, 6),
            "at_risk": n_risk,
        })
    return points, median_time


def _logrank_two_group(t1: np.ndarray, e1: np.ndarray, t2: np.ndarray, e2: np.ndarray) -> float | None:
    all_t = np.concatenate([t1, t2])
    all_e = np.concatenate([e1, e2])
    event_times = np.unique(all_t[all_e == 1])
    obs1 = 0.0
    exp1 = 0.0
    var1 = 0.0
    for t_i in event_times:
        n1 = float(np.sum(t1 >= t_i))
        n2 = float(np.sum(t2 >= t_i))
        d1 = float(np.sum((t1 == t_i) & (e1 == 1)))
        d2 = float(np.sum((t2 == t_i) & (e2 == 1)))
        n = n1 + n2
        d = d1 + d2
        if n <= 1:
            continue
        obs1 += d1
        exp1 += d * (n1 / n)
        var1 += (n1 * n2 * d * (n - d)) / ((n ** 2) * (n - 1.0))
    if var1 <= 0:
        return None
    chi2_stat = ((obs1 - exp1) ** 2) / var1
    return float(1.0 - stats.chi2.cdf(chi2_stat, 1))


def _compute_km_survival(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    t_col, e_col = cols.get("time", "time"), cols.get("event", "event")
    g_col = cols.get("group")
    _require_columns(df, [t_col, e_col])
    cumulative_hazard = bool(req.get("cumulative_hazard", False))

    values: list[dict[str, Any]] = []
    medians: dict[str, float | None] = {}
    group_arrays: list[tuple[np.ndarray, np.ndarray]] = []

    if g_col and g_col in df.columns:
        for grp, sub in df.groupby(g_col, sort=True):
            t_arr = sub[t_col].astype(float).to_numpy()
            e_arr = sub[e_col].astype(int).to_numpy()
            pts, med = _km_curve_for_group(t_arr, e_arr)
            medians[str(grp)] = med
            group_arrays.append((t_arr, e_arr))
            for pt in pts:
                values.append({"group": str(grp), **pt})
    else:
        t_arr = df[t_col].astype(float).to_numpy()
        e_arr = df[e_col].astype(int).to_numpy()
        pts, med = _km_curve_for_group(t_arr, e_arr)
        medians["All"] = med
        for pt in pts:
            values.append({"group": "All", **pt})

    logrank_p = _logrank_two_group(*group_arrays[0], *group_arrays[1]) if len(group_arrays) == 2 else None
    y_field = "cum_hazard" if cumulative_hazard else "survival"
    # Build risk table across 5 evenly spaced time grid points
    max_t = max((float(v["time"]) for v in values), default=1.0)
    grid_times = [round(float(t), 2) for t in np.linspace(0.0, max_t, 5)]
    risk_table: dict[str, list[dict[str, Any]]] = {}
    if g_col and g_col in df.columns:
        for grp, sub in df.groupby(g_col, sort=True):
            t_arr = sub[t_col].astype(float).to_numpy()
            risk_table[str(grp)] = [{"time": gt, "at_risk": int(np.sum(t_arr >= gt))} for gt in grid_times]
    else:
        t_arr = df[t_col].astype(float).to_numpy()
        risk_table["All"] = [{"time": gt, "at_risk": int(np.sum(t_arr >= gt))} for gt in grid_times]

    flint_spec = {
        "data": {"values": values},
        "chart_spec": {
            "chartType": "Line Chart" if cumulative_hazard else "Range Area Chart",
            "title": str(req.get("title") or ("Kaplan-Meier 累积风险曲线 (Nelson-Aalen)" if cumulative_hazard else "Kaplan-Meier 生存曲线")),
            "subtitle": f"Log-rank p = {logrank_p:.4f}" if logrank_p is not None else "Greenwood 95% CI",
            "encodings": (
                {"x": "time", "y": y_field, "color": "group"}
                if cumulative_hazard
                else {"x": "time", "y": "ci_low", "y2": "ci_high", "color": "group"}
            ),
            "chartProperties": {"interpolate": "step-after"},
        },
        "options": {"addTooltips": True},
    }
    svg_series = []
    for grp in medians:
        g_pts = [(float(r["time"]), float(r[y_field])) for r in values if r["group"] == grp]
        svg_series.append((grp, g_pts))
    svg = _render_vector_svg(
        flint_spec["chart_spec"]["title"],
        flint_spec["chart_spec"]["subtitle"],
        svg_series,
        x_label="Time",
        y_label="Cumulative Hazard H(t)" if cumulative_hazard else "Survival Probability S(t)",
        notes=[f"Group {g}: median={m}" for g, m in medians.items()],
    )
    return flint_spec, {"medians": medians, "logrank_p": logrank_p, "risk_table": risk_table}, svg


# ---------------------------------------------------------------------------
# 3. ROC / PR / Calibration / DCA / CIC / RCS / Bland-Altman
# ---------------------------------------------------------------------------

def _fit_logistic_mle(
    X: np.ndarray,
    y: np.ndarray,
    *,
    sample_weight: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    n, p = X.shape
    X_design = np.column_stack([np.ones(n), X])
    reg = 1e-4
    sw = np.ones(n, dtype=float) if sample_weight is None else np.asarray(sample_weight, dtype=float)

    def neg_ll(beta: np.ndarray) -> float:
        eta = np.clip(X_design @ beta, -30.0, 30.0)
        return float(np.sum(sw * (np.logaddexp(0.0, eta) - y * eta)) + 0.5 * reg * np.sum(beta[1:] ** 2))

    def grad(beta: np.ndarray) -> np.ndarray:
        eta = np.clip(X_design @ beta, -30.0, 30.0)
        prob = 1.0 / (1.0 + np.exp(-eta))
        g = X_design.T @ (sw * (prob - y))
        g[1:] += reg * beta[1:]
        return g

    res = optimize.minimize(neg_ll, np.zeros(p + 1), jac=grad, method="BFGS")
    beta = res.x
    eta = np.clip(X_design @ beta, -30.0, 30.0)
    prob = 1.0 / (1.0 + np.exp(-eta))
    w = sw * np.maximum(prob * (1.0 - prob), 1e-8)
    hess = X_design.T @ (X_design * w[:, None]) + np.diag([0.0] + [reg] * p)
    cov = np.linalg.pinv(hess)
    return beta, cov


def _fit_cox_ph_mle(X: np.ndarray, times: np.ndarray, events: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    p = X.shape[1]
    reg = 1e-4
    unique_times = np.unique(times)[::-1]
    time_groups: list[tuple[np.ndarray, np.ndarray]] = []
    for t_u in unique_times:
        at_t = times == t_u
        all_idx = np.flatnonzero(at_t)
        ev_idx = np.flatnonzero(at_t & (events == 1))
        time_groups.append((all_idx, ev_idx))

    def neg_partial_ll(beta: np.ndarray) -> float:
        eta = np.clip(X @ beta, -20.0, 20.0)
        exp_eta = np.exp(eta)
        risk_sum = 0.0
        ll = 0.0
        for all_idx, ev_idx in time_groups:
            risk_sum += float(np.sum(exp_eta[all_idx]))
            d = len(ev_idx)
            if d == 0:
                continue
            event_exp_sum = float(np.sum(exp_eta[ev_idx]))
            ll += float(np.sum(eta[ev_idx]))
            for tie_idx in range(d):
                denom = max(risk_sum - (tie_idx / d) * event_exp_sum, 1e-12)
                ll -= math.log(denom)
        return float(-ll + 0.5 * reg * np.sum(beta ** 2))

    res = optimize.minimize(neg_partial_ll, np.zeros(p), method="BFGS")
    beta = res.x
    # Numerical Hessian covariance
    eps = 1e-4
    hess = np.zeros((p, p))
    f0 = neg_partial_ll(beta)
    for i in range(p):
        ei = np.zeros(p)
        ei[i] = eps
        for j in range(i, p):
            ej = np.zeros(p)
            ej[j] = eps
            if i == j:
                val = (neg_partial_ll(beta + ei) - 2 * f0 + neg_partial_ll(beta - ei)) / (eps ** 2)
            else:
                val = (
                    neg_partial_ll(beta + ei + ej)
                    - neg_partial_ll(beta + ei - ej)
                    - neg_partial_ll(beta - ei + ej)
                    + neg_partial_ll(beta - ei - ej)
                ) / (4 * eps ** 2)
            hess[i, j] = hess[j, i] = val
    cov = np.linalg.pinv(hess + np.eye(p) * 1e-6)
    return beta, cov


def _hanley_mcneil_auc_ci(auc_val: float, n_pos: int, n_neg: int) -> tuple[float, float]:
    if n_pos <= 0 or n_neg <= 0:
        return (auc_val, auc_val)
    q1 = auc_val / (2.0 - auc_val)
    q2 = (2.0 * auc_val * auc_val) / (1.0 + auc_val)
    var = (
        auc_val * (1.0 - auc_val)
        + (n_pos - 1) * (q1 - auc_val * auc_val)
        + (n_neg - 1) * (q2 - auc_val * auc_val)
    ) / (n_pos * n_neg)
    se = math.sqrt(max(var, 0.0))
    return (max(0.0, auc_val - 1.95996398454 * se), min(1.0, auc_val + 1.95996398454 * se))


def _oof_logistic_probabilities(
    X: np.ndarray,
    y: np.ndarray,
    *,
    requested_folds: int = 5,
    sample_weight: np.ndarray | None = None,
) -> tuple[np.ndarray, int]:
    """Compute deterministic stratified K-fold out-of-fold logistic probabilities."""
    if requested_folds < 2:
        raise StatChartInputError("cv_folds 必须不少于 2")
    n_pos = int(np.sum(y == 1))
    n_neg = int(np.sum(y == 0))
    max_folds = min(n_pos, n_neg)
    if max_folds < 2:
        raise StatChartInputError("Combined Model 交叉验证（OOF）要求正负类样本数均不少于 2")
    n_splits = min(requested_folds, max_folds)
    splitter = StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=42)
    oof_prob = np.zeros(len(y), dtype=float)
    for train_idx, val_idx in splitter.split(X, y):
        X_train = X[train_idx]
        X_val = X[val_idx]
        mu = np.mean(X_train, axis=0)
        sd = np.std(X_train, axis=0)
        sd = np.where(sd > 1e-12, sd, 1.0)
        X_train_std = (X_train - mu) / sd
        X_val_std = (X_val - mu) / sd
        sw_train = sample_weight[train_idx] if sample_weight is not None else None
        beta, _ = _fit_logistic_mle(X_train_std, y[train_idx].astype(float), sample_weight=sw_train)
        oof_prob[val_idx] = 1.0 / (1.0 + np.exp(-np.clip(beta[0] + X_val_std @ beta[1:], -30.0, 30.0)))
    return oof_prob, n_splits


def _compute_roc_curve(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    score_cols = cols.get("scores") or [cols.get("score", "score")]
    if isinstance(score_cols, str):
        score_cols = [score_cols]

    # Time-dependent survival ROC via IPCW when horizon + time/event are given
    horizon = req.get("horizon")
    if horizon is not None and cols.get("time") and cols.get("event"):
        t_col, e_col = cols["time"], cols["event"]
        _require_columns(df, [t_col, e_col, *score_cols])
        t_arr = df[t_col].astype(float).to_numpy()
        e_arr = df[e_col].astype(int).to_numpy()
        h = float(horizon)
        # Censoring KM G(t) for IPCW weights
        c_pts, _ = _km_curve_for_group(t_arr, 1 - e_arr)
        def _g_at(val: float) -> float:
            g = 1.0
            for pt in c_pts:
                if pt["time"] <= val:
                    g = max(pt["survival"], 1e-4)
                else:
                    break
            return g
        case_mask = (t_arr <= h) & (e_arr == 1)
        ctrl_mask = t_arr > h
        keep = case_mask | ctrl_mask
        if int(np.sum(case_mask)) == 0 or int(np.sum(ctrl_mask)) == 0:
            raise StatChartInputError(f"时间点 t={h} 缺少有效病例或对照，无法计算时间依赖 ROC")
        y = case_mask[keep].astype(int)
        weights = np.array([1.0 / _g_at(t_i) if cm else 1.0 / _g_at(h) for t_i, cm in zip(t_arr[keep], case_mask[keep])])
        df_eval = df.loc[keep].reset_index(drop=True)
    else:
        y_col = cols.get("label", "y")
        _require_columns(df, [y_col, *score_cols])
        y = df[y_col].astype(int).to_numpy()
        weights = None
        df_eval = df

    n_pos = int(np.sum(y == 1))
    n_neg = int(np.sum(y == 0))
    rows: list[dict[str, Any]] = []
    auc_map: dict[str, float] = {}
    auc_ci_map: dict[str, list[float]] = {}
    svg_series: list[tuple[str, list[tuple[float, float]]]] = []

    eval_cols: list[tuple[str, np.ndarray]] = [(col, df_eval[col].astype(float).to_numpy()) for col in score_cols]
    combined_folds: int | None = None
    if len(score_cols) > 1 and bool(req.get("include_combined", False)):
        X_comb = df_eval[score_cols].astype(float).to_numpy()
        raw_folds = req.get("cv_folds")
        requested_folds = 5 if raw_folds is None else int(raw_folds)
        comb_prob, combined_folds = _oof_logistic_probabilities(
            X_comb,
            y,
            requested_folds=requested_folds,
            sample_weight=weights,
        )
        eval_cols.append((f"Combined Model ({combined_folds}-fold OOF)", comb_prob))

    for col, scores in eval_cols:
        fpr, tpr, _ = sk_metrics.roc_curve(y, scores, sample_weight=weights)
        auc_val = float(sk_metrics.auc(fpr, tpr))
        lo, hi = _hanley_mcneil_auc_ci(auc_val, n_pos, n_neg)
        auc_map[col] = round(auc_val, 4)
        auc_ci_map[col] = [round(lo, 4), round(hi, 4)]
        label = f"{col} (AUC={auc_val:.3f}, 95%CI {lo:.3f}-{hi:.3f})"
        svg_series.append((col, [(float(f_i), float(t_i)) for f_i, t_i in zip(fpr, tpr)]))
        for f_i, t_i in zip(fpr, tpr):
            rows.append({"fpr": round(float(f_i), 5), "tpr": round(float(t_i), 5), "marker": label})

    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Line Chart",
            "title": str(req.get("title") or (f"时间依赖 ROC 曲线 (t={horizon})" if horizon is not None else "ROC 曲线")),
            "subtitle": " · ".join(f"{k}: AUC={v:.3f} [{auc_ci_map[k][0]:.3f}, {auc_ci_map[k][1]:.3f}]" for k, v in auc_map.items()),
            "encodings": {"x": "fpr", "y": "tpr", "color": "marker"},
        },
        "options": {"addTooltips": True},
    }
    svg = _render_vector_svg(
        flint_spec["chart_spec"]["title"],
        flint_spec["chart_spec"]["subtitle"],
        svg_series,
        x_label="1 - Specificity (FPR)",
        y_label="Sensitivity (TPR)",
    )
    summary: dict[str, Any] = {"auc": auc_map, "auc_ci": auc_ci_map}
    if combined_folds is not None:
        summary["combined_model_cv_folds"] = combined_folds
    return flint_spec, summary, svg


def _compute_pr_curve(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    y_col = cols.get("label", "y")
    score_cols = cols.get("scores") or [cols.get("score", "score")]
    if isinstance(score_cols, str):
        score_cols = [score_cols]
    _require_columns(df, [y_col, *score_cols])
    y = df[y_col].astype(int).to_numpy()
    rows: list[dict[str, Any]] = []
    ap_map: dict[str, float] = {}
    for col in score_cols:
        scores = df[col].astype(float).to_numpy()
        prec, rec, _ = sk_metrics.precision_recall_curve(y, scores)
        ap_val = float(sk_metrics.average_precision_score(y, scores))
        ap_map[col] = round(ap_val, 4)
        for r_i, p_i in zip(rec, prec):
            rows.append({"recall": round(float(r_i), 5), "precision": round(float(p_i), 5), "marker": f"{col} (AP={ap_val:.3f})"})
    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Line Chart",
            "title": str(req.get("title") or "PR 精确率-召回率曲线"),
            "subtitle": " · ".join(f"{k}: AP={v:.3f}" for k, v in ap_map.items()),
            "encodings": {"x": "recall", "y": "precision", "color": "marker"},
        },
        "options": {"addTooltips": True},
    }
    svg = _render_simple_svg(flint_spec["chart_spec"]["title"], flint_spec["chart_spec"]["subtitle"], [f"{k}: AP = {v:.4f}" for k, v in ap_map.items()])
    return flint_spec, {"ap": ap_map}, svg


def _ipcw_graf_brier_score(
    times: np.ndarray,
    events: np.ndarray,
    event_probs: np.ndarray,
    horizon: float,
) -> float | None:
    """Compute Graf (1999) IPCW Brier score at `horizon`, or None when undefined."""
    n = len(times)
    if n == 0:
        return None
    case_mask = (times <= horizon) & (events == 1)
    ctrl_mask = times > horizon
    if not np.any(case_mask | ctrl_mask):
        return None

    cens_events = (events == 0).astype(int)
    unique_c_times = np.unique(times[cens_events == 1])
    g_steps: list[tuple[float, float]] = []
    g_val = 1.0
    for t_c in unique_c_times:
        # Standard survival tie convention: events at t_c occur before censorings at t_c.
        n_risk = int(np.sum((times > t_c) | ((times == t_c) & (cens_events == 1))))
        d_c = int(np.sum((times == t_c) & (cens_events == 1)))
        if n_risk <= 0:
            break
        g_val *= 1.0 - d_c / n_risk
        g_steps.append((float(t_c), g_val))

    def _g_eval(t: float, *, left_limit: bool) -> float:
        g = 1.0
        for t_c, s_c in g_steps:
            if (t_c < t) if left_limit else (t_c <= t):
                g = s_c
            else:
                break
        return g

    g_horizon = _g_eval(horizon, left_limit=False)
    if g_horizon <= 0.0:
        return None
    total = 0.0
    for idx in range(n):
        if case_mask[idx]:
            g_i = _g_eval(float(times[idx]), left_limit=True)
            if g_i <= 0.0:
                return None
            total += ((1.0 - float(event_probs[idx])) ** 2) / g_i
        elif ctrl_mask[idx]:
            total += (float(event_probs[idx]) ** 2) / g_horizon
    return total / n


def _compute_calibration_curve(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    model_type = str(req.get("model_type") or "logistic")
    p_col = cols.get("prob", "prob")
    bins = int(req.get("bins") or 8)
    rows: list[dict[str, Any]] = []
    brier: float | None

    if model_type == "cox":
        t_col, e_col = cols.get("time", "time"), cols.get("event", "event")
        _require_columns(df, [t_col, e_col, p_col])
        times = df[t_col].astype(float).to_numpy()
        events = df[e_col].astype(int).to_numpy()
        p = np.clip(df[p_col].astype(float).to_numpy(), 0.0, 1.0)
        horizon = float(req.get("horizon") or np.median(times))
        edges = np.quantile(p, np.linspace(0, 1, bins + 1))
        edges[0], edges[-1] = 0.0, 1.0
        for i in range(bins):
            mask = (p >= edges[i]) & (p <= edges[i + 1] if i == bins - 1 else p < edges[i + 1])
            if not np.any(mask):
                continue
            pred_mean = float(np.mean(p[mask]))
            km_pts, _ = _km_curve_for_group(times[mask], events[mask])
            s_at_h = 1.0
            for pt in km_pts:
                if pt["time"] <= horizon:
                    s_at_h = float(pt["survival"])
                else:
                    break
            obs_event = 1.0 - s_at_h
            rows.append({"predicted": round(pred_mean, 5), "observed": round(obs_event, 5), "series": f"Cox Calibration (t={horizon:g})"})
            rows.append({"predicted": round(pred_mean, 5), "observed": round(pred_mean, 5), "series": "Ideal 45°"})
        brier = _ipcw_graf_brier_score(times, events, p, horizon)
    else:
        y_col = cols.get("label", "y")
        _require_columns(df, [y_col, p_col])
        y = df[y_col].astype(float).to_numpy()
        p = np.clip(df[p_col].astype(float).to_numpy(), 0.0, 1.0)
        edges = np.quantile(p, np.linspace(0, 1, bins + 1))
        edges[0], edges[-1] = 0.0, 1.0
        for i in range(bins):
            mask = (p >= edges[i]) & (p <= edges[i + 1] if i == bins - 1 else p < edges[i + 1])
            if not np.any(mask):
                continue
            pred_mean = float(np.mean(p[mask]))
            obs_mean = float(np.mean(y[mask]))
            rows.append({"predicted": round(pred_mean, 5), "observed": round(obs_mean, 5), "series": "Model Calibration"})
            rows.append({"predicted": round(pred_mean, 5), "observed": round(pred_mean, 5), "series": "Ideal 45°"})
        brier = float(np.mean((y - p) ** 2)) if len(y) > 0 else None

    brier_status = "computed" if brier is not None else "not_run"
    subtitle = f"Brier Score = {brier:.4f}" if brier is not None else "Brier Score = not_run"
    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Line Chart",
            "title": str(req.get("title") or f"校准曲线 ({model_type.upper()} Calibration)"),
            "subtitle": subtitle,
            "encodings": {"x": "predicted", "y": "observed", "color": "series"},
        },
        "options": {"addTooltips": True},
    }
    cal_pts = [(r["predicted"], r["observed"]) for r in rows if r["series"] != "Ideal 45°"]
    ideal_pts = [(r["predicted"], r["observed"]) for r in rows if r["series"] == "Ideal 45°"]
    svg = _render_vector_svg(
        flint_spec["chart_spec"]["title"],
        flint_spec["chart_spec"]["subtitle"],
        [("Calibration", cal_pts), ("Ideal 45°", ideal_pts)],
        x_label="Predicted Probability",
        y_label="Observed Probability",
    )
    return flint_spec, {
        "brier_score": round(brier, 5) if brier is not None else None,
        "brier_status": brier_status,
        "model_type": model_type,
    }, svg


def _compute_dca_curve(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    y_col, p_col = cols.get("label", "y"), cols.get("prob", "prob")
    _require_columns(df, [y_col, p_col])
    y = df[y_col].astype(int).to_numpy()
    p = np.clip(df[p_col].astype(float).to_numpy(), 0.0, 1.0)
    n = float(len(y))
    prevalence = float(np.mean(y))
    thresholds = np.linspace(0.05, 0.90, 35)
    rows: list[dict[str, Any]] = []
    for pt in thresholds:
        odds = pt / (1.0 - pt)
        pred_pos = p >= pt
        tp = float(np.sum(pred_pos & (y == 1)))
        fp = float(np.sum(pred_pos & (y == 0)))
        nb_model = (tp / n) - (fp / n) * odds
        nb_all = prevalence - (1.0 - prevalence) * odds
        rows.append({"threshold": round(float(pt), 4), "net_benefit": round(nb_model, 5), "strategy": "Model"})
        rows.append({"threshold": round(float(pt), 4), "net_benefit": round(nb_all, 5), "strategy": "Treat All"})
        rows.append({"threshold": round(float(pt), 4), "net_benefit": 0.0, "strategy": "Treat None"})
    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Line Chart",
            "title": str(req.get("title") or "决策曲线分析 (DCA)"),
            "subtitle": f"Prevalence = {prevalence:.3f}",
            "encodings": {"x": "threshold", "y": "net_benefit", "color": "strategy"},
        },
        "options": {"addTooltips": True},
    }
    svg = _render_simple_svg(flint_spec["chart_spec"]["title"], flint_spec["chart_spec"]["subtitle"], [f"Sample size N = {int(n)}", f"Event prevalence = {prevalence:.3f}"])
    return flint_spec, {"prevalence": round(prevalence, 4)}, svg


def _compute_cic_curve(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    y_col, p_col = cols.get("label", "y"), cols.get("prob", "prob")
    _require_columns(df, [y_col, p_col])
    y = df[y_col].astype(int).to_numpy()
    p = np.clip(df[p_col].astype(float).to_numpy(), 0.0, 1.0)
    n = float(len(y))
    thresholds = np.linspace(0.05, 0.90, 35)
    rows: list[dict[str, Any]] = []
    for pt in thresholds:
        pred_pos = p >= pt
        high_risk = float(np.sum(pred_pos)) / n * 1000.0
        true_pos = float(np.sum(pred_pos & (y == 1))) / n * 1000.0
        rows.append({"threshold": round(float(pt), 4), "count_per_1000": round(high_risk, 2), "series": "Number High Risk"})
        rows.append({"threshold": round(float(pt), 4), "count_per_1000": round(true_pos, 2), "series": "Number High Risk with Event"})
    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Line Chart",
            "title": str(req.get("title") or "临床影响曲线 (CIC)"),
            "subtitle": "每 1,000 例人群高危检出与真实事件数",
            "encodings": {"x": "threshold", "y": "count_per_1000", "color": "series"},
        },
        "options": {"addTooltips": True},
    }
    svg = _render_simple_svg(flint_spec["chart_spec"]["title"], flint_spec["chart_spec"]["subtitle"], [f"Sample size N = {int(n)}"])
    return flint_spec, {"sample_size": int(n)}, svg


def _rcs_basis(x: np.ndarray, knots: np.ndarray) -> np.ndarray:
    """Harrell restricted cubic spline basis with k knots -> (k-1) columns."""
    k = len(knots)
    cols = [x]
    scale = (knots[-1] - knots[0]) ** 2
    denom_last = knots[-1] - knots[-2]
    for j in range(k - 2):
        t_j = knots[j]
        term = (
            np.maximum(x - t_j, 0.0) ** 3
            - np.maximum(x - knots[-2], 0.0) ** 3 * (knots[-1] - t_j) / denom_last
            + np.maximum(x - knots[-1], 0.0) ** 3 * (knots[-2] - t_j) / denom_last
        ) / max(scale, 1e-12)
        cols.append(term)
    return np.column_stack(cols)


def _compute_rcs_curve(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    exp_col = cols.get("exposure", "x")
    model_type = str(req.get("model_type") or "logistic")
    if model_type == "cox":
        t_col, e_col = cols.get("time", "time"), cols.get("event", "event")
        _require_columns(df, [exp_col, t_col, e_col])
    else:
        y_col = cols.get("outcome", "y")
        _require_columns(df, [exp_col, y_col])

    x = df[exp_col].astype(float).to_numpy()
    knots = np.quantile(x, [0.10, 0.50, 0.90])
    if knots[2] <= knots[0]:
        raise StatChartInputError("RCS 暴露变量方差过小，无法构造有效节点")
    basis = _rcs_basis(x, knots)

    if model_type == "cox":
        beta, cov = _fit_cox_ph_mle(basis, df[cols.get("time", "time")].astype(float).to_numpy(), df[cols.get("event", "event")].astype(int).to_numpy())
        coef_beta = beta
        coef_cov = cov
        measure = "HR"
    else:
        beta, cov = _fit_logistic_mle(basis, df[cols.get("outcome", "y")].astype(float).to_numpy())
        coef_beta = beta[1:]
        coef_cov = cov[1:, 1:]
        measure = "OR"

    x_ref = float(np.median(x))
    ref_b = _rcs_basis(np.array([x_ref]), knots)[0]
    grid = np.linspace(float(np.quantile(x, 0.02)), float(np.quantile(x, 0.98)), 40)
    grid_b = _rcs_basis(grid, knots)
    rows: list[dict[str, Any]] = []
    for x_val, b_vec in zip(grid, grid_b):
        diff = b_vec - ref_b
        log_est = float(diff @ coef_beta)
        se = float(math.sqrt(max(float(diff @ coef_cov @ diff), 0.0)))
        rows.append({
            "exposure": round(float(x_val), 5),
            "estimate": round(math.exp(log_est), 5),
            "ci_low": round(math.exp(log_est - 1.95996398454 * se), 5),
            "ci_high": round(math.exp(log_est + 1.95996398454 * se), 5),
            "series": f"{measure} (95% CI)",
        })

    # Non-linearity Wald test on spline terms beyond linear term
    nl_beta = coef_beta[1:]
    nl_cov = coef_cov[1:, 1:]
    wald_nl = float(nl_beta @ np.linalg.pinv(nl_cov) @ nl_beta) if len(nl_beta) > 0 else 0.0
    p_nonlin = float(1.0 - stats.chi2.cdf(wald_nl, max(1, len(nl_beta))))

    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Range Area Chart",
            "title": str(req.get("title") or f"限制性立方样条 ({model_type.upper()} RCS)"),
            "subtitle": f"Ref {exp_col} = {x_ref:.3f} ({measure}=1.0) · P for nonlinearity = {p_nonlin:.4f}",
            "encodings": {"x": "exposure", "y": "ci_low", "y2": "ci_high", "color": "series"},
        },
        "options": {"addTooltips": True},
    }
    svg = _render_simple_svg(flint_spec["chart_spec"]["title"], flint_spec["chart_spec"]["subtitle"], [f"Knots: {np.round(knots, 3).tolist()}", f"P_nonlinearity = {p_nonlin:.4f}"])
    return flint_spec, {"reference": x_ref, "knots": knots.tolist(), "p_nonlinearity": round(p_nonlin, 6)}, svg


def _compute_bland_altman(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    a_col, b_col = cols.get("method_a", "method_a"), cols.get("method_b", "method_b")
    _require_columns(df, [a_col, b_col])
    a = df[a_col].astype(float).to_numpy()
    b = df[b_col].astype(float).to_numpy()
    mean_ab = 0.5 * (a + b)
    diff_ab = a - b
    bias = float(np.mean(diff_ab))
    sd = float(np.std(diff_ab, ddof=1)) if len(diff_ab) > 1 else 0.0
    loa_lo = bias - 1.96 * sd
    loa_hi = bias + 1.96 * sd
    rows = [{"mean": round(float(m), 5), "diff": round(float(d), 5)} for m, d in zip(mean_ab, diff_ab)]
    flint_spec = {
        "data": {"values": rows},
        "chart_spec": {
            "chartType": "Scatter Plot",
            "title": str(req.get("title") or "Bland-Altman 一致性分析图"),
            "subtitle": f"Bias = {bias:.3f}, 95% LoA = [{loa_lo:.3f}, {loa_hi:.3f}]",
            "encodings": {"x": "mean", "y": "diff"},
        },
        "updates": [
            {
                "id": "ba-ref-lines",
                "ops": [
                    {"op": "reference-line", "axis": "y", "value": round(bias, 4), "label": f"Bias ({bias:.3f})"},
                    {"op": "reference-line", "axis": "y", "value": round(loa_hi, 4), "label": f"+1.96 SD ({loa_hi:.3f})"},
                    {"op": "reference-line", "axis": "y", "value": round(loa_lo, 4), "label": f"-1.96 SD ({loa_lo:.3f})"},
                ],
            }
        ],
        "options": {"addTooltips": True},
    }
    min_m, max_m = float(np.min(mean_ab)), float(np.max(mean_ab))
    svg = _render_vector_svg(
        flint_spec["chart_spec"]["title"],
        flint_spec["chart_spec"]["subtitle"],
        [
            ("Bias", [(min_m, bias), (max_m, bias)]),
            ("+1.96 SD", [(min_m, loa_hi), (max_m, loa_hi)]),
            ("-1.96 SD", [(min_m, loa_lo), (max_m, loa_lo)]),
        ],
        x_label="Mean of Two Methods",
        y_label="Difference (A - B)",
        notes=[f"Bias={bias:.4f}", f"SD={sd:.4f}", f"LoA=[{loa_lo:.4f}, {loa_hi:.4f}]"],
    )
    return flint_spec, {"bias": round(bias, 5), "sd": round(sd, 5), "loa_lower": round(loa_lo, 5), "loa_upper": round(loa_hi, 5)}, svg


# ---------------------------------------------------------------------------
# 4. Logistic & Cox Nomograms
# ---------------------------------------------------------------------------

def _build_nomogram_design(df: pd.DataFrame, pred_cols: Sequence[str], cat_cols: set[str]) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Encode continuous (mean-centered) and categorical (dummy-coded) predictors."""
    design_cols: list[np.ndarray] = []
    meta: list[dict[str, Any]] = []
    for name in pred_cols:
        series = df[name]
        is_cat = name in cat_cols or not pd.api.types.is_numeric_dtype(series)
        if is_cat:
            levels = sorted({str(v) for v in series.dropna()})
            if len(levels) < 2:
                raise StatChartInputError(f"分类变量 {name} 至少需要 2 个水平")
            indices: list[tuple[str, int]] = []
            for lvl in levels[1:]:
                col_idx = len(design_cols)
                design_cols.append((series.astype(str) == lvl).astype(float).to_numpy())
                indices.append((lvl, col_idx))
            meta.append({"kind": "categorical", "name": name, "ref_level": levels[0], "dummy_indices": indices})
        else:
            vals = series.astype(float).to_numpy()
            mean_v = float(np.mean(vals))
            c_min, c_max = float(np.min(vals)), float(np.max(vals))
            if c_max <= c_min:
                c_max = c_min + 1.0
            col_idx = len(design_cols)
            design_cols.append(vals - mean_v)
            meta.append({"kind": "continuous", "name": name, "col_idx": col_idx, "min": c_min, "max": c_max, "mean": mean_v})
    return np.column_stack(design_cols), meta


def _materialize_nomogram_predictors(meta: Sequence[dict[str, Any]], coefs: np.ndarray) -> list[dict[str, Any]]:
    predictors_out: list[dict[str, Any]] = []
    for item in meta:
        if item["kind"] == "continuous":
            predictors_out.append({
                "name": item["name"],
                "label": item["name"],
                "kind": "continuous",
                "min": round(item["min"], 4),
                "max": round(item["max"], 4),
                "defaultValue": round(item["mean"], 4),
                "coefficient": round(float(coefs[item["col_idx"]]), 6),
                "reference": round(item["mean"], 4),
            })
        else:
            levels = [{"value": item["ref_level"], "label": item["ref_level"], "coefficient": 0.0}]
            for lvl, idx in item["dummy_indices"]:
                levels.append({"value": lvl, "label": lvl, "coefficient": round(float(coefs[idx]), 6)})
            predictors_out.append({
                "name": item["name"],
                "label": item["name"],
                "kind": "categorical",
                "defaultValue": item["ref_level"],
                "levels": levels,
            })
    return predictors_out


def _compute_nomogram(df: pd.DataFrame, req: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    cols = req.get("columns") or {}
    model_type = str(req.get("model_type") or "logistic")
    pred_cols = list(cols.get("predictors") or [])
    cat_cols = set(cols.get("categorical_predictors") or [])
    if not pred_cols:
        raise StatChartInputError("Nomogram 必须提供至少一个 predictors 列")

    if model_type == "cox":
        t_col, e_col = cols.get("time", "time"), cols.get("event", "event")
        _require_columns(df, [t_col, e_col, *pred_cols])
    else:
        y_col = cols.get("outcome", "y")
        _require_columns(df, [y_col, *pred_cols])

    X_design, meta = _build_nomogram_design(df, pred_cols, cat_cols)

    if model_type == "logistic":
        y = df[cols.get("outcome", "y")].astype(float).to_numpy()
        beta, _ = _fit_logistic_mle(X_design, y)
        intercept = float(beta[0])
        coefs = beta[1:]
        predictors_out = _materialize_nomogram_predictors(meta, coefs)
        payload: dict[str, Any] = {
            "kind": "nomogram",
            "modelType": "logistic",
            "outcomeLabel": str(req.get("outcome_label") or "预测事件概率"),
            "intercept": round(intercept, 6),
            "predictors": predictors_out,
            "maxAxisPoints": 100,
        }
        summary = {"model_type": "logistic", "intercept": round(intercept, 6), "predictors": [p["name"] for p in predictors_out]}
    else:
        times = df[cols.get("time", "time")].astype(float).to_numpy()
        events = df[cols.get("event", "event")].astype(int).to_numpy()
        coefs, _ = _fit_cox_ph_mle(X_design, times, events)
        eta = np.clip(X_design @ coefs, -20.0, 20.0)
        exp_eta = np.exp(eta)
        event_times = np.sort(np.unique(times[events == 1]))
        h0_steps: list[tuple[float, float]] = []
        cum_h0 = 0.0
        for t_i in event_times:
            d_i = float(np.sum((times == t_i) & (events == 1)))
            risk_sum = float(np.sum(exp_eta[times >= t_i]))
            if risk_sum > 0:
                cum_h0 += d_i / risk_sum
            h0_steps.append((float(t_i), cum_h0))

        horizons_raw = req.get("horizons") or [float(np.quantile(times, 0.33)), float(np.quantile(times, 0.66))]
        baseline_survivals: list[dict[str, Any]] = []
        for h_t in horizons_raw:
            h_f = float(h_t)
            h_at = 0.0
            for t_i, ch in h0_steps:
                if t_i <= h_f:
                    h_at = ch
                else:
                    break
            s0 = float(min(max(math.exp(-h_at), 1e-4), 1.0 - 1e-4))
            baseline_survivals.append({
                "label": f"t = {h_f:g} 生存概率",
                "time": h_f,
                "baselineSurvival": round(s0, 6),
            })

        predictors_out = _materialize_nomogram_predictors(meta, coefs)
        payload = {
            "kind": "nomogram",
            "modelType": "cox",
            "outcomeLabel": str(req.get("outcome_label") or "预测生存概率"),
            "intercept": 0.0,
            "baselineSurvivals": baseline_survivals,
            "predictors": predictors_out,
            "maxAxisPoints": 100,
        }
        summary = {
            "model_type": "cox",
            "predictors": [p["name"] for p in predictors_out],
            "baseline_survivals": baseline_survivals,
        }

    svg = _render_simple_svg(
        str(req.get("title") or f"{model_type.upper()} Nomogram"),
        "Fitted coefficients (reproducible Python MLE)",
        [
            f"{p['label']}: beta={p['coefficient']:.4f} [{p['min']}, {p['max']}]"
            if p["kind"] == "continuous"
            else f"{p['label']}: levels={[lv['label'] for lv in p['levels']]}"
            for p in predictors_out
        ],
    )
    return payload, summary, svg


# ---------------------------------------------------------------------------
# Optional R runner + Main dispatcher
# ---------------------------------------------------------------------------

def _build_r_script_source(family: str, data_path: Path, req: Mapping[str, Any], svg_path: Path) -> str:
    cols = req.get("columns") or {}
    if family == "meta_forest":
        mode = str(req.get("mode") or "single_rate")
        model = str(req.get("model") or "random")
        label_col = cols.get("label", "study")
        ev_col = cols.get("events", cols.get("events_t", "events"))
        n_col = cols.get("n", cols.get("n_t", "n"))
        return (
            "suppressPackageStartupMessages({ library(meta); library(jsonlite) })\n"
            "args <- commandArgs(trailingOnly = TRUE)\n"
            "df <- read.csv(args[1], stringsAsFactors = FALSE)\n"
            f'fit <- metaprop(event = df[["{ev_col}"]], n = df[["{n_col}"]], studlab = df[["{label_col}"]], sm = "PLOGIT")\n'
            f'svg("{svg_path.as_posix()}", width = 7.2, height = 4.4); forest(fit); dev.off()\n'
            "rows <- lapply(seq_len(nrow(df)), function(i) list(\n"
            f'  label = as.character(df[["{label_col}"]][i]),\n'
            "  effect = plogis(fit$TE[i]), ciLow = plogis(fit$lower[i]), ciHigh = plogis(fit$upper[i]),\n"
            f'  weight = round(100 * fit$w.{"random" if model == "random" else "common"}[i] / sum(fit$w.{"random" if model == "random" else "common"}), 3)\n'
            "))\n"
            "out <- list(\n"
            f'  kind = "meta_forest", mode = "{mode}", effectMeasure = "Proportion", nullValue = 0, logScale = FALSE,\n'
            "  rows = rows,\n"
            "  pooled = list(\n"
            f'    label = "R meta ({model})", effect = plogis(fit$TE.{"random" if model == "random" else "common"}),\n'
            f'    ciLow = plogis(fit$lower.{"random" if model == "random" else "common"}),\n'
            f'    ciHigh = plogis(fit$upper.{"random" if model == "random" else "common"}),\n'
            f'    model = "{model}", i2 = round(fit$I2 * 100, 2), qStat = fit$Q, qP = fit$pval.Q, tau2 = fit$tau2\n'
            "  )\n"
            ")\n"
            "write_json(out, args[2], auto_unbox = TRUE, pretty = TRUE)\n"
        )
    raise StatChartInputError(f"{family} 尚未实现 engine='r'；R 引擎仅支持 meta_forest")


def _run_r_script(rscript_bin: str, family: str, data_path: Path, req: Mapping[str, Any], out_dir: Path) -> tuple[dict[str, Any], Path, str, Path]:
    script_path = out_dir / f"{family}_run.R"
    result_json = out_dir / f"{family}_r_result.json"
    svg_path = out_dir / f"{family}_r.svg"
    r_code = _build_r_script_source(family, data_path, req, svg_path)
    script_path.write_text(r_code, encoding="utf-8")
    proc = subprocess.run(
        [rscript_bin, str(script_path), str(data_path), str(result_json)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if proc.returncode != 0 or not result_json.is_file():
        raise MissingStatRuntimeError(
            f"Rscript 执行失败（code={proc.returncode}）：{proc.stderr.strip() or '未生成结构化结果文件'}"
        )
    return json.loads(result_json.read_text(encoding="utf-8")), script_path, r_code, svg_path


def _assemble_analysis_chart_envelope(
    *,
    request: Mapping[str, Any],
    family: str,
    renderer: str,
    computed: dict[str, Any],
    provenance: dict[str, Any],
    svg_path: Path,
    svg_text: str,
) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "id": str(request.get("id") or f"stat-{family}"),
        "title": str(
            request.get("title")
            or (computed.get("chart_spec", {}).get("title") if renderer == "flint" else family)
        ),
        "renderer": renderer,
        **({"model_payload": computed} if renderer in ("meta_forest", "nomogram") else {"flint_spec": computed}),
        "provenance": provenance,
        "publication_asset": {
            "svg_path": str(svg_path),
            "svg_content": svg_text,
            "dpi": 300,
            "width_mm": 180,
            "height_mm": 105,
        },
    }


def _write_reproducible_python_script(
    out_dir: Path,
    family: str,
    req: Mapping[str, Any],
    *,
    data_sha256: str,
    engine_version: str,
    packages: Sequence[str],
) -> tuple[Path, str]:
    script_path = out_dir / f"{family}_repro.py"
    req_literal = json.dumps(dict(req), ensure_ascii=False, indent=2)
    packages_literal = json.dumps(list(packages), ensure_ascii=False)
    code = (
        "#!/usr/bin/env python3\n"
        f'"""Reproducible Python statistical chart script ({family}, ADR 0036)."""\n'
        "import hashlib\n"
        "import json\n"
        "from pathlib import Path\n\n"
        f"EXPECTED_DATA_SHA256 = {json.dumps(data_sha256)}\n"
        f"EXPECTED_ENGINE_VERSION = {json.dumps(engine_version)}\n"
        f"EXPECTED_PACKAGES = json.loads({json.dumps(packages_literal)})\n"
        f"REQUEST = json.loads({json.dumps(req_literal)})\n\n"
        "def _verify_data_sha256(path: Path, expected: str) -> None:\n"
        "    digest = hashlib.sha256()\n"
        "    with path.open('rb') as fh:\n"
        "        for chunk in iter(lambda: fh.read(65536), b''):\n"
        "            digest.update(chunk)\n"
        "    actual = digest.hexdigest()\n"
        "    if actual != expected:\n"
        "        raise SystemExit(\n"
        "            f'Input data_sha256 mismatch for {path}: expected {expected}, got {actual}'\n"
        "        )\n\n"
        "if __name__ == '__main__':\n"
        "    _verify_data_sha256(Path(str(REQUEST['data_path'])).resolve(), EXPECTED_DATA_SHA256)\n"
        "    from pipeline.stat_charts import run_statistical_chart\n"
        "    result = run_statistical_chart(REQUEST, output_dir=Path(__file__).parent)\n"
        "    print(json.dumps(result['analysis_chart'], ensure_ascii=False, indent=2))\n"
    )
    script_path.write_text(code, encoding="utf-8")
    return script_path, code


def run_statistical_chart(
    request: Mapping[str, Any],
    *,
    output_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Execute one deterministic statistical chart request and return `StatisticalChartResult`."""
    family = str(request.get("chart_family") or "").strip()
    if family not in CHART_FAMILIES:
        raise StatChartInputError(f"不支持的统计图表类型：{family}")

    data_path_raw = request.get("data_path")
    if not data_path_raw:
        raise StatChartInputError("StatisticalChartRequest 必须提供 data_path")
    data_path = Path(str(data_path_raw)).resolve()
    df = _load_table(data_path)
    data_sha256 = _sha256_file(data_path)

    out_dir = Path(output_dir) if output_dir else Path(tempfile.mkdtemp(prefix="phytory-stat-"))
    out_dir.mkdir(parents=True, exist_ok=True)

    engine_pref = str(request.get("engine") or "auto").lower()
    if engine_pref not in ("auto", "python", "r"):
        raise StatChartInputError(f"不支持的统计引擎选项：{engine_pref}")
    if engine_pref == "r" and family != "meta_forest":
        raise StatChartInputError(f"{family} 尚未实现 engine='r'；R 引擎仅支持 meta_forest")

    dataset_source = str(request.get("dataset_source") or "user_file")
    if dataset_source not in ("user_file", "workspace", "frozen_dataset"):
        dataset_source = "user_file"

    if engine_pref == "r":
        r_probe = detect_r_runtime(["meta"])
        if not r_probe["available"]:
            reason = r_probe.get("reason")
            raise MissingStatRuntimeError(f"已显式要求使用 R 引擎，但环境不可用：{reason}")
        r_payload, script_path, script_text, r_svg_path = _run_r_script(r_probe["rscript"], family, data_path, request, out_dir)
        renderer = "meta_forest"
        if not r_svg_path.is_file():
            raise MissingStatRuntimeError(f"R 引擎未生成 {family} SVG，无法返回统计图表")
        svg_text = r_svg_path.read_text(encoding="utf-8")
        svg_path = r_svg_path
        provenance = {
            "stat_engine": "r",
            "engine_version": r_probe["r_version"] or "R",
            "script_ref": str(script_path),
            "script_content": script_text,
            "data_sha256": data_sha256,
            "dataset_source": dataset_source,
            "packages": [f"{k}=={v}" for k, v in r_probe["installed"].items()],
        }
        analysis_chart = _assemble_analysis_chart_envelope(
            request=request,
            family=family,
            renderer=renderer,
            computed=r_payload,
            provenance=provenance,
            svg_path=svg_path,
            svg_text=svg_text,
        )
        return {"analysis_chart": analysis_chart, "summary": {"engine": "r"}, "script_path": str(script_path), "svg_path": str(svg_path)}

    dispatch = {
        "meta_forest": ("meta_forest", _compute_meta_forest),
        "km_survival": ("flint", _compute_km_survival),
        "roc_curve": ("flint", _compute_roc_curve),
        "pr_curve": ("flint", _compute_pr_curve),
        "calibration_curve": ("flint", _compute_calibration_curve),
        "dca_curve": ("flint", _compute_dca_curve),
        "cic_curve": ("flint", _compute_cic_curve),
        "rcs_curve": ("flint", _compute_rcs_curve),
        "bland_altman": ("flint", _compute_bland_altman),
        "nomogram": ("nomogram", _compute_nomogram),
    }
    renderer, fn = dispatch[family]
    computed, summary, svg_text = fn(df, request)
    engine_version = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    packages = _python_packages()
    resolved_request = {**dict(request), "data_path": str(data_path)}
    script_path, script_text = _write_reproducible_python_script(
        out_dir,
        family,
        resolved_request,
        data_sha256=data_sha256,
        engine_version=engine_version,
        packages=packages,
    )
    svg_path = out_dir / f"{family}.svg"
    svg_path.write_text(svg_text, encoding="utf-8")

    provenance = {
        "stat_engine": "python",
        "engine_version": engine_version,
        "script_ref": str(script_path),
        "script_content": script_text,
        "data_sha256": data_sha256,
        "dataset_source": dataset_source,
        "packages": packages,
    }
    analysis_chart = _assemble_analysis_chart_envelope(
        request=request,
        family=family,
        renderer=renderer,
        computed=computed,
        provenance=provenance,
        svg_path=svg_path,
        svg_text=svg_text,
    )
    return {
        "analysis_chart": analysis_chart,
        "summary": summary,
        "script_path": str(script_path),
        "svg_path": str(svg_path),
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run deterministic Python/R clinical statistical chart modeling.")
    parser.add_argument("--request-json", required=True, help="JSON string or @file path for StatisticalChartRequest.")
    parser.add_argument("--output-dir", default=None, help="Directory for reproducible script and SVG outputs.")
    args = parser.parse_args(argv)
    raw = args.request_json
    if raw.startswith("@"):
        req = json.loads(Path(raw[1:]).read_text(encoding="utf-8"))
    else:
        req = json.loads(raw)
    result = run_statistical_chart(req, output_dir=args.output_dir)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
