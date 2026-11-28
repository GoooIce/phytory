import unittest
from pathlib import Path

from scripts.check_python_names import check_source, collect_python_files


class CheckPythonNamesTest(unittest.TestCase):
    def test_catches_dangling_reference_after_removed_import(self) -> None:
        source = """\
def resolve_path():
    return config.PROJECT_ROOT / "data"
"""
        errors = check_source(source, "sample.py")
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0][2], "config")

    def test_allows_closures_comprehensions_walrus_and_future_annotations(self) -> None:
        source = """\
from __future__ import annotations

def make_adder(base: FutureType):
    items = [x + base for x in range(3) if (doubled := x * 2) >= 0]
    try:
        with open("/dev/null") as handle:
            pass
    except OSError as err:
        return (items, doubled, err, handle)
    return items

class Box:
    values = [1, 2, 3]
    doubled = [v * 2 for v in values]

    def method(self):
        return make_adder(1)
"""
        self.assertEqual(check_source(source, "valid.py"), [])

    def test_class_body_does_not_leak_lexically_to_method(self) -> None:
        source = """\
class Box:
    secret = 1

    def method(self):
        return secret
"""
        errors = check_source(source, "leak.py")
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0][2], "secret")

    def test_repo_python_files_pass(self) -> None:
        root = Path(__file__).resolve().parents[1]
        files = collect_python_files(root, [])
        self.assertGreater(len(files), 10)
        for path in files:
            rel = str(path.relative_to(root))
            self.assertEqual(check_source(path.read_text(encoding="utf-8"), rel), [], msg=rel)


if __name__ == "__main__":
    unittest.main()
