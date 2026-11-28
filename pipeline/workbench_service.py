"""Manage an owned LAN workbench; never adopt or terminate an unrelated process."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from urllib.request import build_opener, ProxyHandler

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def process_identity(pid):
    result = subprocess.run(["ps", "-p", str(pid), "-o", "stat=", "-o", "lstart="],
                            capture_output=True, env={**os.environ, "LC_ALL": "C"})
    text = result.stdout.strip()
    if result.returncode or not text or text.split()[0].startswith(b"Z"):
        return None
    # Interpreter launchers may exec a framework binary, changing argv[0]. Birth
    # time identifies this PID; the private socket verifies the instance nonce.
    return hashlib.sha256(text.split(maxsplit=1)[1]).hexdigest()


def port_open(port):
    with socket.socket() as client:
        client.settimeout(0.3)
        return client.connect_ex(("127.0.0.1", port)) == 0


class WorkbenchService:
    def __init__(self, port=3080, state_dir=None):
        if not 1024 <= port <= 65534:
            raise ValueError("Use a port from 1024 to 65534")
        self.port = port
        default_root = Path(os.environ.get("PHYTORY_SERVICE_DIR") or (Path.home() / ".phytory" / "services"))
        self.directory = Path(state_dir or default_root / f"workbench-{port}")
        if self.directory.is_symlink():
            raise ValueError("Service state must be a private directory")
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.directory.stat().st_uid != os.getuid():
            raise ValueError("Service state belongs to another user")
        self.directory.chmod(0o700)
        self.record = self.directory / "launch.json"
        self.log = self.directory / "web.log"
        sockets = Path(tempfile.gettempdir()) / f"phytory-services-{os.getuid()}"
        if sockets.is_symlink():
            raise ValueError("Control directory must be private")
        sockets.mkdir(mode=0o700, exist_ok=True)
        if sockets.stat().st_uid != os.getuid():
            raise ValueError("Control directory belongs to another user")
        sockets.chmod(0o700)
        name = hashlib.sha256(str(self.directory.resolve()).encode()).hexdigest()[:20]
        self.control_path = str(sockets / f"{name}.sock")

    @contextmanager
    def locked(self):
        path = self.directory / "lock"
        fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "w") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            yield

    def load(self):
        if not self.record.exists():
            return None
        if self.record.is_symlink() or self.record.stat().st_mode & 0o077:
            raise ValueError("Service launch record must have mode 0600")
        data = json.loads(self.record.read_text())
        if data.get("repo") != str(PROJECT_ROOT) or data.get("port") != self.port:
            raise ValueError("Service ownership does not match this repository and port")
        if (type(data.get("pid")) is not int or data["pid"] <= 0
                or not isinstance(data.get("identity"), str) or not data["identity"]
                or not isinstance(data.get("instance"), str) or not data["instance"]
                or data.get("nativePort") != self.port + 1
                or not isinstance(data.get("command"), list) or len(data["command"]) < 3
                or data["command"][1:3] not in (["-m", "pipeline.workbench_launcher"], ["-m", "pipeline.evidence_web"])
                or not all(isinstance(part, str) for part in data["command"])
                or not isinstance(data.get("environment"), dict)
                or not all(isinstance(k, str) and isinstance(v, str) for k, v in data["environment"].items())):
            raise ValueError("Service launch record is incomplete")
        return data

    def save(self, data):
        fd, path = tempfile.mkstemp(dir=self.directory)
        try:
            with os.fdopen(fd, "w") as handle:
                json.dump(data, handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(path, self.record)
        finally:
            if os.path.exists(path):
                os.unlink(path)

    def owned(self, data):
        return bool(data and process_identity(data["pid"]) == data["identity"])

    def control(self, data, op):
        if not self.owned(data):
            raise RuntimeError("Managed process identity changed; no signal was sent")
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(60)
            client.connect(self.control_path)
            client.sendall(json.dumps({"instance": data["instance"], "op": op}).encode() + b"\n")
            chunks = b""
            while b"\n" not in chunks:
                block = client.recv(8192)
                if not block or len(chunks) > 1000000:
                    raise RuntimeError("Managed service control unavailable")
                chunks += block
        reply = json.loads(chunks.split(b"\n", 1)[0])
        if reply.get("ok") is not True or reply.get("instance") != data["instance"]:
            raise RuntimeError("Native task state could not be verified")
        if (not isinstance(reply.get("active"), list) or type(reply.get("draining")) is not bool
                or any(type(reply.get(key)) is not int or reply[key] < 0
                       for key in ("inFlight", "observedSessions", "openWebSockets", "unsettledWrites"))):
            raise RuntimeError("Native task state is incomplete")
        return reply

    def status(self):
        with self.locked():
            data = self.load()
            if not self.owned(data):
                return {"state": "unmanaged" if port_open(self.port) else "stopped", "port": self.port, "managed": False}
            try:
                state = self.control(data, "status")
                return {"state": "draining" if state["draining"] else "running", "port": self.port,
                        "pid": data["pid"], "managed": True, "activeTasks": len(state["active"]),
                        "observedSessions": state["observedSessions"]}
            except (OSError, ValueError, RuntimeError):
                return {"state": "unknown", "port": self.port, "pid": data["pid"], "managed": True}

    def spawn(self, data):
        if port_open(self.port) or port_open(data["nativePort"]):
            raise RuntimeError("Workbench ports are occupied; existing services were left running")
        data = {**data, "instance": uuid.uuid4().hex}
        environment = {
            **data["environment"],
            "PHYTORY_SERVICE_CONTROL": self.control_path,
            "PHYTORY_SERVICE_INSTANCE": data["instance"],
            "GENIEYUMI_SERVICE_CONTROL": self.control_path,
            "GENIEYUMI_SERVICE_INSTANCE": data["instance"],
        }
        fd = os.open(self.log, os.O_CREAT | os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "a") as output:
            child = subprocess.Popen(data["command"], cwd=PROJECT_ROOT, env=environment,
                                     stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                                     start_new_session=True)
        try:
            data.update(pid=child.pid, identity=process_identity(child.pid))
            if not data["identity"]:
                raise RuntimeError("Workbench exited before process ownership could be recorded")
            self.save(data)
            deadline = time.monotonic() + 60
            opener = build_opener(ProxyHandler({}))
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    raise RuntimeError("Workbench startup failed; inspect the private service log")
                try:
                    self.control(data, "status")
                    with opener.open(f"http://127.0.0.1:{self.port}/", timeout=2) as response:
                        if response.status == 200:
                            return {"state": "running", "port": self.port, "pid": child.pid, "managed": True}
                except (OSError, ValueError, RuntimeError):
                    time.sleep(0.1)
            raise RuntimeError("Workbench readiness timed out; inspect the private service log")
        except BaseException:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=20)
            raise

    def start(self, *, lan_host, lan_name=None, dsh_home=None, dsh_bin=None, shared_canvases=True, launcher_module="pipeline.workbench_launcher"):
        if not lan_name:
            raise ValueError("--lan-name is required when --lan-host is set")
        from .lan_web import lan_environment
        lan_environment(lan_host, lan_name, self.port, self.port + 1)
        with self.locked():
            previous = self.load()
            if self.owned(previous):
                self.control(previous, "status")
                return {"state": "running", "port": self.port, "pid": previous["pid"], "managed": True}
            command = [sys.executable, "-m", launcher_module, "--port", str(self.port),
                       "--lan-host", lan_host, "--lan-name", lan_name]
            environment = dict(os.environ)
            if dsh_home:
                command += ["--dsh-home", str(dsh_home)]
                environment["DSH_HOME"] = str(dsh_home)
            if dsh_bin:
                command += ["--dsh-bin", str(dsh_bin)]
            if not shared_canvases:
                command += ["--no-shared-canvases"]
            return self.spawn({"repo": str(PROJECT_ROOT), "port": self.port,
                               "nativePort": self.port + 1, "command": command, "environment": environment})

    def stop_or_restart(self, restart=False):
        with self.locked():
            data = self.load()
            if not self.owned(data):
                raise RuntimeError("No matching managed service; unmanaged processes were left running")
            stopped = False
            try:
                initial = self.control(data, "status")
                if initial.get("active"):
                    raise RuntimeError("Native tasks are active; workbench was not restarted")
                if initial.get("openWebSockets", 0):
                    raise RuntimeError("Native connections remain open; close workbench tabs before restarting")
                if initial.get("unsettledWrites", 0):
                    raise RuntimeError("A previous write has no observed completion; inspect the native history")
                state = self.control(data, "drain")
                if not state.get("draining") or state.get("inFlight") != 0 or state.get("active"):
                    raise RuntimeError("Native tasks are active; workbench was not restarted")
                if not self.owned(data):
                    raise RuntimeError("Process ownership changed; no signal was sent")
                os.kill(data["pid"], signal.SIGTERM)
                deadline = time.monotonic() + 20
                while self.owned(data) and time.monotonic() < deadline:
                    time.sleep(0.1)
                if self.owned(data):
                    raise RuntimeError("Owned launcher did not stop; no force-kill was attempted")
                stopped = True
                if restart:
                    return self.spawn(data)
                return {"state": "stopped", "port": self.port, "managed": True}
            finally:
                if not stopped and self.owned(data):
                    try:
                        self.control(data, "resume")
                    except (OSError, ValueError, RuntimeError):
                        pass


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["status", "start", "restart", "stop"])
    parser.add_argument("--port", type=int, default=3080)
    parser.add_argument("--state-dir")
    parser.add_argument("--lan-host")
    parser.add_argument("--lan-name", default=None)
    parser.add_argument("--launcher-module", default="pipeline.workbench_launcher")
    parser.add_argument("--dsh-home")
    parser.add_argument("--dsh-bin")
    parser.add_argument("--shared-canvases", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args(argv)
    try:
        service = WorkbenchService(args.port, args.state_dir)
        if args.action == "start":
            if not args.lan_host:
                raise ValueError("start requires --lan-host")
            if not args.lan_name:
                raise ValueError("start requires --lan-name")
            result = service.start(lan_host=args.lan_host, lan_name=args.lan_name, dsh_home=args.dsh_home,
                                   dsh_bin=args.dsh_bin, shared_canvases=args.shared_canvases,
                                   launcher_module=args.launcher_module)
        elif args.action == "status":
            result = service.status()
        else:
            result = service.stop_or_restart(restart=args.action == "restart")
        print(json.dumps(result))
        return 0
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, subprocess.SubprocessError):
        # Diagnostics never include the saved environment, native token or argv.
        print("Workbench operation refused or failed; inspect service ownership, active tasks and the private log.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
