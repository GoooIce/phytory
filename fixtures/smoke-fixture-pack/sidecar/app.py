#!/usr/bin/env python3
"""Neutral domain-pack FastAPI sidecar for D6 contract verification.

Validates ADR 0040 / ADR 0041:
- Dynamic 127.0.0.1 port binding
- /health readiness probe
- macOS orphan cleanup via stdin EOF watchdog thread (< 1s exit after parent SIGKILL)
"""
import argparse
import json
import os
import sys
import threading
import time
from fastapi import FastAPI
import uvicorn

app = FastAPI(title="smoke-fixture-pack-sidecar")
STARTED_AT = time.time()


def _load_dataset_bindings() -> dict:
    raw = os.environ.get("PHYTORY_DATASET_BINDINGS", "{}")
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


@app.get("/health")
def health():
    return {
        "status": "ok",
        "pack": "smoke-fixture-pack",
        "pid": os.getpid(),
        "uptime_sec": round(time.time() - STARTED_AT, 3),
        "dataset_readonly": os.environ.get("PHYTORY_DATASET_READONLY") == "1",
        "bindings": _load_dataset_bindings(),
    }


def _stdin_eof_watchdog() -> None:
    """Block on stdin pipe; when parent dies (even SIGKILL), kernel closes pipe -> immediate exit."""
    try:
        while True:
            chunk = sys.stdin.buffer.read(1)
            if not chunk:
                break
    except Exception:
        pass
    os._exit(0)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()

    watchdog = threading.Thread(target=_stdin_eof_watchdog, name="stdin-eof-watchdog", daemon=True)
    watchdog.start()

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
