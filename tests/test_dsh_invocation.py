"""dsh invocation seam tests (ticket 36): no real dsh, no network."""
import json
import subprocess
import threading
import time
from dataclasses import replace
from pathlib import Path

import pytest

from pipeline import dsh_invocation as DI


def _script(tmp_path, body):
    path = tmp_path / "fake-dsh"
    path.write_text("#!/usr/bin/env python3\n" + body, encoding="utf-8")
    path.chmod(0o755)
    return str(path)


def _request(tmp_path, script, **overrides):
    return replace(
        DI.DshRequest(
            prompt="hello",
            dsh_home=tmp_path / "home",
            cwd=tmp_path,
            timeout=10,
            dsh_bin=script,
        ),
        **overrides,
    )


def _ndjson(*events):
    return "".join(json.dumps(event) + "\n" for event in events)


def test_buffered_and_streaming_share_the_result_shape(tmp_path):
    script = _script(
        tmp_path,
        "import json, sys\n"
        "sys.stdin.read()\n"
        "for event in (\n"
        "    {'type': 'session', 'sessionId': 'fake-session'},\n"
        "    {'type': 'tool_call', 'callId': 'c1', 'tool': 'query_edges'},\n"
        "    {'type': 'final', 'text': 'ok'},\n"
        "):\n"
        "    print(json.dumps(event), flush=True)\n",
    )
    request = _request(tmp_path, script)
    buffered = DI.invoke(request)
    seen = []
    streamed = DI.invoke(replace(request, on_event=lambda event: seen.append(event["type"])))
    assert buffered == streamed
    assert buffered.text == "ok"
    assert buffered.session_id == "fake-session"
    assert buffered.exit_code == 0
    assert [event["type"] for event in buffered.events] == [
        "session",
        "tool_call",
        "final",
    ]
    assert seen == ["session", "tool_call", "final"]


def test_timeout_kills_the_process(tmp_path):
    script = _script(tmp_path, "import time\ntime.sleep(5)\n")
    started = time.monotonic()
    with pytest.raises(DI.DshTimeoutError, match="timed out"):
        DI.invoke(_request(tmp_path, script, timeout=0.2))
    assert time.monotonic() - started < 3


def test_cancellation_token_kills_the_process(tmp_path):
    script = _script(
        tmp_path,
        "import json, time\n"
        "print(json.dumps({'type': 'session', 'sessionId': 's'}), flush=True)\n"
        "time.sleep(5)\n",
    )
    token = DI.CancellationToken()
    timer = threading.Timer(0.2, token.cancel)
    timer.start()
    started = time.monotonic()
    with pytest.raises(DI.DshCancelledError, match="cancelled"):
        DI.invoke(_request(tmp_path, script, cancel_token=token, timeout=10))
    timer.cancel()
    assert time.monotonic() - started < 3


def test_error_event_and_exit_code_are_reported(tmp_path):
    script = _script(
        tmp_path,
        "import json, sys\n"
        "sys.stdin.read()\n"
        "print(json.dumps({'type': 'error', 'message': 'bad key'}), flush=True)\n"
        "sys.exit(1)\n",
    )
    with pytest.raises(DI.DshInvocationError, match="bad key"):
        DI.invoke(_request(tmp_path, script))


def test_patch_order_and_launcher_form(tmp_path):
    script = _script(
        tmp_path,
        "import json, sys\n"
        "sys.stdin.read()\n"
        "print(json.dumps({'type': 'final', 'text': 'ok'}), flush=True)\n",
    )
    first = tmp_path / "first.yml"
    second = tmp_path / "second.yml"
    command = DI.headless_command(
        _request(tmp_path, script, patches=[first, second])
    )
    assert command == [
        script,
        "--profile",
        "headless",
        "--patch",
        str(first.resolve()),
        "--patch",
        str(second.resolve()),
        "--json",
    ]


def test_web_launcher_command_uses_the_pinned_package():
    command = DI.launcher_command(
        profile="web",
        patches=["/tmp/relation-agent.overlay.yml"],
        args=["--host", "127.0.0.1", "--port", "3080", "--no-open"],
    )
    assert command == [
        "npx",
        "--yes",
        DI.DSH_PACKAGE,
        "--profile",
        "web",
        "--patch",
        str(Path("/tmp/relation-agent.overlay.yml").resolve()),
        "--host",
        "127.0.0.1",
        "--port",
        "3080",
        "--no-open",
    ]


class _Proc:
    def __init__(self, stdout):
        self.stdout = stdout
        self.stderr = ""
        self.returncode = 0


def test_buffered_uses_one_command_builder(tmp_path, monkeypatch):
    captured = {}
    stdout = _ndjson({"type": "final", "text": "ok"})

    def fake_run(command, **kwargs):
        captured["command"] = command
        captured["kwargs"] = kwargs
        return _Proc(stdout)

    monkeypatch.setattr(subprocess, "run", fake_run)
    DI.invoke(_request(tmp_path, "/usr/local/bin/dsh"))
    assert captured["command"] == ["/usr/local/bin/dsh", "headless", "--json"]
    assert captured["kwargs"]["input"] == "hello"
    assert captured["kwargs"]["env"]["DSH_HOME"] == str(
        (tmp_path / "home").resolve()
    )


def test_prepare_defaults_cwd_to_project_root(tmp_path):
    _, workdir, env, _ = DI._prepare(
        DI.DshRequest(prompt="hello", dsh_home=tmp_path / "home", cwd=None)
    )
    assert workdir == DI.PROJECT_ROOT
    assert env["DSH_HOME"] == str((tmp_path / "home").resolve())
