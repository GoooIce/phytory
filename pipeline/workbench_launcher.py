"""Universal Phytory workbench launcher CLI (owns base dsh web boot)."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Mapping, Sequence

from . import dsh_invocation as DI
from . import workbench_overlay as WO

DEFAULT_MODEL_ENV = "PHYTORY_TEST_DEFAULT_MODEL"
DEFAULT_REASONING_EFFORT_ENV = "PHYTORY_TEST_DEFAULT_REASONING_EFFORT"


def web_overlay(
    path: str | Path | None = None,
    *,
    dsh_home: str | Path | None = None,
    task_control: bool = True,
    shared_canvases: bool = False,
    desktop_persistence: bool = False,
    state_dir: str | Path | None = None,
    trusted_hosts: Sequence[str] = (),
    domain_extensions: Sequence[dict[str, Any]] = (),
    extra_hmr_roots: Sequence[str] = (),
    extra_patches: Sequence[dict[str, Any]] = (),
    default_preset: str | None = "standard",
    default_model: str | Mapping[str, Any] | None = None,
    default_reasoning_effort: str | None = None,
    enable_hmr: bool = True,
) -> Path:
    """Write the neutral Phytory web overlay."""
    home = Path(dsh_home) if dsh_home else DI.DEFAULT_HOME
    target = (
        Path(path)
        if path is not None
        else home.resolve() / "patches" / "phytory-web.overlay.yml"
    )
    return WO.generate_base_overlay(
        target,
        trusted_hosts=trusted_hosts,
        task_control=task_control,
        shared_canvases=shared_canvases,
        desktop_persistence=desktop_persistence,
        state_dir=state_dir,
        domain_extensions=domain_extensions,
        extra_hmr_roots=extra_hmr_roots,
        extra_patches=extra_patches,
        default_preset=default_preset,
        default_model=default_model,
        default_reasoning_effort=default_reasoning_effort,
        enable_hmr=enable_hmr,
    )


def start_web(
    *,
    port: int = 3080,
    host: str = "127.0.0.1",
    dsh_home: str | Path | None = None,
    dsh_bin: str | None = None,
    task_control: bool = True,
    shared_canvases: bool = False,
    desktop_persistence: bool = False,
    state_dir: str | Path | None = None,
    default_preset: str | None = "standard",
    default_model: str | Mapping[str, Any] | None = None,
    default_reasoning_effort: str | None = None,
    enable_hmr: bool = True,
) -> int:
    """Generate the neutral base overlay and launch dsh web in the foreground."""
    overlay = web_overlay(
        dsh_home=dsh_home,
        task_control=task_control,
        shared_canvases=shared_canvases,
        desktop_persistence=desktop_persistence,
        state_dir=state_dir,
        default_preset=default_preset,
        default_model=default_model,
        default_reasoning_effort=default_reasoning_effort,
        enable_hmr=enable_hmr,
    )
    command = DI.launcher_command(
        profile="web",
        patches=[overlay],
        args=[
            "--host",
            host,
            "--port",
            str(port),
            "--no-open",
        ],
        dsh_bin=dsh_bin,
    )
    return subprocess.run(command, check=False).returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=3080)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--dsh-home", default=None)
    parser.add_argument("--dsh-bin", default=None)
    parser.add_argument(
        "--overlay-only",
        action="store_true",
        help="write the base web overlay and exit without starting dsh",
    )
    parser.add_argument(
        "--task-control",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="enable bounded native research tasks (default)",
    )
    parser.add_argument(
        "--shared-canvases",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="store editable canvases on the host for all clients",
    )
    parser.add_argument(
        "--desktop-persistence",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="enable ADR 0039 host persistence routes and host-backed canvas storage",
    )
    parser.add_argument("--state-dir", default=None)
    parser.add_argument(
        "--default-model",
        default=None,
        help=(
            "override dsh agent-default-model as '<provider>:<model>' "
            f"(falls back to {DEFAULT_MODEL_ENV})"
        ),
    )
    parser.add_argument(
        "--default-reasoning-effort",
        default=None,
        help=(
            "optional reasoningEffort paired with --default-model "
            f"(falls back to {DEFAULT_REASONING_EFFORT_ENV})"
        ),
    )
    args = parser.parse_args(argv)
    default_model = (
        args.default_model
        if args.default_model is not None
        else os.environ.get(DEFAULT_MODEL_ENV)
    )
    default_reasoning_effort = (
        args.default_reasoning_effort
        if args.default_reasoning_effort is not None
        else os.environ.get(DEFAULT_REASONING_EFFORT_ENV)
    )
    try:
        if args.overlay_only:
            print(
                web_overlay(
                    dsh_home=args.dsh_home,
                    task_control=args.task_control,
                    shared_canvases=args.shared_canvases,
                    desktop_persistence=args.desktop_persistence,
                    state_dir=args.state_dir,
                    default_model=default_model,
                    default_reasoning_effort=default_reasoning_effort,
                )
            )
            return 0
        return start_web(
            port=args.port,
            host=args.host,
            dsh_home=args.dsh_home,
            dsh_bin=args.dsh_bin,
            task_control=args.task_control,
            shared_canvases=args.shared_canvases,
            desktop_persistence=args.desktop_persistence,
            state_dir=args.state_dir,
            default_model=default_model,
            default_reasoning_effort=default_reasoning_effort,
        )
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"workbench-launcher: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
