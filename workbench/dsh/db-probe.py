import argparse
import json
import sys
from pathlib import Path


def emit_error(message: str, code: str = "CORRUPT_OR_UNREADABLE") -> int:
    sys.stdout.write(json.dumps({"error": message, "code": code}, ensure_ascii=False))
    return 1


def probe_duckdb(path: str, max_tables: int, max_columns: int) -> dict:
    import duckdb

    if Path(path).stat().st_size == 0:
        raise ValueError("empty DuckDB file")

    con = duckdb.connect(path, read_only=True)
    try:
        table_rows = con.execute(
            "SELECT schema_name, table_name, estimated_size "
            "FROM duckdb_tables() "
            "WHERE NOT internal "
            "ORDER BY schema_name, table_name"
        ).fetchall()
        view_rows = con.execute(
            "SELECT schema_name, view_name "
            "FROM duckdb_views() "
            "WHERE NOT internal "
            "ORDER BY schema_name, view_name"
        ).fetchall()
        col_rows = con.execute(
            "SELECT schema_name, table_name, column_name, data_type "
            "FROM duckdb_columns() "
            "WHERE NOT internal "
            "ORDER BY schema_name, table_name, column_index"
        ).fetchall()
    finally:
        con.close()

    columns_by_key: dict[tuple[str, str], list[dict[str, str]]] = {}
    for schema_name, table_name, col_name, data_type in col_rows:
        key = (str(schema_name), str(table_name))
        columns_by_key.setdefault(key, []).append(
            {"name": str(col_name), "type": str(data_type or "ANY")}
        )

    combined: list[tuple[str, str, str, int | None]] = []
    for schema_name, table_name, estimated_size in table_rows:
        row_count = int(estimated_size) if estimated_size is not None else None
        combined.append((str(schema_name), str(table_name), "table", row_count))
    for schema_name, view_name in view_rows:
        combined.append((str(schema_name), str(view_name), "view", None))

    truncated = False
    warnings: list[str] = []
    if len(combined) > max_tables:
        truncated = True
        combined = combined[:max_tables]
        warnings.append(f"数据表数量超过 {max_tables} 张，已截断展示前 {max_tables} 张")

    tables = []
    for schema_name, item_name, kind, row_count in combined:
        display_name = item_name if schema_name == "main" else f"{schema_name}.{item_name}"
        raw_cols = columns_by_key.get((schema_name, item_name), [])
        if len(raw_cols) > max_columns:
            truncated = True
            cols = raw_cols[:max_columns]
            warnings.append(f"表 {display_name} 字段数超过 {max_columns} 列，已截断")
        else:
            cols = raw_cols
        if kind == "view":
            warnings.append(f"视图 {display_name} 未统计行数（仅展示列结构）")
        tables.append(
            {
                "name": display_name,
                "kind": kind,
                "rowCount": row_count,
                "columns": cols,
            }
        )

    return {
        "engine": "duckdb",
        "tables": tables,
        "truncated": truncated,
        "warnings": warnings,
    }


def probe_parquet(path: str, max_columns: int) -> dict:
    import duckdb

    file_path = Path(path)
    if not file_path.is_file() or file_path.stat().st_size == 0:
        raise ValueError("empty or missing Parquet file")

    con = duckdb.connect(":memory:")
    try:
        # parquet_metadata() emits one row per (row_group, column_chunk);
        # group by row_group_id first so equal-sized row groups are not collapsed.
        row_count_row = con.execute(
            """
            SELECT COALESCE(SUM(rg_rows), 0)
            FROM (
                SELECT row_group_id, MAX(row_group_num_rows) AS rg_rows
                FROM parquet_metadata(?)
                GROUP BY row_group_id
            )
            """,
            [str(file_path)],
        ).fetchone()
        num_rows = int(row_count_row[0]) if row_count_row and row_count_row[0] is not None else 0

        raw_schema = con.execute(
            "SELECT name, type, num_children, converted_type, logical_type FROM parquet_schema(?)",
            [str(file_path)],
        ).fetchall()
        if not raw_schema:
            raise ValueError("empty Parquet schema")

        desc_rows = con.execute(
            "DESCRIBE SELECT * FROM read_parquet(?)",
            [str(file_path)],
        ).fetchall()
    finally:
        con.close()

    all_fields = [(str(row[0]), str(row[1])) for row in desc_rows]
    truncated = False
    warnings: list[str] = []
    if len(all_fields) > max_columns:
        truncated = True
        fields = all_fields[:max_columns]
        warnings.append(f"Parquet 字段数超过 {max_columns} 列，已截断")
    else:
        fields = all_fields

    table_name = file_path.stem or file_path.name
    columns = [{"name": name, "type": col_type} for name, col_type in fields]
    return {
        "engine": "parquet",
        "tables": [
            {
                "name": table_name,
                "kind": "file",
                "rowCount": num_rows,
                "columns": columns,
            }
        ],
        "truncated": truncated,
        "warnings": warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True, choices=["duckdb", "parquet"])
    parser.add_argument("--path", required=True)
    parser.add_argument("--max-tables", type=int, default=50)
    parser.add_argument("--max-columns", type=int, default=200)
    args = parser.parse_args()

    try:
        if args.engine == "duckdb":
            result = probe_duckdb(args.path, max(1, args.max_tables), max(1, args.max_columns))
        else:
            result = probe_parquet(args.path, max(1, args.max_columns))
    except Exception as exc:
        return emit_error(str(exc) or "database probe failed")

    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
