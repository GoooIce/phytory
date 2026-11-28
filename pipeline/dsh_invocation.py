"""One dsh invocation seam (ticket 36).

Callers hand over a prompt, home/cwd, patches, timeout and an optional
cancellation token. This module owns the npx package pin, launcher/profile
ordering, process lifecycle, NDJSON parsing and final/error/session
settlement. Buffered and streaming are internal strategies: the only caller-
visible difference is that an observer receives events in stream order.

dsh still owns the agent loop (PRD NF-7); this is a launcher, not an agent.
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Sequence

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DSH_VERSION = "0.2.1-rc.2"
DSH_PACKAGE = f"@deepseek-ai/dsh@{DSH_VERSION}"
DSH_SUBMODULE_COMMIT = "687f282e8625c6b8d11ff58211a90524be2e4317"
DEFAULT_TIMEOUT = 300
DEFAULT_HOME = Path(os.environ.get("PHYTORY_DSH_HOME") or (Path.home() / ".phytory" / "dsh-home"))


class DshInvocationError(RuntimeError):
    """dsh failed, timed out, was cancelled, or produced no final event."""


class DshTimeoutError(DshInvocationError):
    """The process exceeded its deadline and was killed."""


class DshCancelledError(DshInvocationError):
    """A cancellation token stopped the process before completion."""


@dataclass
class CancellationToken:
    """Cooperative cancellation shared with the process watcher."""

    _event: threading.Event = field(default_factory=threading.Event)

    def cancel(self) -> None:
        self._event.set()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()


@dataclass(frozen=True)
class DshRequest:
    prompt: str
    dsh_home: str | Path | None = None
    cwd: str | Path | None = None
    timeout: int = DEFAULT_TIMEOUT
    dsh_bin: str | None = None
    patches: Sequence[str | Path] = ()
    profile: str = "headless"
    json_output: bool = True
    cancel_token: CancellationToken | None = None
    on_event: Callable[[dict], None] | None = None
    should_stop: Callable[[], bool] | None = None


@dataclass(frozen=True)
class DshResult:
    text: str
    session_id: str | None
    events: list[dict]
    stderr: str
    exit_code: int

    def to_dict(self) -> dict:
        return {
            "text": self.text,
            "session_id": self.session_id,
            "events": self.events,
            "stderr": self.stderr,
        }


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


def headless_command(request: DshRequest) -> list[str]:
    """Build the headless command, including the patch/no-patch form."""
    app_args = ["--json"] if request.json_output else []
    if request.patches:
        return launcher_command(
            profile=request.profile,
            patches=request.patches,
            args=app_args,
            dsh_bin=request.dsh_bin,
        )
    if request.profile == "headless":
        return [*_base(request.dsh_bin), "headless", *app_args]
    return launcher_command(
        profile=request.profile,
        args=app_args,
        dsh_bin=request.dsh_bin,
    )


def parse_events(stdout: str) -> list[dict]:
    events: list[dict] = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict):
            events.append(payload)
    return events


def _settle(
    returncode: int,
    events: Sequence[dict],
    stderr: str,
    *,
    cancelled: bool = False,
) -> DshResult:
    if cancelled:
        raise DshCancelledError("dsh invocation cancelled")
    final = next((event for event in events if event.get("type") == "final"), None)
    error = next((event for event in events if event.get("type") == "error"), None)
    if returncode != 0 or final is None:
        message = (
            (error or {}).get("message")
            or stderr.strip()
            or "no final event"
        )
        raise DshInvocationError(
            f"dsh failed (exit {returncode}): {message}"
        )
    session = next(
        (event for event in events if event.get("type") == "session"), {}
    )
    return DshResult(
        text=final.get("text", ""),
        session_id=session.get("sessionId"),
        events=list(events),
        stderr=stderr,
        exit_code=returncode,
    )


def _prepare(request: DshRequest) -> tuple[Path, Path, dict[str, str], list[str]]:
    if not request.prompt.strip():
        raise ValueError("prompt must be non-empty")
    home = Path(request.dsh_home) if request.dsh_home else DEFAULT_HOME
    home = home.resolve()
    home.mkdir(parents=True, exist_ok=True)
    workdir = Path(request.cwd).resolve() if request.cwd else PROJECT_ROOT
    env = dict(os.environ)
    env["DSH_HOME"] = str(home)
    return home, workdir, env, headless_command(request)


def _should_stop(request: DshRequest) -> bool:
    if request.cancel_token is not None and request.cancel_token.cancelled:
        return True
    if request.should_stop is not None:
        try:
            return bool(request.should_stop())
        except Exception:
            return False
    return False


def _invoke_buffered(
    request: DshRequest,
    command: list[str],
    workdir: Path,
    env: dict[str, str],
) -> DshResult:
    try:
        proc = subprocess.run(
            command,
            input=request.prompt,
            cwd=str(workdir),
            env=env,
            text=True,
            capture_output=True,
            timeout=request.timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise DshTimeoutError(
            f"dsh timed out after {request.timeout}s"
        ) from exc
    return _settle(proc.returncode, parse_events(proc.stdout), proc.stderr)


def _invoke_streaming(
    request: DshRequest,
    command: list[str],
    workdir: Path,
    env: dict[str, str],
) -> DshResult:
    events: list[dict] = []
    stderr_lines: list[str] = []
    cancelled = False

    try:
        proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=str(workdir),
            env=env,
            text=True,
            bufsize=1,
        )
    except OSError as exc:
        raise DshInvocationError(f"dsh could not start: {exc}") from exc

    def read_stdout() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(payload, dict):
                continue
            events.append(payload)
            if request.on_event is not None:
                try:
                    request.on_event(payload)
                except Exception:
                    # A live consumer must never take down the agent loop.
                    pass

    def read_stderr() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            stderr_lines.append(line)

    def watch_stop() -> None:
        nonlocal cancelled
        while proc.poll() is None:
            if _should_stop(request):
                cancelled = True
                proc.kill()
                return
            time.sleep(0.05)

    out_thread = threading.Thread(target=read_stdout, daemon=True)
    err_thread = threading.Thread(target=read_stderr, daemon=True)
    stop_thread = None
    out_thread.start()
    err_thread.start()
    if request.cancel_token is not None or request.should_stop is not None:
        stop_thread = threading.Thread(target=watch_stop, daemon=True)
        stop_thread.start()

    try:
        assert proc.stdin is not None
        proc.stdin.write(request.prompt)
        proc.stdin.close()
    except (BrokenPipeError, OSError):
        pass

    try:
        proc.wait(timeout=request.timeout)
    except subprocess.TimeoutExpired as exc:
        proc.kill()
        proc.wait()
        raise DshTimeoutError(
            f"dsh timed out after {request.timeout}s"
        ) from exc
    out_thread.join(timeout=3)
    err_thread.join(timeout=3)
    if stop_thread is not None:
        stop_thread.join(timeout=1)
    return _settle(
        proc.returncode,
        events,
        "".join(stderr_lines),
        cancelled=cancelled,
    )


def invoke(request: DshRequest) -> DshResult:
    """Run one dsh invocation; the request decides buffered vs streaming."""
    _home, workdir, env, command = _prepare(request)
    if request.on_event is not None or request.cancel_token is not None or (
        request.should_stop is not None
    ):
        return _invoke_streaming(request, command, workdir, env)
    return _invoke_buffered(request, command, workdir, env)


def invoke_json(request: DshRequest) -> Any:
    result = invoke(request)
    try:
        return json.loads(result.text)
    except json.JSONDecodeError as exc:
        raise DshInvocationError(
            f"final response is not JSON: {result.text[:200]}"
        ) from exc


__all__ = [
    "DSH_VERSION",
    "DSH_PACKAGE",
    "DSH_SUBMODULE_COMMIT",
    "DEFAULT_TIMEOUT",
    "DEFAULT_HOME",
    "DshInvocationError",
    "DshTimeoutError",
    "DshCancelledError",
    "CancellationToken",
    "DshRequest",
    "DshResult",
    "launcher_command",
    "headless_command",
    "parse_events",
    "invoke",
    "invoke_json",
]
