"""Tests for the neutral Phytory base overlay and universal launcher (D3-A)."""
from __future__ import annotations

import json
import re
from types import SimpleNamespace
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
    assert [row["id"] for row in rows] == ["thoughtdag"]

    host = rows[0]
    assert host["name"].endswith("/workbench/dsh/index.mjs")
    assert host["config"] == {
        "mountPrefix": "/thoughtdag",
        "trustedHosts": [],
        "taskControl": True,
    }
    preset_registry = next(
        entry for entry in document if entry.get("id") == "agent-preset-registry"
    )
    assert preset_registry == {
        "id": "agent-preset-registry",
        "disabled": False,
        "config": {"default": "standard"},
    }

    hmr = next(entry for entry in document if entry.get("id") == "hmr")
    assert hmr["config"]["root"] == ["workbench/dsh", "packages/workbench-protocols/src"]

    raw_text = overlay_path.read_text(encoding="utf-8")
    assert not FORBIDDEN_BASE_TERMS.search(raw_text)


def test_base_overlay_supports_desktop_persistence_and_extra_patches(tmp_path):
    from pipeline import workbench_overlay

    state_dir = tmp_path / "phytory-data"
    document = workbench_overlay.build_base_overlay(
        trusted_hosts=("workstation.local",),
        shared_canvases=True,
        desktop_persistence=True,
        state_dir=state_dir,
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

    hmr = next(entry for entry in document if entry.get("id") == "hmr")
    assert hmr["config"]["root"] == ["workbench/dsh", "packages/workbench-protocols/src", "extra/src"]
    assert any(row["id"] == "custom-patch" for row in rows)
    preset_registry = next(
        entry for entry in document if entry.get("id") == "agent-preset-registry"
    )
    assert preset_registry == {
        "id": "agent-preset-registry",
        "disabled": False,
        "config": {"default": "custom-default"},
    }


def test_base_overlay_supports_python_bin_and_default_python_args():
    from pipeline import workbench_overlay

    with_default_args = workbench_overlay.build_base_overlay(python_bin="/usr/bin/python3")
    host_default = next(
        entry["insert"][0]
        for entry in with_default_args
        if "insert" in entry and entry["insert"][0]["id"] == "thoughtdag"
    )
    assert host_default["config"]["python"] == "/usr/bin/python3"
    assert host_default["config"]["pythonBin"] == "/usr/bin/python3"
    assert host_default["config"]["pythonArgs"] == ["-s", "-B", "-E"]

    with_custom_args = workbench_overlay.build_base_overlay(
        python_bin="/opt/py/bin/python",
        python_args=("-I", "-B"),
    )
    host_custom = next(
        entry["insert"][0]
        for entry in with_custom_args
        if "insert" in entry and entry["insert"][0]["id"] == "thoughtdag"
    )
    assert host_custom["config"]["pythonBin"] == "/opt/py/bin/python"
    assert host_custom["config"]["pythonArgs"] == ["-I", "-B"]


def test_workbench_launcher_cli_writes_overlay(tmp_path, capsys):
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


def test_workbench_launcher_help_only_advertises_local_options(capsys):
    from pipeline import workbench_launcher

    with pytest.raises(SystemExit) as exc:
        workbench_launcher.main(["--help"])
    assert exc.value.code == 0
    help_text = capsys.readouterr().out
    assert "--port" in help_text
    assert "--dsh-bin" in help_text
    assert "--lan-" not in help_text
    assert "--native-port" not in help_text


@pytest.mark.parametrize("option", ["--lan-host", "--lan-name", "--native-port"])
def test_workbench_launcher_rejects_removed_options(option, tmp_path, capsys):
    from pipeline import workbench_launcher

    with pytest.raises(SystemExit) as exc:
        workbench_launcher.main([
            "--overlay-only", "--dsh-home", str(tmp_path), option, "3081",
        ])
    assert exc.value.code == 2
    assert "unrecognized arguments" in capsys.readouterr().err
    assert not (tmp_path / "patches").exists()


@pytest.mark.parametrize("options,shared", [([], False), (["--shared-canvases"], True), (["--no-shared-canvases"], False)])
def test_workbench_launcher_starts_local_web_and_returns_exit_code(tmp_path, monkeypatch, options, shared):
    from pipeline import workbench_launcher

    captured = []

    def run(command, *, check):
        captured.append(command)
        assert check is False
        return SimpleNamespace(returncode=7)

    monkeypatch.setattr(workbench_launcher.subprocess, "run", run)
    code = workbench_launcher.main([
        "--port", "4310", "--dsh-bin", "local-dsh",
        "--dsh-home", str(tmp_path), *options,
    ])
    assert code == 7
    overlay_path = tmp_path / "patches" / "phytory-web.overlay.yml"
    assert captured == [[
        "local-dsh", "--profile", "web", "--patch", str(overlay_path.resolve()),
        "--host", "127.0.0.1", "--port", "4310", "--no-open",
    ]]
    document = json.loads(overlay_path.read_text(encoding="utf-8"))
    host = next(entry["insert"][0] for entry in document if "insert" in entry and entry["insert"][0]["id"] == "thoughtdag")
    assert host["config"].get("sharedCanvases", False) is shared
    assert host["config"]["trustedHosts"] == []


def test_base_overlay_and_launcher_support_default_model_override(tmp_path, monkeypatch, capsys):
    from pipeline import workbench_launcher, workbench_overlay

    # String spec + reasoning effort
    overlay = workbench_overlay.build_base_overlay(
        default_model="magpie:group/qwen4un",
        default_reasoning_effort="high",
    )
    model_patch = next(entry for entry in overlay if entry.get("id") == "agent-default-model")
    assert model_patch == {
        "id": "agent-default-model",
        "name": "@deepseek-ai/dsh-agent-default-model",
        "config": {
            "provider": "magpie",
            "model": "group/qwen4un",
            "reasoningEffort": "high",
        },
    }

    # Mapping spec
    overlay_map = workbench_overlay.build_base_overlay(
        default_model={"provider": "magpie", "model": "group/qwen4un", "reasoningEffort": "low"},
    )
    assert next(entry for entry in overlay_map if entry.get("id") == "agent-default-model")["config"] == {
        "provider": "magpie",
        "model": "group/qwen4un",
        "reasoningEffort": "low",
    }

    # Omitted default_model emits no override entry
    plain = workbench_overlay.build_base_overlay()
    assert not any(entry.get("id") == "agent-default-model" for entry in plain)

    # Malformed spec raises ValueError
    with pytest.raises(ValueError, match="expected '<provider>:<model>'"):
        workbench_overlay.build_base_overlay(default_model="missing-colon")

    # Launcher env fallback
    monkeypatch.setenv("PHYTORY_TEST_DEFAULT_MODEL", "magpie:group/qwen4un")
    monkeypatch.setenv("PHYTORY_TEST_DEFAULT_REASONING_EFFORT", "low")
    code = workbench_launcher.main(["--overlay-only", "--dsh-home", str(tmp_path / "env")])
    assert code == 0
    env_doc = json.loads(Path(capsys.readouterr().out.strip()).read_text(encoding="utf-8"))
    env_patch = next(entry for entry in env_doc if entry.get("id") == "agent-default-model")
    assert env_patch["config"] == {
        "provider": "magpie",
        "model": "group/qwen4un",
        "reasoningEffort": "low",
    }

    # CLI flag overrides env var
    code2 = workbench_launcher.main([
        "--overlay-only",
        "--dsh-home",
        str(tmp_path / "cli"),
        "--default-model",
        "magpie:group/never-stuck",
        "--default-reasoning-effort",
        "high",
    ])
    assert code2 == 0
    cli_doc = json.loads(Path(capsys.readouterr().out.strip()).read_text(encoding="utf-8"))
    cli_patch = next(entry for entry in cli_doc if entry.get("id") == "agent-default-model")
    assert cli_patch["config"] == {
        "provider": "magpie",
        "model": "group/never-stuck",
        "reasoningEffort": "high",
    }

    # Invalid CLI --default-model exits 1 with stderr error
    bad_code = workbench_launcher.main([
        "--overlay-only",
        "--dsh-home",
        str(tmp_path / "bad"),
        "--default-model",
        "magpie:",
    ])
    assert bad_code == 1
    assert "Invalid default model spec" in capsys.readouterr().err


def test_base_python_modules_have_no_forbidden_domain_or_dev_local_strings():
    for rel in (
        "pipeline/workbench_overlay.py",
        "pipeline/workbench_launcher.py",
        "pipeline/dsh_invocation.py",
        "pipeline/stat_charts.py",
    ):
        text = (PROJECT_ROOT / rel).read_text(encoding="utf-8")
        assert not FORBIDDEN_BASE_TERMS.search(text), f"Forbidden term found in {rel}"
        assert "from . import config" not in text, f"pipeline.config imported in {rel}"
        assert "genieyumi-stat-" not in text
