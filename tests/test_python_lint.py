"""Exercise the Python check target against isolated repository fixtures."""
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def run_check(tmp_path, relative_path, source):
    shutil.copyfile(PROJECT_ROOT / "Makefile", tmp_path / "Makefile")
    path = tmp_path / relative_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source, encoding="utf-8")
    tests = tmp_path / "tests"
    tests.mkdir(exist_ok=True)
    (tests / "test_smoke.py").write_text("def test_smoke():\n    assert 1 + 1 == 2\n", encoding="utf-8")
    return subprocess.run(
        ["make", "--no-print-directory", "check-python", f"PYTHON={sys.executable}"],
        cwd=tmp_path, text=True, capture_output=True, timeout=30,
    )


@pytest.mark.parametrize("directory", [
    "pipeline", "scripts", "tests", "server", "domains", "workbench/dsh",
    ".dsh/skills/example/scripts", "fixtures/example", "packaging/python-runtime",
])
def test_python_check_covers_repository_sources(tmp_path, directory):
    relative_path = f"{directory}/dangling.py"
    result = run_check(tmp_path, relative_path, "def read():\n    return missing_dependency.VALUE\n")
    assert result.returncode != 0
    assert "F821" in result.stdout
    assert relative_path in result.stdout
    assert "missing_dependency" in result.stdout


def test_python_check_validates_postponed_annotations(tmp_path):
    result = run_check(tmp_path, "pipeline/annotations.py", (
        "from __future__ import annotations\n"
        "def read(value: MissingType):\n    return value\n"
    ))
    assert result.returncode != 0
    assert "F821" in result.stdout
    assert "MissingType" in result.stdout


def test_python_check_excludes_vendored_dependencies(tmp_path):
    result = run_check(tmp_path, "vendor/upstream/module.py", "value = upstream_name\n")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "1 passed" in result.stdout


def test_python_check_accepts_bound_annotations_and_runs_pytest(tmp_path):
    result = run_check(tmp_path, "pipeline/annotations.py", (
        "from __future__ import annotations\n"
        "def read(value: Value):\n    return [value for _ in range(2)]\n"
        "class Value:\n    pass\n"
    ))
    assert result.returncode == 0, result.stdout + result.stderr
    assert "All checks passed!" in result.stdout
    assert "1 passed" in result.stdout
