#!/usr/bin/env python3
"""Read-only CPython 3.13 runtime smoke verification (#331 D4 / ADR 0040 / ADR 0043).

Must remain domain-neutral (zero maize identifiers) and execute cleanly under `-I -B`
with the managed runtime directory locked read-only.
"""
from __future__ import annotations

import argparse
import importlib
import importlib.metadata
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REQUIRED_MODULES = [
    "numpy",
    "pandas",
    "scipy",
    "sklearn",
    "duckdb",
    "fastapi",
    "uvicorn",
    "jsonschema",
    "docx",
    "openpyxl",
    "pptx",
    "PIL",
    "lxml",
]


def verify_isolated_imports() -> dict:
    assert sys.version_info[:2] == (3, 13), f"Expected Python 3.13, got {sys.version}"
    assert sys.dont_write_bytecode is True, "Expected sys.dont_write_bytecode == True (-B)"

    try:
        import pyarrow  # noqa: F401
    except ModuleNotFoundError:
        pyarrow_absent = True
    else:
        raise AssertionError("pyarrow must NOT be present in the desktop runtime")

    loaded = {}
    for mod_name in REQUIRED_MODULES:
        importlib.import_module(mod_name)
        loaded[mod_name] = "ok"
    loaded["jsonschema"] = importlib.metadata.version("jsonschema")

    return {
        "pythonVersion": sys.version.split()[0],
        "pyarrowAbsent": pyarrow_absent,
        "loadedCount": len(loaded),
        "distCount": len(list(importlib.metadata.distributions())),
    }


def verify_duckdb_parquet_probe(repo_root: Path, work_dir: Path) -> dict:
    import duckdb

    parquet_path = work_dir / "neutral_multi_rg.parquet"
    con = duckdb.connect(":memory:")
    try:
        con.execute(
            """
            COPY (
                SELECT
                    i AS sample_id,
                    'REC_' || lpad(CAST(i AS VARCHAR), 5, '0') AS record_id,
                    CAST(i * 0.25 AS DOUBLE) AS metric_val,
                    (i % 2 = 0) AS is_treated,
                    DATE '2026-01-01' + INTERVAL (i % 30) DAY AS measured_date
                FROM range(0, 250) t(i)
            ) TO ? (FORMAT PARQUET, ROW_GROUP_SIZE 100, COMPRESSION ZSTD)
            """,
            [str(parquet_path)],
        )
    finally:
        con.close()

    probe_script = repo_root / "workbench" / "dsh" / "db-probe.py"
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(probe_script), "--engine", "parquet", "--path", str(parquet_path)],
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    tables = payload.get("tables") or []
    assert len(tables) == 1, f"Expected 1 table, got {len(tables)}"
    table = tables[0]
    assert table.get("rowCount") == 250, f"Expected rowCount=250, got {table.get('rowCount')}"
    col_names = [c["name"] for c in table.get("columns", [])]
    assert col_names == ["sample_id", "record_id", "metric_val", "is_treated", "measured_date"], col_names
    return {"rowCount": table["rowCount"], "columns": col_names}


def verify_stat_charts(repo_root: Path, work_dir: Path) -> list[dict]:
    sys.path.insert(0, str(repo_root))
    from pipeline.stat_charts import run_statistical_chart

    km_csv = work_dir / "km.csv"
    km_csv.write_text(
        "\n".join([
            "time,event,group",
            "5,1,GroupA", "8,1,GroupA", "12,0,GroupA", "15,1,GroupA", "18,1,GroupA", "25,1,GroupA",
            "10,0,GroupB", "14,1,GroupB", "19,0,GroupB", "24,1,GroupB", "28,0,GroupB", "36,0,GroupB",
        ]) + "\n",
        encoding="utf-8",
    )
    roc_csv = work_dir / "roc.csv"
    roc_csv.write_text(
        "\n".join([
            "label,score",
            "0,0.12", "0,0.22", "0,0.31", "0,0.44", "0,0.52",
            "1,0.61", "1,0.74", "1,0.82", "1,0.91", "1,0.88",
        ]) + "\n",
        encoding="utf-8",
    )
    meta_csv = work_dir / "meta.csv"
    meta_csv.write_text(
        "\n".join([
            "study,events_t,n_t,events_c,n_c",
            "TrialA,18,50,10,50",
            "TrialB,24,60,12,60",
            "TrialC,15,45,11,45",
        ]) + "\n",
        encoding="utf-8",
    )

    out_dir = work_dir / "stat-out"
    out_dir.mkdir(parents=True, exist_ok=True)
    cases = [
        {
            "chart_family": "km_survival",
            "data_path": str(km_csv),
            "columns": {"time": "time", "event": "event", "group": "group"},
            "engine": "auto",
            "title": "KM Runtime Smoke",
        },
        {
            "chart_family": "roc_curve",
            "data_path": str(roc_csv),
            "columns": {"label": "label", "score": "score"},
            "engine": "auto",
            "title": "ROC Runtime Smoke",
        },
        {
            "chart_family": "meta_forest",
            "data_path": str(meta_csv),
            "mode": "two_arm_rate",
            "columns": {"label": "study", "events_t": "events_t", "n_t": "n_t", "events_c": "events_c", "n_c": "n_c"},
            "engine": "auto",
            "title": "Meta Forest Runtime Smoke",
        },
    ]

    results = []
    for req in cases:
        res = run_statistical_chart(req, output_dir=str(out_dir))
        ac = res["analysis_chart"]
        pub_asset = ac.get("publication_asset") or {}
        svg = pub_asset.get("svg_content") or ""
        svg_path = res.get("svg_path") or pub_asset.get("svg_path")
        script_path = res.get("script_path")
        assert len(svg) > 100, f"Expected non-empty SVG for {req['chart_family']}"
        assert svg_path and Path(svg_path).is_file(), f"Missing SVG file for {req['chart_family']}"
        assert script_path and Path(script_path).is_file(), f"Missing _repro.py for {req['chart_family']}"
        results.append({
            "family": req["chart_family"],
            "statEngine": ac.get("provenance", {}).get("stat_engine"),
            "svgBytes": len(svg),
        })
    return results


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo-root", required=True)
    args = parser.parse_args()
    repo_root = Path(args.repo_root).resolve()

    with tempfile.TemporaryDirectory(prefix="phytory-runtime-smoke-") as tmp:
        work_dir = Path(tmp)
        report = {
            "ok": True,
            "cwd": os.getcwd(),
            "imports": verify_isolated_imports(),
            "dbProbe": verify_duckdb_parquet_probe(repo_root, work_dir),
            "statCharts": verify_stat_charts(repo_root, work_dir),
        }
    sys.stdout.write(json.dumps(report, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
