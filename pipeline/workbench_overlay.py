"""Neutral Phytory bare dev-web overlay builder and writer (ADR 0040 / ADR 0041).

Scoped strictly to pure-Python bare dev-web launches without Domain Packs (so
`check-python` remains isolated without Node subprocesses). Desktop
(`apps/desktop/src/runtime-overlay.mjs`) and Domain-Pack Preview Web
(`scripts/preview_domain_pack.mjs`) share the canonical Node ESM overlay builder
at `packages/workbench-protocols/src/dsh-runtime-overlay.mjs`.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any, Sequence

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_HOST_ENTRY = PROJECT_ROOT / "workbench" / "dsh" / "index.mjs"
DEFAULT_HMR_ROOTS = ("workbench/dsh", "packages/workbench-protocols/src")
DEFAULT_PYTHON_ARGS = ("-s", "-B", "-E")


def build_base_overlay(
    *,
    host_entry: str | Path = DEFAULT_HOST_ENTRY,
    mount_prefix: str = "/thoughtdag",
    trusted_hosts: Sequence[str] = (),
    task_control: bool = True,
    shared_canvases: bool = False,
    desktop_persistence: bool = False,
    state_dir: str | Path | None = None,
    python_bin: str | Path | None = None,
    python_args: Sequence[str] | None = None,
    domain_extensions: Sequence[dict[str, Any]] = (),
    enable_hmr: bool = True,
    hmr_base: str | Path = PROJECT_ROOT,
    hmr_roots: Sequence[str] | None = None,
    extra_hmr_roots: Sequence[str] = (),
    extra_patches: Sequence[dict[str, Any]] = (),
    default_preset: str | None = "standard",
) -> list[dict[str, Any]]:
    """Build the neutral Phytory dsh --patch overlay without domain coupling."""
    entry = Path(host_entry).resolve()
    if not entry.is_file():
        raise ValueError(f"Phytory workbench host entry not found: {entry}")

    host_config: dict[str, Any] = {
        "mountPrefix": mount_prefix,
        "trustedHosts": [str(item) for item in trusted_hosts],
    }
    if task_control:
        host_config["taskControl"] = True
    if shared_canvases:
        host_config["sharedCanvases"] = True
    if desktop_persistence:
        host_config["desktopPersistence"] = True
    if state_dir is not None:
        host_config["stateDir"] = str(state_dir)
    if python_bin is not None and str(python_bin).strip():
        resolved_python = str(python_bin).strip()
        host_config["python"] = resolved_python
        host_config["pythonBin"] = resolved_python
        host_config["pythonArgs"] = (
            [str(arg) for arg in python_args]
            if python_args is not None
            else list(DEFAULT_PYTHON_ARGS)
        )
    elif python_args is not None:
        host_config["pythonArgs"] = [str(arg) for arg in python_args]
    if domain_extensions:
        host_config["domainExtensions"] = copy.deepcopy(list(domain_extensions))

    overlay: list[dict[str, Any]] = [
        {"id": "ui-sidebar", "disabled": True},
        {
            "insert": [
                {
                    "id": "thoughtdag",
                    "name": entry.as_uri(),
                    "config": host_config,
                }
            ]
        },
    ]

    if enable_hmr:
        roots = list(DEFAULT_HMR_ROOTS if hmr_roots is None else hmr_roots)
        for root in extra_hmr_roots:
            if root not in roots:
                roots.append(root)
        overlay.append(
            {
                "id": "hmr",
                "config": {
                    "base": Path(hmr_base).resolve().as_uri(),
                    "root": roots,
                },
            }
        )

    for patch in extra_patches:
        overlay.append(copy.deepcopy(patch))

    if default_preset is not None:
        overlay.append(
            {
                "insert": [
                    {
                        "id": "agent-preset-registry",
                        "name": "@deepseek-ai/dsh-agent-preset-registry",
                        "config": {"default": default_preset},
                    }
                ]
            }
        )

    return overlay


def generate_base_overlay(path: str | Path, **kwargs: Any) -> Path:
    """Serialize the neutral base overlay JSON (valid YAML) to ``path``."""
    overlay = build_base_overlay(**kwargs)
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps(overlay, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return target


__all__ = [
    "DEFAULT_HOST_ENTRY",
    "DEFAULT_HMR_ROOTS",
    "DEFAULT_PYTHON_ARGS",
    "build_base_overlay",
    "generate_base_overlay",
]
