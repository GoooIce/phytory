"""Build pinned dsh launcher commands for the local workbench."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Sequence

DSH_VERSION = "0.2.1-rc.2"
DSH_PACKAGE = f"@deepseek-ai/dsh@{DSH_VERSION}"
DEFAULT_HOME = Path(os.environ.get("PHYTORY_DSH_HOME") or (Path.home() / ".phytory" / "dsh-home"))


def _base(dsh_bin: str | None) -> list[str]:
    return [dsh_bin] if dsh_bin else ["npx", "--yes", DSH_PACKAGE]


def _patch_args(patches: Sequence[str | Path]) -> list[str]:
    args: list[str] = []
    for patch in patches:
        args.extend(["--patch", str(Path(patch).resolve())])
    return args


def launcher_command(
    *,
    profile: str,
    patches: Sequence[str | Path] = (),
    args: Sequence[str] = (),
    dsh_bin: str | None = None,
) -> list[str]:
    """Build a launcher-form command (flags before the app's own args)."""
    command = [*_base(dsh_bin), "--profile", profile, *_patch_args(patches)]
    command.extend(args)
    return command


__all__ = [
    "DSH_VERSION",
    "DSH_PACKAGE",
    "DEFAULT_HOME",
    "launcher_command",
]
