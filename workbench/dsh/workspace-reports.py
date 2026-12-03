"""
Sanitized read-only query executor for workspace-local `.duckdb`, `.parquet`, and `.csv`
report presets (ADR-0016).

Safety invariants:
- Single read-only SELECT / WITH ... SELECT statement only (re-checked in Python).
- DuckDB opened with `read_only=True` for `.duckdb` and `enable_external_access = false`
  prior to executing user SQL so queries cannot read arbitrary host files or network URLs.
- Hard row limit cap `<= 500` enforced on every query (`LIMIT max_rows + 1` for truncation check).
- JSON-only stdout contract; never writes to workspace files.
"""
import argparse
import csv
import datetime
import decimal
import json
import math
import re
import sqlite3
import sys
from pathlib import Path

MAX_ROWS_HARD_CAP = 500
MAX_SQL_LENGTH = 16000

FORBIDDEN_KEYWORDS = {
    "INSERT",
    "UPDATE",
    "DELETE",
    "DROP",
    "ALTER",
    "CREATE",
    "REPLACE",
    "ATTACH",
    "DETACH",
    "PRAGMA",
    "COPY",
    "INSTALL",
    "LOAD",
    "VACUUM",
    "TRUNCATE",
    "MERGE",
    "GRANT",
    "REVOKE",
    "CALL",
    "EXPORT",
    "IMPORT",
    "EXEC",
    "EXECUTE",
    "REINDEX",
    "ANALYZE",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "SAVEPOINT",
    "RELEASE",
    "SET",
    "RESET",
    "USE",
    "PREPARE",
    "DEALLOCATE",
    "LOAD_EXTENSION",
}

FORBIDDEN_COMMENT_RE = re.compile(
    r"\b(?:" + "|".join(sorted(FORBIDDEN_KEYWORDS)) + r")\b",
    re.IGNORECASE,
)
SAFE_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


def emit_error(message: str, code: str = "REPORT_QUERY_ERROR") -> int:
    sys.stdout.write(json.dumps({"error": message, "code": code}, ensure_ascii=False))
    return 1


