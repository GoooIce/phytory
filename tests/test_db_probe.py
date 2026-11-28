import ast
import importlib.util
import sys
from pathlib import Path

import duckdb
import pytest

ROOT = Path(__file__).resolve().parents[1]
PROBE_SCRIPT = ROOT / "workbench" / "dsh" / "db-probe.py"


def write_parquet(pq_path: Path, sql: str, params: list | None = None) -> None:
    con = duckdb.connect(":memory:")
    try:
        con.execute(sql, params or [str(pq_path)])
    finally:
        con.close()


def load_db_probe_module():
    spec = importlib.util.spec_from_file_location("db_probe", PROBE_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def no_pyarrow(monkeypatch):
    monkeypatch.setitem(sys.modules, "pyarrow", None)
    monkeypatch.setitem(sys.modules, "pyarrow.parquet", None)


def test_db_probe_has_zero_pyarrow_imports():
    source = PROBE_SCRIPT.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(PROBE_SCRIPT))
    imported_modules: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported_modules.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported_modules.append(node.module)
    assert not any(
        mod == "pyarrow" or mod.startswith("pyarrow.") for mod in imported_modules
    ), f"unexpected pyarrow import in db-probe.py: {imported_modules}"


def test_probe_parquet_single_row_group(tmp_path, no_pyarrow):
    pq_path = tmp_path / "gwas.parquet"
    write_parquet(
        pq_path,
        """
        COPY (
            SELECT * FROM (
                VALUES
                    ('rs1', 1e-8::DOUBLE, 101::BIGINT),
                    ('rs2', 0.02::DOUBLE, 202::BIGINT),
                    ('rs3', 0.5::DOUBLE, 303::BIGINT)
            ) AS t(snp, pval, pos)
        ) TO ? (FORMAT PARQUET)
        """,
    )

    mod = load_db_probe_module()
    result = mod.probe_parquet(str(pq_path), 200)
    assert result == {
        "engine": "parquet",
        "tables": [
            {
                "name": "gwas",
                "kind": "file",
                "rowCount": 3,
                "columns": [
                    {"name": "snp", "type": "VARCHAR"},
                    {"name": "pval", "type": "DOUBLE"},
                    {"name": "pos", "type": "BIGINT"},
                ],
            }
        ],
        "truncated": False,
        "warnings": [],
    }


def test_probe_parquet_two_equal_row_groups(tmp_path, no_pyarrow):
    pq_path = tmp_path / "equal_rgs.parquet"
    con = duckdb.connect(":memory:")
    try:
        con.execute(
            """
            COPY (
                SELECT i::BIGINT AS id, ('sample_' || i::VARCHAR) AS sample_id
                FROM range(4096) AS t(i)
            ) TO ? (FORMAT PARQUET, ROW_GROUP_SIZE 2048)
            """,
            [str(pq_path)],
        )
        rg_counts = con.execute(
            "SELECT row_group_id, MAX(row_group_num_rows) FROM parquet_metadata(?) GROUP BY row_group_id ORDER BY row_group_id",
            [str(pq_path)],
        ).fetchall()
    finally:
        con.close()

    assert rg_counts == [(0, 2048), (1, 2048)]

    mod = load_db_probe_module()
    result = mod.probe_parquet(str(pq_path), 200)
    assert result["engine"] == "parquet"
    assert result["truncated"] is False
    assert result["warnings"] == []
    assert result["tables"] == [
        {
            "name": "equal_rgs",
            "kind": "file",
            "rowCount": 4096,
            "columns": [
                {"name": "id", "type": "BIGINT"},
                {"name": "sample_id", "type": "VARCHAR"},
            ],
        }
    ]


def test_probe_parquet_zero_rows(tmp_path, no_pyarrow):
    pq_path = tmp_path / "empty_rows.parquet"
    write_parquet(
        pq_path,
        "COPY (SELECT 1::BIGINT AS id, 'x'::VARCHAR AS label WHERE FALSE) TO ? (FORMAT PARQUET)",
    )

    mod = load_db_probe_module()
    result = mod.probe_parquet(str(pq_path), 200)
    assert result == {
        "engine": "parquet",
        "tables": [
            {
                "name": "empty_rows",
                "kind": "file",
                "rowCount": 0,
                "columns": [
                    {"name": "id", "type": "BIGINT"},
                    {"name": "label", "type": "VARCHAR"},
                ],
            }
        ],
        "truncated": False,
        "warnings": [],
    }


def test_probe_parquet_empty_missing_and_corrupt_files(tmp_path, no_pyarrow):
    mod = load_db_probe_module()

    empty_file = tmp_path / "zero.parquet"
    empty_file.write_bytes(b"")
    with pytest.raises(ValueError, match="empty or missing Parquet file"):
        mod.probe_parquet(str(empty_file), 200)

    missing_file = tmp_path / "missing.parquet"
    with pytest.raises(ValueError, match="empty or missing Parquet file"):
        mod.probe_parquet(str(missing_file), 200)

    corrupt_file = tmp_path / "corrupt.parquet"
    corrupt_file.write_bytes(b"not a parquet file")
    with pytest.raises(duckdb.Error):
        mod.probe_parquet(str(corrupt_file), 200)


def test_probe_parquet_max_columns_truncation(tmp_path, no_pyarrow):
    pq_path = tmp_path / "wide.parquet"
    write_parquet(
        pq_path,
        """
        COPY (
            SELECT
                1::BIGINT AS c0,
                2::DOUBLE AS c1,
                'a'::VARCHAR AS c2,
                TRUE::BOOLEAN AS c3,
                5::INTEGER AS c4
        ) TO ? (FORMAT PARQUET)
        """,
    )

    mod = load_db_probe_module()
    result = mod.probe_parquet(str(pq_path), 3)
    assert result == {
        "engine": "parquet",
        "tables": [
            {
                "name": "wide",
                "kind": "file",
                "rowCount": 1,
                "columns": [
                    {"name": "c0", "type": "BIGINT"},
                    {"name": "c1", "type": "DOUBLE"},
                    {"name": "c2", "type": "VARCHAR"},
                ],
            }
        ],
        "truncated": True,
        "warnings": ["Parquet 字段数超过 3 列，已截断"],
    }
