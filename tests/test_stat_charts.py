"""TDD tests for S2 (#300): deterministic Python + optional R clinical statistical engine."""
from __future__ import annotations

import json
import math
import stat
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

    # ROC multi-marker + combined model + 95% CI + time-dependent survival ROC
    roc = SC.run_statistical_chart(
        {
            "chart_family": "roc_curve",
            "data_path": str(csv_path),
            "columns": {"label": "y", "scores": ["score1", "score2"]},
        },
        output_dir=out_dir,
    )
    _assert_valid_envelope(roc, "flint")
    assert roc["summary"]["auc"]["score1"] > 0.70
    assert "Combined Model" in roc["summary"]["auc"]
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
