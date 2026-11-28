import json
import os
from pathlib import Path
import socket
import signal
import sys
import textwrap
import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError

import pytest

from pipeline.workbench_service import WorkbenchService, process_identity


def test_process_identity_excludes_transient_run_state(monkeypatch):
    outputs = iter([b"R Thu Nov 12 08:00:00 2026 python -m pipeline.evidence_web", b"Ss Thu Nov 12 08:00:00 2026 python -m pipeline.evidence_web"])
    monkeypatch.setattr("pipeline.workbench_service.subprocess.run", lambda *a, **k: SimpleNamespace(returncode=0, stdout=next(outputs)))
    assert process_identity(42) == process_identity(42)


def private_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))
            address = probe.getsockname()[0]
        except OSError:
            pytest.skip("LAN interface unavailable")
    if not address.startswith(("10.", "172.", "192.168.")):
        pytest.skip("LAN interface unavailable")
    return address


def free_ports():
    for _ in range(100):
        with socket.socket() as public, socket.socket() as native:
            public.bind(("127.0.0.1", 0))
            port = public.getsockname()[1]
            if port == 65535:
                continue
            try:
                native.bind(("127.0.0.1", port + 1))
                return port
            except OSError:
                pass
    raise AssertionError("No pair of free ports")


def test_unmanaged_service_is_observed_without_termination(tmp_path):
    with socket.socket() as external:
        external.bind(("127.0.0.1", 0))
        external.listen()
        service = WorkbenchService(external.getsockname()[1], tmp_path / "service")
        assert service.status()["state"] == "unmanaged"
        with pytest.raises(RuntimeError, match="unmanaged"):
            service.stop_or_restart(restart=True)
        assert external.getsockname()[1] == service.port


def test_incomplete_control_receipt_cannot_authorize_restart(tmp_path, monkeypatch):
    service = WorkbenchService(3092, tmp_path / "service")
    monkeypatch.setattr(service, "owned", lambda data: True)
    connection = MagicMock()
    connection.__enter__.return_value = connection
    connection.recv.return_value = b'{"ok":true,"instance":"owned","draining":true,"inFlight":0}\n'
    monkeypatch.setattr("pipeline.workbench_service.socket.socket", lambda *a: connection)
    with pytest.raises(RuntimeError, match="incomplete"):
        service.control({"instance": "owned"}, "drain")


def test_managed_lifecycle_preserves_config_and_refuses_active_or_unknown_turns(tmp_path, monkeypatch, request):
    address = private_ip()
    state = tmp_path / "native-state"
    state.write_text("idle")
    stub = tmp_path / "native-host"
    stub.write_text(f"#!{sys.executable}\n" + textwrap.dedent('''\
        import json, os, sys
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from pathlib import Path
        port = int(sys.argv[sys.argv.index('--port') + 1])
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                if self.path == '/?token=fixture-control-token':
                    self.send_response(303); self.send_header('Set-Cookie','fixture=owned; Max-Age=3600'); self.end_headers(); return
                if self.path == '/thoughtdag/api/sessions':
                    body = json.dumps({'sessions':[{'id':'fixture'}]})
                elif self.path.endswith('/log'):
                    mode = Path(os.environ['NATIVE_TEST_STATE']).read_text()
                    events = [{'type':'session','id':'fixture'}]
                    if mode == 'busy': events.append({'type':'turn/start','data':{'turn':1}})
                    body = 'bad journal' if mode == 'unknown' else '\\n'.join(json.dumps(e) for e in events)
                else: body = 'native fixture'
                self.send_response(200); self.end_headers(); self.wfile.write(body.encode())
            def do_POST(self):
                import time
                target=Path(os.environ['NATIVE_TEST_STATE'])
                target.with_suffix('.started').write_text('started')
                time.sleep(.3)
                target.write_text('busy')
                self.send_response(200); self.end_headers(); self.wfile.write(b'accepted')
        server = ThreadingHTTPServer(('127.0.0.1',port), Handler)
        print(f'http://127.0.0.1:{port}/?token=fixture-control-token',flush=True)
        server.serve_forever()
    '''))
    stub.chmod(0o700)
    monkeypatch.setenv("NATIVE_TEST_STATE", str(state))
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fixture-not-a-provider-key")
    monkeypatch.setenv("DEEPSEEK_BASE_URL", "http://127.0.0.1:1")
    service = WorkbenchService(free_ports(), tmp_path / "managed")
    opener = build_opener(ProxyHandler({}))
    def interrupt(*_args):
        raise KeyboardInterrupt
    previous = signal.signal(signal.SIGTERM, interrupt)
    request.addfinalizer(lambda: signal.signal(signal.SIGTERM, previous))
    started = service.start(lan_host=address, lan_name="workstation.local", dsh_bin=stub, dsh_home=tmp_path / "home", shared_canvases=False)
    try:
        first = started["pid"]
        assert service.status()["activeTasks"] == 0
        assert service.record.stat().st_mode & 0o777 == 0o600
        assert service.log.stat().st_mode & 0o777 == 0o600
        assert "fixture-control-token" not in service.log.read_text()
        service.control(service.load(), "drain")
        with pytest.raises(HTTPError) as maintenance:
            opener.open(f"http://127.0.0.1:{service.port}/")
        assert maintenance.value.code == 503
        service.control(service.load(), "resume")
        completed = []
        def pending_write():
            with opener.open(Request(f"http://127.0.0.1:{service.port}/delayed", data=b'input')) as response:
                completed.append(response.read())
        pending = threading.Thread(target=pending_write)
        pending.start()
        for _ in range(100):
            if state.with_suffix('.started').exists():
                break
            time.sleep(.01)
        with pytest.raises(RuntimeError, match="active"):
            service.stop_or_restart(restart=True)
        pending.join(timeout=3)
        assert completed == [b'accepted']
        assert service.status()["pid"] == first
        state.write_text("busy")
        with pytest.raises(RuntimeError, match="active"):
            service.stop_or_restart(restart=True)
        assert service.status()["pid"] == first
        with opener.open(f"http://127.0.0.1:{service.port}/") as response:
            assert response.status == 200
        state.write_text("unknown")
        with pytest.raises(RuntimeError):
            service.stop_or_restart(restart=True)
        assert process_identity(first) is not None
        state.write_text("idle")
        restarted = service.stop_or_restart(restart=True)
        assert restarted["pid"] != first
        assert process_identity(first) is None
        assert service.status()["state"] == "running"
        data = json.loads(service.record.read_text())
        actual = data["identity"]
        data["identity"] = "foreign process"
        service.save(data)
        with pytest.raises(RuntimeError, match="unmanaged"):
            service.stop_or_restart()
        assert process_identity(restarted["pid"]) is not None
        data["identity"] = actual
        service.save(data)
    finally:
        state.write_text("idle")
        service.stop_or_restart()
    assert service.status()["state"] == "stopped"
