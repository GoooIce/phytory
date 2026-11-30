from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest

from scripts.stitch_unpack import main, unpack_stitch_output


def test_unpack_stitch_image_and_copy(tmp_path: Path) -> None:
    png_bytes = b"\x89PNG\r\n\x1a\nfake-png-body"
    src = tmp_path / "step-77.txt"
    src.write_text(
        json.dumps({"image": base64.b64encode(png_bytes).decode("ascii"), "imageMetadata": {"mimeType": "png"}}),
        encoding="utf-8",
    )
    out = tmp_path / "designs" / "screen.png"
    copy_dest = tmp_path / "artifacts" / "screen.png"

    kind = unpack_stitch_output(src, out, [copy_dest])
    assert kind.startswith("image (")
    assert out.read_bytes() == png_bytes
    assert copy_dest.read_bytes() == png_bytes


def test_unpack_stitch_html(tmp_path: Path) -> None:
    html = "<!DOCTYPE html><html><body>ok</body></html>"
    src = tmp_path / "step-78.txt"
    src.write_text(json.dumps({"html": html}), encoding="utf-8")
    out = tmp_path / "designs" / "screen.html"

    rc = main(["--in", str(src), "--out", str(out)])
    assert rc == 0
    assert out.read_text(encoding="utf-8") == html


def test_unpack_stitch_rejects_unknown_keys(tmp_path: Path) -> None:
    src = tmp_path / "bad.txt"
    src.write_text(json.dumps({"unexpected": 123}), encoding="utf-8")
    with pytest.raises(ValueError, match="Unsupported Stitch payload keys"):
        unpack_stitch_output(src, tmp_path / "out.bin")
