"""LAN carrier scope and the paired native/proxy lifecycle."""
import io
import json

import pytest

from pipeline import lan_web, workbench_launcher


def test_native_bootstrap_token_is_captured_without_printing_it(capsys):
    class Native:
        stdout = io.StringIO('native listening http://dev.local:3080/?token=fixture-native-token\n')

        def poll(self):
            return None

    assert lan_web._wait_for_token(Native()) == 'fixture-native-token'
    output = capsys.readouterr().out
    assert 'http://dev.local:3080/' in output
    assert 'fixture-native-token' not in output
    assert '?token=' not in output


def test_proxy_environment_excludes_provider_keys(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-provider-secret")
    env = lan_web.lan_environment("192.168.1.2", "dev.local", 3080, 3081)
    assert "DEEPSEEK_API_KEY" not in env
    assert env["GENIEYUMI_LAN_IP"] == "192.168.1.2"
    assert env["GENIEYUMI_WEB_PORT"] == "3080"


@pytest.mark.parametrize("enabled", [None, False, True])
def test_lan_shared_canvas_default_and_override(monkeypatch, tmp_path, enabled):
    monkeypatch.setattr(lan_web, "run_lan_web", lambda *args, **kwargs: 0)
    assert workbench_launcher.start_web(lan_host="192.168.1.2", lan_name="dev.local", dsh_home=tmp_path,
                                        dsh_bin="/bin/dsh", shared_canvases=enabled) == 0
    overlay = json.loads((tmp_path / "patches/phytory-web.overlay.yml").read_text())
    rows = [entry["insert"][0] for entry in overlay if "insert" in entry]
    native = next(row for row in rows if row["id"] == "thoughtdag")
    assert (native["config"].get("sharedCanvases") is True) == (enabled is not False)


@pytest.mark.parametrize("host", ["0.0.0.0", "127.0.0.1", "8.8.8.8", "198.18.0.1", "::1"])
def test_lan_rejects_non_private_interface_addresses(host):
    with pytest.raises(ValueError):
        lan_web.lan_environment(host, "dev.local", 3080, 3081)


@pytest.mark.parametrize("name", ["dev.local\nadmin off", "dev.local/", "other.example", "-dev.local"])
def test_lan_rejects_non_mdns_or_configuration_text(name):
    with pytest.raises(ValueError):
        lan_web.lan_environment("192.168.1.2", name, 3080, 3081)


@pytest.mark.parametrize("web_port,lan_port", [(3080, 3080), (0, 8443), (3080, 0)])
def test_lan_ports_cannot_overlap_or_be_ephemeral(web_port, lan_port):
    with pytest.raises(ValueError):
        lan_web.lan_environment("192.168.1.2", "dev.local", web_port, lan_port)


def test_lan_keeps_the_native_upstream_private_and_advertises_the_http_entry(monkeypatch, tmp_path):
    captured = {}

    def run(command, **options):
        captured.update(command=command, options=options)
        return 0

    monkeypatch.setattr(lan_web, "run_lan_web", run)
    assert workbench_launcher.start_web(lan_host="192.168.1.2", lan_name="dev.local", dsh_home=tmp_path, dsh_bin="/bin/dsh") == 0
    command = captured["command"]
    assert command[command.index("--host") + 1] == "127.0.0.1"
    assert command[command.index("--port") + 1] == "3081"
    assert command[command.index("--public-url") + 1] == "http://dev.local:3080/"
    assert captured["options"] == {"host": "192.168.1.2", "name": "dev.local", "port": 3080, "native_port": 3081}


@pytest.mark.parametrize("ended", ["native", "proxy", "proxy-start-fails"])
def test_lan_reaps_its_other_child_when_one_carrier_exits(monkeypatch, ended):
    monkeypatch.setattr(lan_web.shutil, "which", lambda _: "/bin/caddy")
    monkeypatch.setattr(lan_web, "_wait_for_token", lambda _: "fixture-native-token")
    children = []

    class Child:
        def __init__(self, args, **kwargs):
            self.native = args[0] == "dsh"
            if not self.native and ended == "proxy-start-fails":
                raise OSError("proxy startup failed")
            self.returncode = (0 if ended == "native" else None) if self.native else (2 if ended == "proxy" else None)
            self.stopped = False
            children.append(self)

        def poll(self):
            return self.returncode

        def terminate(self):
            self.stopped = True
            self.returncode = -15

        def wait(self, **kwargs):
            return self.returncode

    monkeypatch.setattr(lan_web.subprocess, "Popen", Child)
    if ended == "proxy-start-fails":
        with pytest.raises(OSError):
            lan_web.run_lan_web(["dsh"], host="192.168.1.2", name="dev.local", port=3080, native_port=3081)
        assert children[0].stopped
    else:
        assert lan_web.run_lan_web(["dsh"], host="192.168.1.2", name="dev.local", port=3080, native_port=3081) == (0 if ended == "native" else 2)
        assert children[1 if ended == "native" else 0].stopped