def validate_and_bind_sql(sql: str, params_dict: dict) -> tuple[str, list]:
    """Validate single read-only SELECT/WITH SQL and convert named :k/$k params to ?."""
    if not isinstance(sql, str) or "\x00" in sql:
        raise ValueError("SQL query must be a valid string without NUL bytes")
    trimmed = sql.strip()
    if not trimmed or len(trimmed) > MAX_SQL_LENGTH:
        raise ValueError("SQL query is empty or exceeds maximum length")

    tokens: list[tuple[str, str, int]] = []
    out_chars: list[str] = []
    bound_values: list = []
    paren_depth = 0
    i = 0
    n = len(trimmed)

    while i < n:
        ch = trimmed[i]
        nxt = trimmed[i + 1] if i + 1 < n else ""

        if ch.isspace():
            out_chars.append(ch)
            i += 1
            continue

        # Line comment
        if ch == "-" and nxt == "-":
            end = i + 2
            while end < n and trimmed[end] not in ("\n", "\r"):
                end += 1
            body = trimmed[i + 2 : end]
            if ";" in body or FORBIDDEN_COMMENT_RE.search(body):
                raise ValueError("SQL comment contains forbidden keyword or separator")
            out_chars.append(" ")
            i = end
            continue

        # Block comment
        if ch == "/" and nxt == "*":
            if i + 2 < n and trimmed[i + 2] == "!":
                raise ValueError("Executable SQL conditional comments are not permitted")
            close_idx = trimmed.find("*/", i + 2)
            if close_idx == -1:
                raise ValueError("Unclosed SQL block comment")
            body = trimmed[i + 2 : close_idx]
            if ";" in body or FORBIDDEN_COMMENT_RE.search(body):
                raise ValueError("SQL comment contains forbidden keyword or separator")
            out_chars.append(" ")
            i = close_idx + 2
            continue

        # Single-quoted string literal
        if ch == "'":
            end = i + 1
            closed = False
            while end < n:
                if trimmed[end] == "'":
                    if end + 1 < n and trimmed[end + 1] == "'":
                        end += 2
                        continue
                    closed = True
                    end += 1
                    break
                end += 1
            if not closed:
                raise ValueError("Unclosed SQL string literal")
            raw = trimmed[i:end]
            tokens.append(("string", raw, paren_depth))
            out_chars.append(raw)
            i = end
            continue

        # Double-quoted or backtick identifier
        if ch in ('"', "`"):
            quote = ch
            end = i + 1
            closed = False
            while end < n:
                if trimmed[end] == quote:
                    if end + 1 < n and trimmed[end + 1] == quote:
                        end += 2
                        continue
                    closed = True
                    end += 1
                    break
                end += 1
            if not closed:
                raise ValueError("Unclosed quoted SQL identifier")
            raw = trimmed[i:end]
            tokens.append(("ident", raw, paren_depth))
            out_chars.append(raw)
            i = end
            continue

        if ch == "[":
            close_idx = trimmed.find("]", i + 1)
            if close_idx == -1:
                raise ValueError("Unclosed bracketed SQL identifier")
            raw = trimmed[i : close_idx + 1]
            tokens.append(("ident", raw, paren_depth))
            out_chars.append(raw)
            i = close_idx + 1
            continue

        if ch == ";":
            tokens.append(("semi", ";", paren_depth))
            i += 1
            continue

        if ch == "(":
            paren_depth += 1
            tokens.append(("lparen", "(", paren_depth))
            out_chars.append("(")
            i += 1
            continue

        if ch == ")":
            paren_depth -= 1
            if paren_depth < 0:
                raise ValueError("Unbalanced closing parenthesis in SQL query")
            tokens.append(("rparen", ")", paren_depth))
            out_chars.append(")")
            i += 1
            continue

        if ch == ":" and nxt == ":":
            tokens.append(("op", "::", paren_depth))
            out_chars.append("::")
            i += 2
            continue

        if ch in (":", "$") and (nxt.isalpha() or nxt == "_"):
            end = i + 2
            while end < n and (trimmed[end].isalnum() or trimmed[end] == "_"):
                end += 1
            param_name = trimmed[i + 1 : end]
            tokens.append(("param", param_name, paren_depth))
            out_chars.append("?")
            bound_values.append(params_dict.get(param_name, None))
            i = end
            continue

        if ch == "?":
            raise ValueError("Positional ? parameters are not allowed; use named :filterKey parameters")

        if ch.isalpha() or ch == "_":
            end = i + 1
            while end < n and (trimmed[end].isalnum() or trimmed[end] == "_"):
                end += 1
            raw = trimmed[i:end]
            tokens.append(("word", raw.upper(), paren_depth))
            out_chars.append(raw)
            i = end
            continue

        tokens.append(("punct", ch, paren_depth))
        out_chars.append(ch)
        i += 1

    if paren_depth != 0:
        raise ValueError("Unbalanced parentheses in SQL query")
    if not tokens:
        raise ValueError("SQL query contains no executable tokens")

    semi_count = 0
    for idx, (tok_type, _, _) in enumerate(tokens):
        if tok_type == "semi":
            semi_count += 1
            if semi_count > 1 or idx != len(tokens) - 1:
                raise ValueError("Multiple SQL statements (semicolons) are not allowed")

    effective = tokens[:-1] if semi_count == 1 else tokens
    if not effective:
        raise ValueError("SQL query must be a non-empty SELECT statement")

    for tok_type, tok_val, _ in effective:
        if tok_type == "word" and tok_val in FORBIDDEN_KEYWORDS:
            raise ValueError(f'Forbidden SQL keyword "{tok_val}" in read-only report query')

    first_type, first_val, _ = effective[0]
    if first_type != "word" or first_val not in ("SELECT", "WITH"):
        raise ValueError("Read-only report SQL must start with SELECT or WITH ... SELECT")

    if first_val == "WITH":
        has_top_select = any(
            idx > 0 and depth == 0 and tok_type == "word" and tok_val == "SELECT"
            for idx, (tok_type, tok_val, depth) in enumerate(effective)
        )
        if not has_top_select:
            raise ValueError("WITH statement must terminate in a top-level SELECT query")

    return "".join(out_chars).strip(), bound_values


