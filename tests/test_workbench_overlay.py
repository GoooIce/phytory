"""Tests for the neutral Phytory base overlay and universal launcher (D3-A)."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
FORBIDDEN_BASE_TERMS = re.compile(
    r"relation-plugin/|relation-agent|relation-research|relation-investigation|"
    r"relation-comparison|:8014\b|Zm00001d|ZmHSP40|Norbergenin|PI586719|CHZM10041|"
    r"ASV37|figure-4f|dev\.local|devnas\.local"
)


def test_base_overlay_mounts_workbench_without_domain_coupling(tmp_path):
    from pipeline import workbench_overlay

    assert workbench_overlay.DEFAULT_HOST_ENTRY == PROJECT_ROOT / "workbench" / "dsh" / "index.mjs"
    overlay_path = workbench_overlay.generate_base_overlay(tmp_path / "base.overlay.json")
    document = json.loads(overlay_path.read_text(encoding="utf-8"))

    assert {"id": "ui-sidebar", "disabled": True} in document
    rows = [entry["insert"][0] for entry in document if "insert" in entry]
    assert [row["id"] for row in rows] == ["thoughtdag", "agent-preset-registry"]

    host = rows[0]
    assert host["name"].endswith("/workbench/dsh/index.mjs")
    assert host["config"] == {
        "mountPrefix": "/thoughtdag",
        "trustedHosts": [],
        "whyTools": False,
        "whyPrompt": False,
        "taskControl": True,
    }
    assert rows[1]["config"] == {"default": "standard"}

    hmr = next(entry for entry in document if entry.get("id") == "hmr")
    assert hmr["config"]["root"] == ["workbench/dsh", "packages/workbench-protocols/src"]

    raw_text = overlay_path.read_text(encoding="utf-8")
    assert not FORBIDDEN_BASE_TERMS.search(raw_text)


def test_base_overlay_supports_desktop_persistence_extensions_and_extra_patches(tmp_path):
    from pipeline import workbench_overlay

    state_dir = tmp_path / "phytory-data"
    document = workbench_overlay.build_base_overlay(
        trusted_hosts=("workstation.local",),
        shared_canvases=True,
        desktop_persistence=True,
        state_dir=state_dir,
        domain_extensions=[{"id": "example-pack", "name": "Example Pack"}],
        extra_hmr_roots=["extra/src"],
        extra_patches=[{"insert": [{"id": "custom-patch", "name": "example"}]}],
        default_preset="custom-default",
    )
    rows = [entry["insert"][0] for entry in document if "insert" in entry]
    host = next(row for row in rows if row["id"] == "thoughtdag")
    assert host["config"]["trustedHosts"] == ["workstation.local"]
    assert host["config"]["sharedCanvases"] is True
    assert host["config"]["desktopPersistence"] is True
    assert host["config"]["stateDir"] == str(state_dir)
    assert host["config"]["domainExtensions"] == [{"id": "example-pack", "name": "Example Pack"}]

    hmr = next(entry for entry in document if entry.get("id") == "hmr")
    assert hmr["config"]["root"] == ["workbench/dsh", "packages/workbench-protocols/src", "extra/src"]
    assert any(row["id"] == "custom-patch" for row in rows)
    assert rows[-1] == {
        "id": "agent-preset-registry",
        "name": "@deepseek-ai/dsh-agent-preset-registry",
        "config": {"default": "custom-default"},
    }


def test_workbench_launcher_cli_and_lan_name_requirement(tmp_path, capsys):
    from pipeline import workbench_launcher

    code = workbench_launcher.main([
        "--overlay-only",
        "--dsh-home",
        str(tmp_path),
        "--desktop-persistence",
        "--state-dir",
        str(tmp_path / "state"),
    ])
    assert code == 0
    out_path = Path(capsys.readouterr().out.strip())
    assert out_path.is_file()
    doc = json.loads(out_path.read_text(encoding="utf-8"))
    host = next(entry["insert"][0] for entry in doc if "insert" in entry and entry["insert"][0]["id"] == "thoughtdag")
    assert host["config"]["desktopPersistence"] is True
    assert host["config"]["stateDir"] == str(tmp_path / "state")

    with pytest.raises(ValueError, match="--lan-name"):
        workbench_launcher.start_web(lan_host="10.0.0.2", dsh_home=tmp_path, dsh_bin="/bin/dsh")

    err_code = workbench_launcher.main(["--lan-host", "10.0.0.2", "--dsh-home", str(tmp_path)])
    assert err_code == 1


def test_base_python_modules_have_no_forbidden_domain_or_dev_local_strings():
    for rel in (
        "pipeline/workbench_overlay.py",
        "pipeline/workbench_launcher.py",
        "pipeline/dsh_invocation.py",
        "pipeline/lan_web.py",
        "pipeline/workbench_service.py",
        "pipeline/stat_charts.py",
    ):
        text = (PROJECT_ROOT / rel).read_text(encoding="utf-8")
        assert not FORBIDDEN_BASE_TERMS.search(text), f"Forbidden term found in {rel}"
        assert "from . import config" not in text, f"pipeline.config imported in {rel}"
        assert "genieyumi-stat-" not in text
