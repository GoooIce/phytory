"""TDD tests for S2 (#300): deterministic Python + optional R clinical statistical engine."""
from __future__ import annotations

import json
import math
import os
import stat
import subprocess
import sys
from pathlib import Path
from unittest import mock

import numpy as np
import pandas as pd
import pytest

from pipeline import stat_charts as SC


def _write_csv(tmp_path: Path, name: str, df: pd.DataFrame) -> Path:
    path = tmp_path / name
    df.to_csv(path, index=False)
    return path


def _assert_valid_envelope(result: dict, expected_renderer: str, expected_engine: str = "python") -> None:
    payload = result["analysis_chart"]
    assert payload["schema_version"] == "analysis-chart/1"
    assert payload["renderer"] == expected_renderer
    prov = payload["provenance"]
    assert prov["stat_engine"] == expected_engine
    assert len(prov["data_sha256"]) == 64
    assert prov["script_ref"]
    assert Path(prov["script_ref"]).is_file()
    assert prov["dataset_source"] in ("user_file", "workspace", "frozen_dataset")
    assert isinstance(prov["packages"], list) and len(prov["packages"]) >= 1
    asset = payload["publication_asset"]
    assert "<svg" in asset["svg_content"]
    assert Path(asset["svg_path"]).read_text(encoding="utf-8") == asset["svg_content"]
    assert result["svg_path"] == asset["svg_path"]


def test_meta_analysis_fixed_and_random_effects_all_modes(tmp_path: Path) -> None:
    # Two-arm binary rate (OR)
    df_two_arm = pd.DataFrame([
        {"study": "S1", "events_t": 20, "n_t": 100, "events_c": 35, "n_c": 100, "subgroup": "A"},
        {"study": "S2", "events_t": 15, "n_t": 80, "events_c": 28, "n_c": 80, "subgroup": "A"},
        {"study": "S3", "events_t": 30, "n_t": 120, "events_c": 32, "n_c": 120, "subgroup": "B"},
    ])
    csv_path = _write_csv(tmp_path, "meta_two_arm.csv", df_two_arm)
    res = SC.run_statistical_chart(
        {
            "chart_family": "meta_forest",
            "mode": "two_arm_rate",
            "model": "random",
            "data_path": str(csv_path),
            "dataset_source": "user_file",
            "title": "两臂二分类 Meta 森林图",
            "columns": {
                "label": "study",
                "events_t": "events_t",
                "n_t": "n_t",
                "events_c": "events_c",
                "n_c": "n_c",
                "subgroup": "subgroup",
            },
        },
        output_dir=tmp_path / "out",
    )
    _assert_valid_envelope(res, "meta_forest")
    mp = res["analysis_chart"]["model_payload"]
    assert mp["mode"] == "two_arm_rate"
    assert mp["logScale"] is True
    assert len(mp["rows"]) == 3
    assert abs(sum(r["weight"] for r in mp["rows"]) - 100.0) < 0.2
    assert 0.3 < mp["pooled"]["effect"] < 1.0
    assert mp["pooled"]["ciLow"] < mp["pooled"]["effect"] < mp["pooled"]["ciHigh"]
    assert len(mp["subgroups"]) == 2
    assert "publication_asset" in res["analysis_chart"]
    assert "<svg" in res["analysis_chart"]["publication_asset"]["svg_content"]

    # Single-arm rate
    df_single_rate = pd.DataFrame([
        {"study": "R1", "events": 30, "n": 100},
        {"study": "R2", "events": 25, "n": 100},
        {"study": "R3", "events": 40, "n": 100},
    ])
    res_sr = SC.run_statistical_chart(
        {
            "chart_family": "meta_forest",
            "mode": "single_rate",
            "model": "fixed",
            "data_path": str(_write_csv(tmp_path, "single_rate.csv", df_single_rate)),
            "columns": {"label": "study", "events": "events", "n": "n"},
        },
        output_dir=tmp_path / "out",
    )
    _assert_valid_envelope(res_sr, "meta_forest")
    assert 0.25 < res_sr["analysis_chart"]["model_payload"]["pooled"]["effect"] < 0.40

    # Single-arm mean & Two-arm mean
    df_mean = pd.DataFrame([
        {"study": "M1", "mean_t": 12.0, "sd_t": 2.0, "n_t": 50, "mean_c": 10.0, "sd_c": 2.0, "n_c": 50},
        {"study": "M2", "mean_t": 14.0, "sd_t": 2.5, "n_t": 60, "mean_c": 11.5, "sd_c": 2.2, "n_c": 60},
    ])
    mean_csv = _write_csv(tmp_path, "mean.csv", df_mean)
    res_sm = SC.run_statistical_chart(
        {
            "chart_family": "meta_forest",
            "mode": "single_arm_mean",
            "data_path": str(mean_csv),
            "columns": {"label": "study", "mean": "mean_t", "sd": "sd_t", "n": "n_t"},
        },
        output_dir=tmp_path / "out",
    )
    _assert_valid_envelope(res_sm, "meta_forest")
    assert 12.0 < res_sm["analysis_chart"]["model_payload"]["pooled"]["effect"] < 14.0

    res_tm = SC.run_statistical_chart(
        {
            "chart_family": "meta_forest",
            "mode": "two_arm_mean",
            "data_path": str(mean_csv),
            "columns": {
                "label": "study",
                "mean_t": "mean_t",
                "sd_t": "sd_t",
                "n_t": "n_t",
                "mean_c": "mean_c",
                "sd_c": "sd_c",
                "n_c": "n_c",
            },
        },
        output_dir=tmp_path / "out",
    )
    _assert_valid_envelope(res_tm, "meta_forest")
    assert 1.5 < res_tm["analysis_chart"]["model_payload"]["pooled"]["effect"] < 3.0