def to_json_value(value):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, decimal.Decimal):
        num = float(value)
        return num if math.isfinite(num) else str(value)
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray, memoryview)):
        return bytes(value).hex()
    return str(value)


def normalize_rows(description, raw_rows, max_rows: int) -> tuple[list[str], list[dict], bool]:
    columns = [str(col[0]) for col in (description or [])]
    truncated = len(raw_rows) > max_rows
    sliced = raw_rows[:max_rows]
    rows = []
    for raw in sliced:
        row_obj = {}
        for idx, col in enumerate(columns):
            row_obj[col] = to_json_value(raw[idx] if idx < len(raw) else None)
        rows.append(row_obj)
    return columns, rows, truncated


def safe_stem_alias(file_path: Path) -> str | None:
    stem = re.sub(r"[^A-Za-z0-9_]+", "_", file_path.stem).strip("_")
    if not stem or stem[0].isdigit():
        return None
    if stem.lower() in ("data", "report_source"):
        return None
    if not SAFE_IDENT_RE.match(stem):
        return None
    return stem


def run_duckdb_query(path: str, rewritten_sql: str, bound_values: list, max_rows: int) -> dict:
    import duckdb

    file_path = Path(path)
    if not file_path.is_file() or file_path.stat().st_size == 0:
        raise ValueError("empty or missing DuckDB file")

    con = duckdb.connect(str(file_path), read_only=True)
    try:
        con.execute("SET enable_external_access = false")
        wrapped = f"SELECT * FROM ({rewritten_sql}) AS _phytory_report_subq LIMIT ?"
        cursor = con.execute(wrapped, bound_values + [max_rows + 1])
        raw_rows = cursor.fetchall()
        columns, rows, truncated = normalize_rows(cursor.description, raw_rows, max_rows)
    finally:
        con.close()

    return {
        "engine": "duckdb",
        "columns": columns,
        "rows": rows,
        "rowCount": len(rows),
        "truncated": truncated,
        "warnings": [f"结果超过 {max_rows} 行上限，已截断"] if truncated else [],
    }


def run_parquet_query(path: str, rewritten_sql: str, bound_values: list, max_rows: int) -> dict:
    import duckdb

    file_path = Path(path)
    if not file_path.is_file() or file_path.stat().st_size == 0:
        raise ValueError("empty or missing Parquet file")

    con = duckdb.connect(":memory:")
    try:
        con.execute("CREATE TEMP TABLE data AS SELECT * FROM read_parquet(?)", [str(file_path)])
        con.execute("CREATE TEMP VIEW report_source AS SELECT * FROM data")
        alias = safe_stem_alias(file_path)
        if alias:
            con.execute(f'CREATE TEMP VIEW "{alias}" AS SELECT * FROM data')
        con.execute("SET enable_external_access = false")
        wrapped = f"SELECT * FROM ({rewritten_sql}) AS _phytory_report_subq LIMIT ?"
        cursor = con.execute(wrapped, bound_values + [max_rows + 1])
        raw_rows = cursor.fetchall()
        columns, rows, truncated = normalize_rows(cursor.description, raw_rows, max_rows)
    finally:
        con.close()

    return {
        "engine": "parquet",
        "columns": columns,
        "rows": rows,
        "rowCount": len(rows),
        "truncated": truncated,
        "warnings": [f"结果超过 {max_rows} 行上限，已截断"] if truncated else [],
    }


def parse_csv_cell(raw: str | None):
    if raw is None:
        return None
    s = raw.strip()
    if s == "":
        return None
    if s.lower() == "true":
        return 1
    if s.lower() == "false":
        return 0
    try:
        return int(s)
    except ValueError:
        pass
    try:
        val = float(s)
        return val if math.isfinite(val) else s
    except ValueError:
        return raw


