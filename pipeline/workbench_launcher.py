"""Universal Phytory workbench launcher CLI (owns base dsh web boot)."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path
from typing import Any, Sequence

from . import dsh_invocation as DI
from . import workbench_overlay as WO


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
        enable_hmr=enable_hmr,
    )


def start_web(
    *,
    port: int = 3080,
    host: str = "127.0.0.1",
    dsh_home: str | Path | None = None,
    dsh_bin: str | None = None,
    task_control: bool = True,
    shared_canvases: bool | None = None,
    desktop_persistence: bool = False,
    state_dir: str | Path | None = None,
    lan_host: str | None = None,
    lan_name: str | None = None,
    native_port: int | None = None,
    default_preset: str | None = "standard",
    enable_hmr: bool = True,
) -> int:
    """Generate the neutral base overlay and launch dsh web in the foreground."""
    if lan_host is not None:
        if not lan_name:
            raise ValueError("--lan-name is required when --lan-host is set")
        from .lan_web import lan_environment

        if host != "127.0.0.1":
            raise ValueError("LAN mode keeps the native host on 127.0.0.1")
        native_port = port + 1 if native_port is None else native_port
        lan_environment(lan_host, lan_name, port, native_port)

    overlay = web_overlay(
        dsh_home=dsh_home,
        task_control=task_control,
        shared_canvases=(
            lan_host is not None if shared_canvases is None else shared_canvases
        ),
        desktop_persistence=desktop_persistence,
        state_dir=state_dir,
        default_preset=default_preset,
        enable_hmr=enable_hmr,
    )
    command = DI.launcher_command(
        profile="web",
        patches=[overlay],
        args=[
            "--host",
            host,
            "--port",
            str(native_port if lan_host is not None else port),
            "--no-open",
        ],
        dsh_bin=dsh_bin,
    )
    if lan_host is not None:
        from .lan_web import run_lan_web

        assert lan_name is not None
        assert native_port is not None
        command.extend(["--public-url", f"http://{lan_name}:{port}/"])
        return run_lan_web(
            command,
            host=lan_host,
            name=lan_name,
            port=port,
            native_port=native_port,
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
        default=None,
        help="store editable canvases on the host for all clients (default in LAN mode)",
    )
    parser.add_argument(
        "--desktop-persistence",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="enable ADR 0039 host persistence routes and host-backed canvas storage",
    )
    parser.add_argument("--state-dir", default=None)
    parser.add_argument(
        "--lan-host",
        default=None,
        help="private interface IPv4; serve plain LAN HTTP without a browser login",
    )
    parser.add_argument(
        "--lan-name",
        default=None,
        help="mDNS .local hostname (required when --lan-host is set)",
    )
    parser.add_argument(
        "--native-port",
        type=int,
        default=None,
        help="private loopback upstream port (LAN mode; defaults to port + 1)",
    )
    args = parser.parse_args(argv)
    if args.lan_host is not None and not args.lan_name:
        print("workbench-launcher: --lan-name is required when --lan-host is set", file=sys.stderr)
        return 1
    if args.overlay_only:
        print(
            web_overlay(
                dsh_home=args.dsh_home,
                task_control=args.task_control,
                shared_canvases=(
                    args.lan_host is not None
                    if args.shared_canvases is None
                    else args.shared_canvases
                ),
                desktop_persistence=args.desktop_persistence,
                state_dir=args.state_dir,
            )
        )
        return 0
    try:
        return start_web(
            port=args.port,
            host=args.host,
            dsh_home=args.dsh_home,
            dsh_bin=args.dsh_bin,
            task_control=args.task_control,
            shared_canvases=args.shared_canvases,
            desktop_persistence=args.desktop_persistence,
            state_dir=args.state_dir,
            lan_host=args.lan_host,
            lan_name=args.lan_name,
            native_port=args.native_port,
        )
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"workbench-launcher: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