def test_km_survival_matches_exact_product_limit_and_emits_flint_spec(tmp_path: Path) -> None:
    # Exact textbook KM check for group A: times [2, 4, 6, 8], events [1, 0, 1, 1]
    # t=2: S = 3/4 = 0.75; t=4 censored; t=6: S = 0.75 * 1/2 = 0.375; t=8: S = 0.0
    df = pd.DataFrame([
        {"time": 2, "event": 1, "group": "A"},
        {"time": 4, "event": 0, "group": "A"},
        {"time": 6, "event": 1, "group": "A"},
        {"time": 8, "event": 1, "group": "A"},
        {"time": 5, "event": 1, "group": "B"},
        {"time": 10, "event": 0, "group": "B"},
        {"time": 12, "event": 1, "group": "B"},
        {"time": 15, "event": 0, "group": "B"},
    ])
    res = SC.run_statistical_chart(
        {
            "chart_family": "km_survival",
            "data_path": str(_write_csv(tmp_path, "km.csv", df)),
            "columns": {"time": "time", "event": "event", "group": "group"},
        },
        output_dir=tmp_path / "out",
    )
    _assert_valid_envelope(res, "flint")
    rows = res["analysis_chart"]["flint_spec"]["data"]["values"]
    a_t2 = [r for r in rows if r["group"] == "A" and r["time"] == 2][0]
    a_t6 = [r for r in rows if r["group"] == "A" and r["time"] == 6][0]
    assert math.isclose(a_t2["survival"], 0.75, rel_tol=1e-6)
    assert math.isclose(a_t6["survival"], 0.375, rel_tol=1e-6)
    # Nelson-Aalen cumulative hazard: t=2 -> 1/4 = 0.25; t=6 -> 0.25 + 1/2 = 0.75
    assert math.isclose(a_t2["cum_hazard"], 0.25, rel_tol=1e-6)
    assert math.isclose(a_t6["cum_hazard"], 0.75, rel_tol=1e-6)
    assert res["summary"]["logrank_p"] is not None
    assert "A" in res["summary"]["risk_table"] and "B" in res["summary"]["risk_table"]


