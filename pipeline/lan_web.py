"""Own the plain HTTP LAN entry and its private native dsh upstream."""
from __future__ import annotations

import ipaddress
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import subprocess
import threading
import time

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def lan_environment(host: str, name: str, port: int, native_port: int) -> dict[str, str]:
    address = ipaddress.IPv4Address(host)
    if not any(address in ipaddress.IPv4Network(network) for network in
               ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
        raise ValueError("--lan-host must be a concrete private IPv4 interface address")
    if not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local", name):
        raise ValueError("--lan-name must be a lowercase .local hostname")
    if not (1 <= port <= 65535 and 1 <= native_port <= 65535) or port == native_port:
        raise ValueError("LAN entry and private native upstream require distinct fixed ports")
    inherited = {key: value for key, value in os.environ.items()
                 if key in {"PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "SystemRoot"}}
    return {**inherited, "GENIEYUMI_LAN_IP": str(address), "GENIEYUMI_LAN_NAME": name,
            "GENIEYUMI_WEB_PORT": str(port), "GENIEYUMI_NATIVE_WEB_PORT": str(native_port)}


def _stop(child: subprocess.Popen) -> None:
    if child.poll() is not None:
        return
    child.terminate()
    try:
        child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()


def _wait_for_token(native: subprocess.Popen) -> str:
    tokens: queue.Queue[str] = queue.Queue(maxsize=1)

    def relay():
        for line in native.stdout:
            match = re.search(r"https?://[^\s/]+/\?token=([A-Za-z0-9_-]+)", line)
            print(line.replace(f"?token={match[1]}", "") if match else line, end="", flush=True)
            if match and tokens.empty():
                try:
                    tokens.put_nowait(match[1])
                except queue.Full:
                    pass

    threading.Thread(target=relay, daemon=True).start()
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            return tokens.get(timeout=0.1)
        except queue.Empty:
            if native.poll() is not None:
                raise RuntimeError("Native web host exited before it was ready")
    raise RuntimeError("Native web host did not announce readiness within 45 seconds")


def run_lan_web(command: list[str], *, host: str, name: str, port: int, native_port: int) -> int:
    env = lan_environment(host, name, port, native_port)
    for src, dst in (
        ("PHYTORY_SERVICE_CONTROL", "GENIEYUMI_SERVICE_CONTROL"),
        ("PHYTORY_SERVICE_INSTANCE", "GENIEYUMI_SERVICE_INSTANCE"),
    ):
        value = os.environ.get(src) or os.environ.get(dst)
        if value:
            env[src] = value
            env[dst] = value
    node = shutil.which("node")
    if node is None:
        raise ValueError("LAN mode requires the same Node.js runtime used by dsh")
    children: list[subprocess.Popen] = []
    previous = signal.getsignal(signal.SIGTERM)

    def terminate(signum, _frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, terminate)
    try:
        native = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        children.append(native)
        env["GENIEYUMI_NATIVE_WEB_TOKEN"] = _wait_for_token(native)
        gateway = subprocess.Popen([node, str(PROJECT_ROOT / "scripts" / "lan_gateway.mjs")], env=env)
        children.append(gateway)
        print(f"LAN HTTP (no login): http://{name}:{port}/ or http://{host}:{port}/", flush=True)
        while native.poll() is None and gateway.poll() is None:
            time.sleep(0.1)
        return native.returncode if native.returncode is not None else (gateway.returncode or 1)
    finally:
        for child in reversed(children):
            _stop(child)
        signal.signal(signal.SIGTERM, previous)
