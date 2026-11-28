"""Tests for the Relation Agent headless dsh adapter (no network calls)."""
import json

import pytest

from pipeline import dsh_headless as F
from pipeline import dsh_invocation as DI


class FakeProc:
    def __init__(self, stdout="", stderr="", returncode=0):
        self.stdout = stdout
        self.stderr = stderr
        self.returncode = returncode


def _ndjson(*events):
    return "\n".join(json.dumps(event) for event in events)


def test_run_headless_parses_final_and_sets_home(tmp_path, monkeypatch):
    stdout = _ndjson(
        {"type": "session", "sessionId": "s1"},
        {"type": "thinking", "text": "no tools needed"},
        {"type": "final", "text": '{"ok": true}'},
    )
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        captured["kwargs"] = kwargs
        return FakeProc(stdout=stdout)

    monkeypatch.setattr(DI.subprocess, "run", fake_run)
    result = F.run_headless("prompt", dsh_home=tmp_path / "home", cwd=tmp_path)
    assert result["text"] == '{"ok": true}'
    assert result["session_id"] == "s1"
    assert captured["command"][-2:] == ["headless", "--json"]
    assert captured["kwargs"]["input"] == "prompt"
    assert captured["kwargs"]["env"]["DSH_HOME"] == str(
        (tmp_path / "home").resolve()
    )


def test_run_headless_json_parses_final_text(tmp_path, monkeypatch):
    stdout = _ndjson({"type": "final", "text": '{"x": 1}'})
    monkeypatch.setattr(
        DI.subprocess, "run", lambda *args, **kwargs: FakeProc(stdout=stdout)
    )
    assert F.run_headless_json(
        "prompt", dsh_home=tmp_path / "home", cwd=tmp_path
    ) == {"x": 1}


def test_run_headless_error_event_raises(tmp_path, monkeypatch):
    stdout = _ndjson(
        {"type": "error", "message": "bad key"},
        {"type": "final", "text": ""},
    )
    monkeypatch.setattr(
        DI.subprocess,
        "run",
        lambda *args, **kwargs: FakeProc(stdout=stdout, returncode=1),
    )
    with pytest.raises(F.HeadlessError, match="bad key"):
        F.run_headless("prompt", dsh_home=tmp_path / "home", cwd=tmp_path)


def test_run_headless_nonzero_without_final_raises(tmp_path, monkeypatch):
    monkeypatch.setattr(
        DI.subprocess,
        "run",
        lambda *args, **kwargs: FakeProc(stderr="boom", returncode=1),
    )
    with pytest.raises(F.HeadlessError, match="boom"):
        F.run_headless("prompt", dsh_home=tmp_path / "home", cwd=tmp_path)


def test_run_headless_json_invalid_raises(tmp_path, monkeypatch):
    stdout = _ndjson({"type": "final", "text": "not json"})
    monkeypatch.setattr(
        DI.subprocess, "run", lambda *args, **kwargs: FakeProc(stdout=stdout)
    )
    with pytest.raises(F.HeadlessError, match="not JSON"):
        F.run_headless_json("prompt", dsh_home=tmp_path / "home", cwd=tmp_path)


def test_dsh_bin_override(tmp_path, monkeypatch):
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        return FakeProc(stdout=_ndjson({"type": "final", "text": "ok"}))

    monkeypatch.setattr(DI.subprocess, "run", fake_run)
    F.run_headless(
        "prompt",
        dsh_home=tmp_path / "home",
        cwd=tmp_path,
        dsh_bin="/usr/local/bin/dsh",
    )
    assert captured["command"] == ["/usr/local/bin/dsh", "headless", "--json"]


def test_patch_overlays_use_launcher_form_before_app_args(tmp_path, monkeypatch):
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        return FakeProc(stdout=_ndjson({"type": "final", "text": "ok"}))

    monkeypatch.setattr(DI.subprocess, "run", fake_run)
    first = tmp_path / "first.yml"
    second = tmp_path / "second.yml"
    F.run_headless(
        "prompt",
        dsh_home=tmp_path / "home",
        cwd=tmp_path,
        patches=[first, second],
    )
    assert captured["command"] == [
        "npx",
        "--yes",
        F.DSH_PACKAGE,
        "--profile",
        "headless",
        "--patch",
        str(first.resolve()),
        "--patch",
        str(second.resolve()),
        "--json",
    ]


def test_patch_overlays_keep_the_dsh_bin_prefix(tmp_path, monkeypatch):
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        return FakeProc(stdout=_ndjson({"type": "final", "text": "ok"}))

    monkeypatch.setattr(DI.subprocess, "run", fake_run)
    overlay = tmp_path / "overlay.yml"
    F.run_headless(
        "prompt",
        dsh_home=tmp_path / "home",
        cwd=tmp_path,
        dsh_bin="/usr/local/bin/dsh",
        patches=[overlay],
    )
    assert captured["command"] == [
        "/usr/local/bin/dsh",
        "--profile",
        "headless",
        "--patch",
        str(overlay.resolve()),
        "--json",
    ]


def test_run_headless_stream_reports_events_from_a_fake_binary(tmp_path):
    script = tmp_path / "fake-dsh"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys\n"
        "sys.stdin.read()\n"
        "for event in (\n"
        "    {'type': 'session', 'sessionId': 'fake-session'},\n"
        "    {'type': 'tool_call', 'callId': 'c1', 'tool': 'query_edges', 'input': {'limit': 3}},\n"
        "    {'type': 'final', 'text': 'ok'},\n"
        "):\n"
        "    print(json.dumps(event), flush=True)\n",
        encoding="utf-8",
    )
    script.chmod(0o755)
    seen = []
    result = F.run_headless_stream(
        "hello",
        dsh_home=tmp_path / "home",
        cwd=tmp_path,
        dsh_bin=str(script),
        timeout=10,
        on_event=lambda event: seen.append(event.get("type")),
    )
    assert result["text"] == "ok"
    assert result["session_id"] == "fake-session"
    assert seen == ["session", "tool_call", "final"]
    assert result["events"][1]["tool"] == "query_edges"
