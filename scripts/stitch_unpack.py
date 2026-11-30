#!/usr/bin/env python3
"""Unpack Stitch MCP `download_file` JSON step outputs (image base64 or HTML)."""

from __future__ import annotations

import argparse
import base64
import json
import shutil
import sys
from pathlib import Path


def unpack_stitch_output(input_path: Path, out_path: Path, copy_paths: list[Path] | None = None) -> str:
    """Decode a Stitch `download_file` JSON payload into `out_path` and optional copies."""
    raw = input_path.read_text(encoding="utf-8").strip()
    payload = json.loads(raw)
    if not isinstance(payload, dict):
        raise ValueError(f"Expected JSON object in {input_path}")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    kind: str
    if isinstance(payload.get("image"), str):
        data = base64.b64decode(payload["image"])
        out_path.write_bytes(data)
        kind = f"image ({len(data)} bytes)"
    elif isinstance(payload.get("html"), str):
        html_text = payload["html"]
        out_path.write_text(html_text, encoding="utf-8")
        kind = f"html ({len(html_text)} chars)"
    elif isinstance(payload.get("data"), str):
        data = base64.b64decode(payload["data"])
        out_path.write_bytes(data)
        kind = f"binary ({len(data)} bytes)"
    else:
        keys = ", ".join(sorted(payload.keys()))
        raise ValueError(f"Unsupported Stitch payload keys in {input_path}: {keys}")

    for extra in copy_paths or []:
        extra.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(out_path, extra)

    return kind


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Decode Stitch MCP download_file JSON output to disk.")
    parser.add_argument("--in", dest="input_path", required=True, type=Path, help="Path to saved Stitch step output JSON.")
    parser.add_argument("--out", dest="out_path", required=True, type=Path, help="Destination file path (.png or .html).")
    parser.add_argument(
        "--copy",
        dest="copy_paths",
        action="append",
        default=[],
        type=Path,
        help="Optional extra copy path (e.g. artifact dir for markdown embedding). Repeatable.",
    )
    args = parser.parse_args(argv)
    try:
        kind = unpack_stitch_output(args.input_path, args.out_path, args.copy_paths)
        print(f"[stitch-unpack] wrote {kind} -> {args.out_path}")
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"[stitch-unpack] error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
