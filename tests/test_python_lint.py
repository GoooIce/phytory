"""Exercise the Python check target and ruff rules against isolated fixtures."""
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
MAKEFILE_PATH = PROJECT_ROOT / "Makefile"

SOURCE_DIRECTORIES = (
    "pipeline",
    "scripts",
    "tests",
    "server",
    "domains",
    "workbench/dsh",
    ".dsh/skills/example/scripts",
    "fixtures/example",
    "packaging/python-runtime",
)


def parse_target_recipe(makefile_path: Path, target: str) -> list[str]:
    recipe: list[str] = []
    in_target = False
    for raw_line in makefile_path.read_text(encoding="utf-8").splitlines():
        if not in_target:
            if raw_line.startswith(f"{target}:"):
                in_target = True
            continue
        if raw_line.startswith("\t"):
            recipe.append(raw_line.lstrip("\t").strip())
        elif raw_line.strip():
            break
    return recipe


def extract_ruff_args(recipe: list[str]) -> list[str]:
    prefix = "$(PYTHON) -m ruff "
    for line in recipe:
        if line.startswith(prefix):
            return shlex.split(line[len(prefix):])
    raise AssertionError(f"Expected `{prefix}...` in check-python recipe, got: {recipe!r}")


def test_makefile_check_python_recipe_declares_ruff_and_pytest():
    recipe = parse_target_recipe(MAKEFILE_PATH, "check-python")
    ruff_line = "$(PYTHON) -m ruff check --select F --extend-exclude vendor ."
    pytest_line = "$(PYTHON) -m pytest tests/ -q"

    assert ruff_line in recipe
    assert pytest_line in recipe
    assert recipe.index(ruff_line) < recipe.index(pytest_line)


def test_ruff_check_covers_source_dirs_annotations_and_vendor_exclusion(tmp_path):
    ruff_args = extract_ruff_args(parse_target_recipe(MAKEFILE_PATH, "check-python"))

    failing_files: list[Path] = []
    for directory in SOURCE_DIRECTORIES:
        path = tmp_path / directory / "dangling.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("def read():\n    return missing_dependency.VALUE\n", encoding="utf-8")
        failing_files.append(path)

    missing_annotation = tmp_path / "pipeline" / "annotations_missing.py"
    missing_annotation.write_text(
        "from __future__ import annotations\n"
        "def read(value: MissingType):\n    return value\n",
        encoding="utf-8",
    )
    failing_files.append(missing_annotation)

    bound_annotation = tmp_path / "pipeline" / "annotations_bound.py"
    bound_annotation.write_text(
        "from __future__ import annotations\n"
        "def read(value: Value):\n    return [value for _ in range(2)]\n"
        "class Value:\n    pass\n",
        encoding="utf-8",
    )

    vendored = tmp_path / "vendor" / "upstream" / "module.py"
    vendored.parent.mkdir(parents=True, exist_ok=True)
    vendored.write_text("value = upstream_name\n", encoding="utf-8")

    result = subprocess.run(
        [sys.executable, "-m", "ruff", *ruff_args],
        cwd=tmp_path,
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode != 0
    assert result.stdout.count("F821") == len(SOURCE_DIRECTORIES) + 1
    for directory in SOURCE_DIRECTORIES:
        assert f"{directory}/dangling.py" in result.stdout
    assert "missing_dependency" in result.stdout
    assert "pipeline/annotations_missing.py" in result.stdout
    assert "MissingType" in result.stdout
    assert "pipeline/annotations_bound.py" not in result.stdout
    assert "vendor/upstream/module.py" not in result.stdout
    assert "upstream_name" not in result.stdout

    for path in failing_files:
        path.unlink()

    clean = subprocess.run(
        [sys.executable, "-m", "ruff", *ruff_args],
        cwd=tmp_path,
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert clean.returncode == 0, clean.stdout + clean.stderr
    assert "All checks passed!" in clean.stdout


def test_make_check_python_integration_smoke(tmp_path):
    shutil.copyfile(MAKEFILE_PATH, tmp_path / "Makefile")

    vendored = tmp_path / "vendor" / "upstream" / "module.py"
    vendored.parent.mkdir(parents=True, exist_ok=True)
    vendored.write_text("value = upstream_name\n", encoding="utf-8")

    annotations = tmp_path / "pipeline" / "annotations.py"
    annotations.parent.mkdir(parents=True, exist_ok=True)
    annotations.write_text(
        "from __future__ import annotations\n"
        "def read(value: Value):\n    return [value for _ in range(2)]\n"
        "class Value:\n    pass\n",
        encoding="utf-8",
    )

    tests_dir = tmp_path / "tests"
    tests_dir.mkdir(exist_ok=True)
    (tests_dir / "test_smoke.py").write_text("def test_smoke():\n    assert 1 + 1 == 2\n", encoding="utf-8")

    result = subprocess.run(
        ["make", "--no-print-directory", "check-python", f"PYTHON={sys.executable}"],
        cwd=tmp_path,
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "All checks passed!" in result.stdout
    assert "1 passed" in result.stdout