def run_csv_sqlite_fallback(file_path: Path, rewritten_sql: str, bound_values: list, max_rows: int) -> dict:
    with file_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        fieldnames = [name for name in (reader.fieldnames or []) if name is not None and name != ""]
        if not fieldnames:
            return {
                "engine": "csv",
                "columns": [],
                "rows": [],
                "rowCount": 0,
                "truncated": False,
                "warnings": ["CSV 文件不包含表头列"],
            }
        raw_records = list(reader)

    con = sqlite3.connect(":memory:")
    try:
        quoted_cols = [f'"{col.replace(chr(34), chr(34) * 2)}"' for col in fieldnames]
        con.execute(f"CREATE TABLE data ({', '.join(quoted_cols)})")
        placeholders = ", ".join(["?"] * len(fieldnames))
        insert_sql = f"INSERT INTO data ({', '.join(quoted_cols)}) VALUES ({placeholders})"
        con.executemany(
            insert_sql,
            [[parse_csv_cell(rec.get(col)) for col in fieldnames] for rec in raw_records],
        )
        con.execute("CREATE VIEW report_source AS SELECT * FROM data")
        alias = safe_stem_alias(file_path)
        if alias:
            con.execute(f'CREATE VIEW "{alias}" AS SELECT * FROM data')
        con.execute("PRAGMA query_only = ON")
        wrapped = f"SELECT * FROM ({rewritten_sql}) AS _phytory_report_subq LIMIT ?"
        cursor = con.execute(wrapped, bound_values + [max_rows + 1])
        raw_rows = cursor.fetchall()
        columns, rows, truncated = normalize_rows(cursor.description, raw_rows, max_rows)
    finally:
        con.close()

    return {
        "engine": "csv",
        "columns": columns,
        "rows": rows,
        "rowCount": len(rows),
        "truncated": truncated,
        "warnings": [f"结果超过 {max_rows} 行上限，已截断"] if truncated else [],
    }


def run_csv_query(path: str, rewritten_sql: str, bound_values: list, max_rows: int) -> dict:
    file_path = Path(path)
    if not file_path.is_file():
        raise ValueError("missing CSV file")
    if file_path.stat().st_size == 0:
        return {
            "engine": "csv",
            "columns": [],
            "rows": [],
            "rowCount": 0,
            "truncated": False,
            "warnings": ["CSV 文件为空"],
        }

    try:
        import duckdb
    except ImportError:
        return run_csv_sqlite_fallback(file_path, rewritten_sql, bound_values, max_rows)

    con = duckdb.connect(":memory:")
    try:
        con.execute("CREATE TEMP TABLE data AS SELECT * FROM read_csv_auto(?, header=true)", [str(file_path)])
        con.execute("CREATE TEMP VIEW report_source AS SELECT * FROM data")
        alias = safe_stem_alias(file_path)
        if alias:
            con.execute(f'CREATE TEMP VIEW "{alias}" AS SELECT * FROM data')
        con.execute("SET enable_external_access = false")
        wrapped = f"SELECT * FROM ({rewritten_sql}) AS _phytory_report_subq LIMIT ?"
        cursor = con.execute(wrapped, bound_values + [max_rows + 1])
        raw_rows = cursor.fetchall()
        columns, rows, truncated = normalize_rows(cursor.description, raw_rows, max_rows)
    finally:
        con.close()

    return {
        "engine": "csv",
        "columns": columns,
        "rows": rows,
        "rowCount": len(rows),
        "truncated": truncated,
        "warnings": [f"结果超过 {max_rows} 行上限，已截断"] if truncated else [],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True, choices=["duckdb", "parquet", "csv"])
    parser.add_argument("--path", required=True)
    parser.add_argument("--sql", required=True)
    parser.add_argument("--params-json", default="{}")
    parser.add_argument("--max-rows", type=int, default=200)
    args = parser.parse_args()

    max_rows = min(max(1, int(args.max_rows)), MAX_ROWS_HARD_CAP)

    try:
        raw_params = json.loads(args.params_json or "{}")
        if not isinstance(raw_params, dict):
            raise ValueError("params-json must be a JSON object")
        rewritten_sql, bound_values = validate_and_bind_sql(args.sql, raw_params)

        if args.engine == "duckdb":
            result = run_duckdb_query(args.path, rewritten_sql, bound_values, max_rows)
        elif args.engine == "parquet":
            result = run_parquet_query(args.path, rewritten_sql, bound_values, max_rows)
        else:
            result = run_csv_query(args.path, rewritten_sql, bound_values, max_rows)
    except Exception as exc:
        return emit_error(str(exc) or "read-only report query failed")

    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
