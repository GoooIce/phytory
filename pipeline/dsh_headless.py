"""Headless dsh adapter (ticket 06; invocation seam ticket 36).

Thin compatibility surface over :mod:`pipeline.dsh_invocation`. dsh still owns
the model/tool loop (PRD NF-7); this module only exposes the historical
headless helper names used by the query driver, proposer, LIVE bridge and CLI.

Usage:
    DEEPSEEK_API_KEY=... .venv/bin/python -m pipeline.dsh_headless \
        --json "Return exactly this JSON: {\"ok\": true}"
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Sequence

from . import dsh_invocation as DI

DSH_VERSION = DI.DSH_VERSION
DSH_PACKAGE = DI.DSH_PACKAGE
DSH_SUBMODULE_COMMIT = DI.DSH_SUBMODULE_COMMIT
DEFAULT_TIMEOUT = DI.DEFAULT_TIMEOUT
DEFAULT_HOME = DI.DEFAULT_HOME
HeadlessError = DI.DshInvocationError


def run_headless(
    prompt: str,
    *,
    dsh_home: str | Path | None = None,
    cwd: str | Path | None = None,
    timeout: int = DEFAULT_TIMEOUT,
    dsh_bin: str | None = None,
    patches: Sequence[str | Path] | None = None,
) -> dict:
    """Run one headless task; return text, session id, events, and stderr."""
    result = DI.invoke(
        DI.DshRequest(
            prompt=prompt,
            dsh_home=dsh_home,
            cwd=cwd,
            timeout=timeout,
            dsh_bin=dsh_bin,
            patches=tuple(patches or ()),
        )
    )
    return result.to_dict()


def run_headless_stream(
    prompt: str,
    *,
    dsh_home: str | Path | None = None,
    cwd: str | Path | None = None,
    timeout: int = DEFAULT_TIMEOUT,
    dsh_bin: str | None = None,
    patches: Sequence[str | Path] | None = None,
    on_event: Any = None,
    should_stop: Any = None,
) -> dict:
    """Run one headless task and stream parsed events through ``on_event``."""
    result = DI.invoke(
        DI.DshRequest(
            prompt=prompt,
            dsh_home=dsh_home,
            cwd=cwd,
            timeout=timeout,
            dsh_bin=dsh_bin,
            patches=tuple(patches or ()),
            on_event=on_event,
            should_stop=should_stop,
        )
    )
    return result.to_dict()


def run_headless_json(prompt: str, **kwargs: Any) -> Any:
    """Run headless and parse the final text as JSON."""
    result = run_headless(prompt, **kwargs)
    try:
        return json.loads(result["text"])
    except json.JSONDecodeError as exc:
        raise HeadlessError(
            f"final response is not JSON: {result['text'][:200]}"
        ) from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Relation Agent headless dsh smoke")
    parser.add_argument("prompt", nargs="+", help="task text")
    parser.add_argument("--dsh-home", default=None)
    parser.add_argument("--cwd", default=None)
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    parser.add_argument("--dsh-bin", default=None)
    parser.add_argument(
        "--json", action="store_true", help="parse and print the final text as JSON"
    )
    args = parser.parse_args(argv)
    prompt = " ".join(args.prompt)
    try:
        if args.json:
            result = run_headless_json(
                prompt,
                dsh_home=args.dsh_home,
                cwd=args.cwd,
                timeout=args.timeout,
                dsh_bin=args.dsh_bin,
            )
            print(json.dumps(result, ensure_ascii=False))
        else:
            result = run_headless(
                prompt,
                dsh_home=args.dsh_home,
                cwd=args.cwd,
                timeout=args.timeout,
                dsh_bin=args.dsh_bin,
            )
            print(result["text"])
    except (HeadlessError, ValueError) as exc:
        print(f"dsh-headless: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
