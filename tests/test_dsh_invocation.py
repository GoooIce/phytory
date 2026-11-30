"""Local dsh launcher command tests: no real dsh, no network."""
from pathlib import Path

from pipeline import dsh_invocation as DI


def test_web_launcher_command_uses_the_pinned_package():
    command = DI.launcher_command(
        profile="web",
        patches=["/tmp/phytory-web.overlay.yml"],
        args=["--host", "127.0.0.1", "--port", "3080", "--no-open"],
    )
    assert command == [
        "npx",
        "--yes",
        DI.DSH_PACKAGE,
        "--profile",
        "web",
        "--patch",
        str(Path("/tmp/phytory-web.overlay.yml").resolve()),
        "--host",
        "127.0.0.1",
        "--port",
        "3080",
        "--no-open",
    ]



def test_web_launcher_preserves_patch_order_with_custom_binary(tmp_path):
    first = tmp_path / "first.yml"
    second = tmp_path / "second.yml"
    assert DI.launcher_command(
        profile="web", patches=[first, second], args=["--no-open"], dsh_bin="local-dsh",
    ) == [
        "local-dsh", "--profile", "web",
        "--patch", str(first.resolve()), "--patch", str(second.resolve()), "--no-open",
    ]


def test_web_launcher_without_patches():
    assert DI.launcher_command(profile="web", dsh_bin="local-dsh") == [
        "local-dsh", "--profile", "web",
    ]