def test_roc_pr_calibration_dca_cic_rcs_bland_altman_and_nomogram(tmp_path: Path) -> None:
    rng = np.random.default_rng(42)
    n = 160
    x1 = rng.normal(0, 1, size=n)
    x2 = rng.normal(0, 1, size=n)
    logits = -0.3 + 1.4 * x1 - 0.8 * x2 + 0.35 * (x1 ** 2)
    probs = 1.0 / (1.0 + np.exp(-logits))
    y = (rng.uniform(0, 1, size=n) < probs).astype(int)
    m1 = 10.0 + x1 * 2.0 + rng.normal(0, 0.2, size=n)
    m2 = m1 + 0.5 + rng.normal(0, 0.4, size=n)
    surv_time = rng.exponential(scale=np.exp(-0.5 * x1 + 2.5))
    surv_event = (surv_time < 18.0).astype(int)
    surv_time = np.minimum(surv_time, 18.0)

    df = pd.DataFrame({
        "y": y,
        "score1": probs,
        "score2": 1.0 / (1.0 + np.exp(-0.6 * x1)),
        "x1": x1,
        "x2": x2,
        "m1": m1,
        "m2": m2,
        "time": surv_time,
        "event": surv_event,
    })
    csv_path = _write_csv(tmp_path, "clinical.csv", df)
    out_dir = tmp_path / "out"

    # ROC multi-marker + opt-in OOF combined model + 95% CI + time-dependent survival ROC
    roc = SC.run_statistical_chart(
        {
            "chart_family": "roc_curve",
            "include_combined": True,
            "data_path": str(csv_path),
            "columns": {"label": "y", "scores": ["score1", "score2"]},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(roc, "flint")
    assert roc["summary"]["auc"]["score1"] > 0.70
    assert "Combined Model (5-fold OOF)" in roc["summary"]["auc"]
    assert roc["summary"]["auc_ci"]["score1"][0] < roc["summary"]["auc"]["score1"] < roc["summary"]["auc_ci"]["score1"][1]

    surv_roc = SC.run_statistical_chart(
        {
            "chart_family": "roc_curve",
            "horizon": 10.0,
            "data_path": str(csv_path),
            "columns": {"time": "time", "event": "event", "scores": ["x1"]},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(surv_roc, "flint")
    assert 0.0 <= surv_roc["summary"]["auc"]["x1"] <= 1.0

    # PR curve
    pr = SC.run_statistical_chart(
        {
            "chart_family": "pr_curve",
            "data_path": str(csv_path),
            "columns": {"label": "y", "scores": ["score1"]},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(pr, "flint")
    assert pr["summary"]["ap"]["score1"] > 0.60

    # Calibration curve (Logistic & Cox)
    cal = SC.run_statistical_chart(
        {
            "chart_family": "calibration_curve",
            "data_path": str(csv_path),
            "columns": {"label": "y", "prob": "score1"},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(cal, "flint")
    assert 0.0 <= cal["summary"]["brier_score"] <= 0.5

    cal_cox = SC.run_statistical_chart(
        {
            "chart_family": "calibration_curve",
            "model_type": "cox",
            "horizon": 10.0,
            "data_path": str(csv_path),
            "columns": {"time": "time", "event": "event", "prob": "score1"},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(cal_cox, "flint")
    assert cal_cox["summary"]["model_type"] == "cox"

    # DCA & CIC
    dca = SC.run_statistical_chart(
        {
            "chart_family": "dca_curve",
            "data_path": str(csv_path),
            "columns": {"label": "y", "prob": "score1"},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(dca, "flint")
    assert any(r["strategy"] == "Model" for r in dca["analysis_chart"]["flint_spec"]["data"]["values"])

    cic = SC.run_statistical_chart(
        {
            "chart_family": "cic_curve",
            "data_path": str(csv_path),
            "columns": {"label": "y", "prob": "score1"},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(cic, "flint")

    # RCS (Logistic)
    rcs = SC.run_statistical_chart(
        {
            "chart_family": "rcs_curve",
            "data_path": str(csv_path),
            "columns": {"exposure": "x1", "outcome": "y"},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(rcs, "flint")
    assert len(rcs["analysis_chart"]["flint_spec"]["data"]["values"]) >= 20

    # Bland-Altman
    ba = SC.run_statistical_chart(
        {
            "chart_family": "bland_altman",
            "data_path": str(csv_path),
            "columns": {"method_a": "m1", "method_b": "m2"},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(ba, "flint")
    assert abs(ba["summary"]["bias"] - (-0.5)) < 0.25
    assert ba["summary"]["loa_lower"] < ba["summary"]["bias"] < ba["summary"]["loa_upper"]

    # Logistic Nomogram (with categorical predictor)
    df["stage"] = np.where(x2 > 0, "High", "Low")
    csv_cat = _write_csv(tmp_path, "clinical_cat.csv", df)
    nomo_log = SC.run_statistical_chart(
        {
            "chart_family": "nomogram",
            "model_type": "logistic",
            "data_path": str(csv_cat),
            "columns": {"outcome": "y", "predictors": ["x1", "stage"]},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(nomo_log, "nomogram")
    assert nomo_log["analysis_chart"]["model_payload"]["modelType"] == "logistic"
    assert len(nomo_log["analysis_chart"]["model_payload"]["predictors"]) == 2
    assert nomo_log["analysis_chart"]["model_payload"]["predictors"][1]["kind"] == "categorical"

    # Cox Nomogram
    nomo_cox = SC.run_statistical_chart(
        {
            "chart_family": "nomogram",
            "model_type": "cox",
            "horizons": [6.0, 12.0],
            "data_path": str(csv_path),
            "columns": {"time": "time", "event": "event", "predictors": ["x1", "x2"]},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(nomo_cox, "nomogram")
    assert nomo_cox["analysis_chart"]["model_payload"]["modelType"] == "cox"
    assert len(nomo_cox["analysis_chart"]["model_payload"]["baselineSurvivals"]) == 2


@pytest.mark.parametrize("family", [
    "km_survival", "roc_curve", "pr_curve", "calibration_curve", "dca_curve",
    "cic_curve", "rcs_curve", "bland_altman", "nomogram",
])
def test_unimplemented_r_families_fail_closed(tmp_path: Path, family: str) -> None:
    csv_path = _write_csv(tmp_path, "data.csv", pd.DataFrame({"value": [1, 2]}))
    with mock.patch("shutil.which", side_effect=AssertionError("Must reject before probing R")):
        with pytest.raises(SC.StatChartInputError, match=rf"{family}.*engine='r'.*meta_forest"):
            SC.run_statistical_chart(
                {"chart_family": family, "engine": "r", "data_path": str(csv_path)},
                output_dir=tmp_path / "out",
            )


@pytest.mark.parametrize("engine", ["auto", "python"])
def test_python_engines_do_not_probe_r(tmp_path: Path, engine: str) -> None:
    csv_path = _write_csv(tmp_path, "meta.csv", pd.DataFrame([
        {"study": "S1", "events": 20, "n": 100},
        {"study": "S2", "events": 30, "n": 100},
    ]))
    with mock.patch("shutil.which", side_effect=AssertionError("Python must not probe R")):
        result = SC.run_statistical_chart(
            {"chart_family": "meta_forest", "mode": "single_rate", "engine": engine, "data_path": str(csv_path)},
            output_dir=tmp_path / "out",
        )
    _assert_valid_envelope(result, "meta_forest")
    assert result["analysis_chart"]["provenance"]["stat_engine"] == "python"
    assert "runtime_note" not in result["analysis_chart"]["provenance"]


@pytest.mark.parametrize("emit_svg", [True, False])
def test_r_runtime_detection_available_unavailable_and_fail_closed(tmp_path: Path, emit_svg: bool) -> None:
    df = pd.DataFrame([
        {"study": "S1", "events": 20, "n": 100},
        {"study": "S2", "events": 30, "n": 100},
    ])
    csv_path = _write_csv(tmp_path, "r_test.csv", df)

    # Unavailable Rscript: auto uses Python; explicit R fails closed.
    with mock.patch("shutil.which", return_value=None):
        info = SC.detect_r_runtime(["meta", "survival"])
        assert info["available"] is False
        assert info["missing_packages"] == ["meta", "survival"]

        auto_res = SC.run_statistical_chart(
            {
                "chart_family": "meta_forest",
                "mode": "single_rate",
                "engine": "auto",
                "data_path": str(csv_path),
                "columns": {"label": "study", "events": "events", "n": "n"},
            },
            output_dir=tmp_path / "out_auto",
        )
        assert auto_res["analysis_chart"]["provenance"]["stat_engine"] == "python"
        assert "runtime_note" not in auto_res["analysis_chart"]["provenance"]

        with pytest.raises(SC.MissingStatRuntimeError, match="Rscript"):
            SC.run_statistical_chart(
                {
                    "chart_family": "meta_forest",
                    "mode": "single_rate",
                    "engine": "r",
                    "data_path": str(csv_path),
                    "columns": {"label": "study", "events": "events", "n": "n"},
                },
                output_dir=tmp_path / "out_r_fail",
            )

    # 2. Available Rscript (simulated executable) records stat_engine='r'.
    fake_r = tmp_path / "fake_Rscript"
    fake_r.write_text(
        """#!/usr/bin/env python3
import json, sys
from pathlib import Path
args = sys.argv[1:]
if '-e' in args:
    print(json.dumps({"r_version": "4.4.1", "installed": {"meta": "7.0-0", "survival": "3.7-0"}}))
else:
    out_json = args[-1]
    payload = {
        "kind": "meta_forest",
        "mode": "single_rate",
        "effectMeasure": "Proportion",
        "nullValue": 0.0,
        "logScale": False,
        "rows": [
            {"label": "S1", "effect": 0.2, "ciLow": 0.13, "ciHigh": 0.29, "weight": 50.0, "events": 20, "n": 100},
            {"label": "S2", "effect": 0.3, "ciLow": 0.22, "ciHigh": 0.40, "weight": 50.0, "events": 30, "n": 100},
        ],
        "pooled": {"label": "R meta 合并", "effect": 0.25, "ciLow": 0.19, "ciHigh": 0.31, "model": "random", "i2": 32.0, "qStat": 1.47, "qP": 0.225, "tau2": 0.002},
    }
    with open(out_json, 'w', encoding='utf-8') as fh:
        json.dump(payload, fh)
""" + (
            '    Path(args[0]).with_name("meta_forest_r.svg").write_text(\'<svg xmlns="http://www.w3.org/2000/svg"><text>R forest fixture</text></svg>\')\n'
            if emit_svg else ""
        ),
        encoding="utf-8",
    )
    fake_r.chmod(fake_r.stat().st_mode | stat.S_IEXEC)

    with mock.patch("shutil.which", return_value=str(fake_r)):
        r_info = SC.detect_r_runtime(["meta"])
        assert r_info["available"] is True
        assert r_info["r_version"] == "4.4.1"
        assert r_info["missing_packages"] == []

        request = {
            "chart_family": "meta_forest",
            "mode": "single_rate",
            "engine": "r",
            "data_path": str(csv_path),
            "columns": {"label": "study", "events": "events", "n": "n"},
        }
        auto_res = SC.run_statistical_chart({**request, "engine": "auto"}, output_dir=tmp_path / "out_auto_with_r")
        _assert_valid_envelope(auto_res, "meta_forest")
        if not emit_svg:
            with pytest.raises(SC.MissingStatRuntimeError, match="meta_forest.*SVG"):
                SC.run_statistical_chart(request, output_dir=tmp_path / "out_r_missing_svg")
            return

        r_res = SC.run_statistical_chart(request, output_dir=tmp_path / "out_r_ok")
        _assert_valid_envelope(r_res, "meta_forest", "r")
        assert r_res["analysis_chart"]["provenance"]["stat_engine"] == "r"
        assert r_res["analysis_chart"]["provenance"]["engine_version"] == "4.4.1"
        assert any(pkg.startswith("meta==") for pkg in r_res["analysis_chart"]["provenance"]["packages"])
        assert "metaprop(" in r_res["analysis_chart"]["provenance"]["script_content"]
        assert "forest(fit)" in r_res["analysis_chart"]["provenance"]["script_content"]
        assert "R forest fixture" in r_res["analysis_chart"]["publication_asset"]["svg_content"]


def test_cox_tie_handling_is_row_order_invariant_and_matches_efron(tmp_path: Path) -> None:
    df = pd.DataFrame([
        {"time": 1.0, "event": 1, "x": 1.0},
        {"time": 1.0, "event": 1, "x": 1.0},
        {"time": 1.0, "event": 0, "x": 0.0},
        {"time": 2.0, "event": 1, "x": 0.0},
        {"time": 2.0, "event": 1, "x": 1.0},
        {"time": 3.0, "event": 1, "x": 0.0},
        {"time": 3.0, "event": 0, "x": 1.0},
        {"time": 4.0, "event": 0, "x": 0.0},
    ])
    df_rev = df.iloc[::-1].reset_index(drop=True)
    df_shuf = df.sample(frac=1.0, random_state=7).reset_index(drop=True)

    betas: list[float] = []
    survivals: list[float] = []
    for tag, frame in [("orig", df), ("rev", df_rev), ("shuf", df_shuf)]:
        csv_path = _write_csv(tmp_path, f"cox_ties_{tag}.csv", frame)
        res = SC.run_statistical_chart(
            {
                "chart_family": "nomogram",
                "model_type": "cox",
                "horizons": [2.0],
                "data_path": str(csv_path),
                "columns": {"time": "time", "event": "event", "predictors": ["x"]},
            },
            output_dir=tmp_path / f"out_{tag}",
        )
        _assert_valid_envelope(res, "nomogram")
        mp = res["analysis_chart"]["model_payload"]
        betas.append(mp["predictors"][0]["coefficient"])
        survivals.append(mp["baselineSurvivals"][0]["baselineSurvival"])

    assert math.isclose(betas[0], betas[1], abs_tol=1e-5)
    assert math.isclose(betas[0], betas[2], abs_tol=1e-5)
    assert math.isclose(survivals[0], survivals[1], abs_tol=1e-5)
    assert math.isclose(survivals[0], survivals[2], abs_tol=1e-5)
    # Exact Efron partial MLE (reg=1e-4) on centered x for this 8-row tied table:
    # At t=1 (d=2, both x=1): R={all 8}, E=2*exp(0.5*b); at t=2 (d=2, x=0,1): R={5 rows};
    # at t=3 (d=1, x=0): R={3 rows}. Closed-form 1D Efron optimum is beta = 0.790491.
    assert math.isclose(betas[0], 0.790491, abs_tol=1e-4)

    # Cox RCS on tied survival times is also row-order invariant.
    df_rcs = pd.DataFrame([
        {"time": 1.0, "event": 1, "x": 1.0},
        {"time": 1.0, "event": 1, "x": 2.0},
        {"time": 2.0, "event": 1, "x": 3.0},
        {"time": 2.0, "event": 0, "x": 4.0},
        {"time": 3.0, "event": 1, "x": 5.0},
        {"time": 3.0, "event": 1, "x": 6.0},
        {"time": 4.0, "event": 0, "x": 7.0},
        {"time": 4.0, "event": 1, "x": 8.0},
    ])
    rcs_orig = SC.run_statistical_chart(
        {
            "chart_family": "rcs_curve",
            "model_type": "cox",
            "data_path": str(_write_csv(tmp_path, "rcs_orig.csv", df_rcs)),
            "columns": {"exposure": "x", "time": "time", "event": "event"},
        },
        output_dir=tmp_path / "out_rcs_orig",
    )
    rcs_rev = SC.run_statistical_chart(
        {
            "chart_family": "rcs_curve",
            "model_type": "cox",
            "data_path": str(_write_csv(tmp_path, "rcs_rev.csv", df_rcs.iloc[::-1].reset_index(drop=True))),
            "columns": {"exposure": "x", "time": "time", "event": "event"},
        },
        output_dir=tmp_path / "out_rcs_rev",
    )
    assert math.isclose(rcs_orig["summary"]["p_nonlinearity"], rcs_rev["summary"]["p_nonlinearity"], abs_tol=1e-4)

    # Cox nomogram with categorical predictor is also row-order invariant (sorted reference level).
    df_cat = df.copy()
    df_cat["stage"] = ["High", "Low", "Low", "High", "Low", "High", "Low", "High"]
    cat_orig = SC.run_statistical_chart(
        {
            "chart_family": "nomogram",
            "model_type": "cox",
            "horizons": [2.0],
            "data_path": str(_write_csv(tmp_path, "cox_cat_orig.csv", df_cat)),
            "columns": {"time": "time", "event": "event", "predictors": ["x", "stage"]},
        },
        output_dir=tmp_path / "out_cat_orig",
    )
    cat_rev = SC.run_statistical_chart(
        {
            "chart_family": "nomogram",
            "model_type": "cox",
            "horizons": [2.0],
            "data_path": str(_write_csv(tmp_path, "cox_cat_rev.csv", df_cat.iloc[::-1].reset_index(drop=True))),
            "columns": {"time": "time", "event": "event", "predictors": ["x", "stage"]},
        },
        output_dir=tmp_path / "out_cat_rev",
    )
    assert cat_orig["analysis_chart"]["model_payload"]["predictors"] == cat_rev["analysis_chart"]["model_payload"]["predictors"]
    assert cat_orig["analysis_chart"]["model_payload"]["baselineSurvivals"] == cat_rev["analysis_chart"]["model_payload"]["baselineSurvivals"]


def test_cox_calibration_brier_uses_graf_ipcw_and_marks_undefined_not_run(tmp_path: Path) -> None:
    # 1. Constant p=0.5 with no censoring and 50% events by horizon=5.0 -> exact Brier = 0.25 (not binned MSE 0.0)
    df_uncensored = pd.DataFrame([
        {"time": 1.0, "event": 1, "prob": 0.5},
        {"time": 3.0, "event": 1, "prob": 0.5},
        {"time": 7.0, "event": 1, "prob": 0.5},
        {"time": 9.0, "event": 1, "prob": 0.5},
    ])
    res_unc = SC.run_statistical_chart(
        {
            "chart_family": "calibration_curve",
            "model_type": "cox",
            "horizon": 5.0,
            "data_path": str(_write_csv(tmp_path, "cal_uncensored.csv", df_uncensored)),
            "columns": {"time": "time", "event": "event", "prob": "prob"},
        },
        output_dir=tmp_path / "out_cal_unc",
    )
    _assert_valid_envelope(res_unc, "flint")
    assert res_unc["summary"]["brier_status"] == "computed"
    assert math.isclose(res_unc["summary"]["brier_score"], 0.25, abs_tol=1e-5)

    # 2. Censored analytical Graf (1999) IPCW case at horizon=5.0:
    # t=2 (e=1, p=0.2): G(2-)=1 -> 0.64; t=3 (e=0): G(3)=2/3, weight=0;
    # t=4 (e=1, p=0.2): G(4-)=2/3 -> 0.96; t=8 (e=1, p=0.2): G(5)=2/3 -> 0.06;
    # BS(5) = (0.64 + 0 + 0.96 + 0.06) / 4 = 0.415.
    df_censored = pd.DataFrame([
        {"time": 2.0, "event": 1, "prob": 0.2},
        {"time": 3.0, "event": 0, "prob": 0.5},
        {"time": 4.0, "event": 1, "prob": 0.2},
        {"time": 8.0, "event": 1, "prob": 0.2},
    ])
    res_cen = SC.run_statistical_chart(
        {
            "chart_family": "calibration_curve",
            "model_type": "cox",
            "horizon": 5.0,
            "data_path": str(_write_csv(tmp_path, "cal_censored.csv", df_censored)),
            "columns": {"time": "time", "event": "event", "prob": "prob"},
        },
        output_dir=tmp_path / "out_cal_cen",
    )
    _assert_valid_envelope(res_cen, "flint")
    assert res_cen["summary"]["brier_status"] == "computed"
    assert math.isclose(res_cen["summary"]["brier_score"], 0.415, abs_tol=1e-5)

    # 3. All observations censored at or before horizon -> IPCW Brier undefined -> explicit not_run (not 0.0)
    df_all_censored = pd.DataFrame([
        {"time": 1.0, "event": 0, "prob": 0.3},
        {"time": 2.0, "event": 0, "prob": 0.6},
        {"time": 4.0, "event": 0, "prob": 0.8},
    ])
    res_undef = SC.run_statistical_chart(
        {
            "chart_family": "calibration_curve",
            "model_type": "cox",
            "horizon": 5.0,
            "data_path": str(_write_csv(tmp_path, "cal_all_censored.csv", df_all_censored)),
            "columns": {"time": "time", "event": "event", "prob": "prob"},
        },
        output_dir=tmp_path / "out_cal_undef",
    )
    _assert_valid_envelope(res_undef, "flint")
    assert res_undef["summary"]["brier_status"] == "not_run"
    assert res_undef["summary"]["brier_score"] is None
    assert "not_run" in res_undef["analysis_chart"]["flint_spec"]["chart_spec"]["subtitle"]

    # 4. G(horizon) == 0 alongside earlier events (or tied event+censoring at t_max <= horizon) -> not_run
    for tag, rows_undef in [
        ("g0_with_early_event", [
            {"time": 1.0, "event": 1, "prob": 0.5},
            {"time": 2.0, "event": 0, "prob": 0.5},
            {"time": 4.0, "event": 0, "prob": 0.5},
        ]),
        ("tied_event_cens_at_tmax", [
            {"time": 1.0, "event": 1, "prob": 0.5},
            {"time": 4.0, "event": 1, "prob": 0.5},
            {"time": 4.0, "event": 0, "prob": 0.5},
        ]),
    ]:
        res_g0 = SC.run_statistical_chart(
            {
                "chart_family": "calibration_curve",
                "model_type": "cox",
                "horizon": 5.0,
                "data_path": str(_write_csv(tmp_path, f"cal_{tag}.csv", pd.DataFrame(rows_undef))),
                "columns": {"time": "time", "event": "event", "prob": "prob"},
            },
            output_dir=tmp_path / f"out_{tag}",
        )
        assert res_g0["summary"]["brier_status"] == "not_run"
        assert res_g0["summary"]["brier_score"] is None

    # 5. Tied event + censoring before a later survivor obeys event-before-censoring convention (weights sum to N)
    df_tied_ec = pd.DataFrame([
        {"time": 2.0, "event": 1, "prob": 0.5},
        {"time": 2.0, "event": 0, "prob": 0.5},
        {"time": 8.0, "event": 1, "prob": 0.5},
    ])
    res_tied_ec = SC.run_statistical_chart(
        {
            "chart_family": "calibration_curve",
            "model_type": "cox",
            "horizon": 5.0,
            "data_path": str(_write_csv(tmp_path, "cal_tied_ec.csv", df_tied_ec)),
            "columns": {"time": "time", "event": "event", "prob": "prob"},
        },
        output_dir=tmp_path / "out_tied_ec",
    )
    assert res_tied_ec["summary"]["brier_status"] == "computed"
    assert math.isclose(res_tied_ec["summary"]["brier_score"], 0.25, abs_tol=1e-5)


def test_roc_combined_model_defaults_off_and_uses_oof_without_noise_overfit(tmp_path: Path) -> None:
    rng = np.random.default_rng(2026)
    n = 40
    y = np.array([1] * 20 + [0] * 20)
    noise_cols = [f"noise_{i}" for i in range(10)]
    data: dict[str, np.ndarray] = {"y": y}
    for col in noise_cols:
        data[col] = rng.normal(0.0, 1.0, size=n)
    csv_path = _write_csv(tmp_path, "roc_noise.csv", pd.DataFrame(data))

    # 1. Default include_combined=False omits combined model completely
    res_default = SC.run_statistical_chart(
        {
            "chart_family": "roc_curve",
            "data_path": str(csv_path),
            "columns": {"label": "y", "scores": noise_cols},
        },
        output_dir=tmp_path / "out_roc_default",
    )
    _assert_valid_envelope(res_default, "flint")
    assert set(res_default["summary"]["auc"].keys()) == set(noise_cols)

    # 2. Explicit include_combined=True uses deterministic stratified K-fold OOF and avoids in-sample inflation
    res_oof = SC.run_statistical_chart(
        {
            "chart_family": "roc_curve",
            "include_combined": True,
            "data_path": str(csv_path),
            "columns": {"label": "y", "scores": noise_cols},
        },
        output_dir=tmp_path / "out_roc_oof",
    )
    _assert_valid_envelope(res_oof, "flint")
    comb_key = "Combined Model (5-fold OOF)"
    assert comb_key in res_oof["summary"]["auc"]
    assert "Combined Model" not in res_oof["summary"]["auc"]
    assert res_oof["summary"]["combined_model_cv_folds"] == 5
    oof_auc = res_oof["summary"]["auc"][comb_key]
    oof_lo, _ = res_oof["summary"]["auc_ci"][comb_key]
    assert oof_auc < 0.65
    assert oof_lo <= 0.50

    # 3. Fewer than 2 samples in either class fails closed when include_combined=True
    df_tiny = pd.DataFrame({
        "y": [1, 0, 0, 0],
        "s1": [0.9, 0.2, 0.1, 0.3],
        "s2": [0.8, 0.4, 0.2, 0.1],
    })
    with pytest.raises(SC.StatChartInputError, match="OOF|交叉验证|样本"):
        SC.run_statistical_chart(
            {
                "chart_family": "roc_curve",
                "include_combined": True,
                "data_path": str(_write_csv(tmp_path, "roc_tiny.csv", df_tiny)),
                "columns": {"label": "y", "scores": ["s1", "s2"]},
            },
            output_dir=tmp_path / "out_roc_tiny",
        )

    # 4. Invalid cv_folds < 2 fails closed rather than silently coercing
    with pytest.raises(SC.StatChartInputError, match="cv_folds"):
        SC.run_statistical_chart(
            {
                "chart_family": "roc_curve",
                "include_combined": True,
                "cv_folds": 0,
                "data_path": str(csv_path),
                "columns": {"label": "y", "scores": noise_cols[:2]},
            },
            output_dir=tmp_path / "out_roc_bad_folds",
        )


def test_repro_script_pins_metadata_and_fails_closed_on_hash_mismatch(tmp_path: Path) -> None:
    df = pd.DataFrame([
        {"study": "S1", "events": 20, "n": 100},
        {"study": "S2", "events": 30, "n": 100},
    ])
    csv_path = _write_csv(tmp_path, "repro_meta.csv", df)
    out_dir = tmp_path / "out_repro"
    res = SC.run_statistical_chart(
        {
            "chart_family": "meta_forest",
            "mode": "single_rate",
            "data_path": str(csv_path),
            "columns": {"label": "study", "events": "events", "n": "n"},
        },
        output_dir=out_dir,
    )
    prov = res["analysis_chart"]["provenance"]
    script_path = Path(res["script_path"])
    script_text = script_path.read_text(encoding="utf-8")
    assert prov["data_sha256"] in script_text
    assert prov["engine_version"] in script_text
    assert "EXPECTED_DATA_SHA256" in script_text
    assert "EXPECTED_ENGINE_VERSION" in script_text
    assert "EXPECTED_PACKAGES" in script_text
    for pkg in prov["packages"]:
        assert pkg in script_text

    repo_root = Path(__file__).resolve().parents[1]
    env = {**os.environ, "PYTHONPATH": str(repo_root)}
    ok_proc = subprocess.run(
        [sys.executable, str(script_path)],
        cwd=str(repo_root),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok_proc.returncode == 0, ok_proc.stderr
    replayed = json.loads(ok_proc.stdout)
    assert replayed["provenance"]["data_sha256"] == prov["data_sha256"]

    # Mutate input CSV and mark SVG sentinel to confirm hash mismatch fails closed before modeling
    csv_path.write_text(csv_path.read_text(encoding="utf-8") + "S3,40,100\n", encoding="utf-8")
    svg_path = Path(res["svg_path"])
    svg_path.write_text("SENTINEL_UNTOUCHED", encoding="utf-8")
    bad_proc = subprocess.run(
        [sys.executable, str(script_path)],
        cwd=str(repo_root),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad_proc.returncode != 0
    assert "data_sha256" in (bad_proc.stderr + bad_proc.stdout)
    assert svg_path.read_text(encoding="utf-8") == "SENTINEL_UNTOUCHED"

    # Relative data_path is resolved into REQUEST so repro script works from another cwd
    rel_csv = _write_csv(tmp_path, "rel_meta.csv", df)
    rel_out = tmp_path / "out_repro_rel"
    other_cwd = tmp_path / "other_cwd"
    other_cwd.mkdir()
    prev_cwd = os.getcwd()
    try:
        os.chdir(tmp_path)
        res_rel = SC.run_statistical_chart(
            {
                "chart_family": "meta_forest",
                "mode": "single_rate",
                "data_path": "rel_meta.csv",
                "columns": {"label": "study", "events": "events", "n": "n"},
            },
            output_dir=rel_out,
        )
    finally:
        os.chdir(prev_cwd)
    rel_proc = subprocess.run(
        [sys.executable, res_rel["script_path"]],
        cwd=str(other_cwd),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert rel_proc.returncode == 0, rel_proc.stderr
    assert json.loads(rel_proc.stdout)["provenance"]["data_sha256"] == res_rel["analysis_chart"]["provenance"]["data_sha256"]

