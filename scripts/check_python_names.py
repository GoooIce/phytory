#!/usr/bin/env python3
"""Static undefined-name check (F821 equivalent) using stdlib `ast`.

Catches dangling references left behind when removing imports or helpers
(for example `config.PROJECT_ROOT` after deleting `from . import config`).
"""
from __future__ import annotations

import ast
import builtins
import sys
from pathlib import Path

DEFAULT_DIRS = ("pipeline", "scripts", "tests", "server", "domains")
SKIP_PARTS = frozenset({"__pycache__", ".venv", "venv", "node_modules", "vendor", ".git", "dist"})
BUILTIN_NAMES = frozenset(dir(builtins)) | frozenset(
    {
        "__file__",
        "__name__",
        "__doc__",
        "__package__",
        "__spec__",
        "__loader__",
        "__cached__",
        "__annotations__",
        "__builtins__",
        "__build_class__",
        "__debug__",
        "__path__",
        "__all__",
        "Ellipsis",
        "NotImplemented",
    }
)


def _target_names(node: ast.AST) -> set[str]:
    names: set[str] = set()
    if isinstance(node, ast.Name):
        names.add(node.id)
    elif isinstance(node, (ast.Tuple, ast.List)):
        for elt in node.elts:
            names.update(_target_names(elt))
    elif isinstance(node, ast.Starred):
        names.update(_target_names(node.value))
    return names


def _pattern_names(pattern: ast.AST) -> set[str]:
    names: set[str] = set()
    if isinstance(pattern, ast.MatchAs):
        if pattern.name:
            names.add(pattern.name)
        if pattern.pattern is not None:
            names.update(_pattern_names(pattern.pattern))
    elif isinstance(pattern, ast.MatchOr):
        for sub in pattern.patterns:
            names.update(_pattern_names(sub))
    elif isinstance(pattern, ast.MatchSequence):
        for sub in pattern.patterns:
            names.update(_pattern_names(sub))
    elif isinstance(pattern, ast.MatchMapping):
        for sub in pattern.patterns:
            names.update(_pattern_names(sub))
        if pattern.rest:
            names.add(pattern.rest)
    elif isinstance(pattern, ast.MatchClass):
        for sub in pattern.patterns:
            names.update(_pattern_names(sub))
        for sub in pattern.kwd_patterns:
            names.update(_pattern_names(sub))
    elif isinstance(pattern, ast.MatchStar) and pattern.name:
        names.add(pattern.name)
    return names


def _collect_block_bindings(
    nodes: list[ast.AST],
    local_binds: set[str],
    global_binds: set[str],
    declared_globals: set[str],
    declared_nonlocals: set[str],
) -> bool:
    """Collect names bound directly in this scope; returns True if `import *` exists."""
    has_star = False
    for stmt in nodes:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            _bind_name(stmt.name, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.Import):
            for alias in stmt.names:
                bound = alias.asname if alias.asname else alias.name.split(".", 1)[0]
                _bind_name(bound, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.ImportFrom):
            for alias in stmt.names:
                if alias.name == "*":
                    has_star = True
                else:
                    bound = alias.asname if alias.asname else alias.name
                    _bind_name(bound, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.Assign):
            for target in stmt.targets:
                for name in _target_names(target):
                    _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.AugAssign):
            for name in _target_names(stmt.target):
                _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.AnnAssign):
            for name in _target_names(stmt.target):
                _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, (ast.For, ast.AsyncFor)):
            for name in _target_names(stmt.target):
                _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.body, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.orelse, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            for item in stmt.items:
                if item.optional_vars is not None:
                    for name in _target_names(item.optional_vars):
                        _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.body, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.If):
            has_star |= _collect_block_bindings(stmt.body, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.orelse, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.While):
            has_star |= _collect_block_bindings(stmt.body, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.orelse, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.Try) or (hasattr(ast, "TryStar") and isinstance(stmt, ast.TryStar)):
            has_star |= _collect_block_bindings(stmt.body, local_binds, global_binds, declared_globals, declared_nonlocals)
            for handler in stmt.handlers:
                if handler.name:
                    _bind_name(handler.name, local_binds, global_binds, declared_globals, declared_nonlocals)
                has_star |= _collect_block_bindings(handler.body, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.orelse, local_binds, global_binds, declared_globals, declared_nonlocals)
            has_star |= _collect_block_bindings(stmt.finalbody, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif hasattr(ast, "Match") and isinstance(stmt, ast.Match):
            for case in stmt.cases:
                for name in _pattern_names(case.pattern):
                    _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
                has_star |= _collect_block_bindings(case.body, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif isinstance(stmt, ast.Global):
            declared_globals.update(stmt.names)
        elif isinstance(stmt, ast.Nonlocal):
            declared_nonlocals.update(stmt.names)
        elif isinstance(stmt, ast.Delete):
            for target in stmt.targets:
                for name in _target_names(target):
                    _bind_name(name, local_binds, global_binds, declared_globals, declared_nonlocals)
        elif hasattr(ast, "TypeAlias") and isinstance(stmt, ast.TypeAlias):
            _bind_name(stmt.name.id, local_binds, global_binds, declared_globals, declared_nonlocals)

        if not isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            _collect_walrus_in_expr(stmt, local_binds, global_binds, declared_globals, declared_nonlocals)
    return has_star


def _bind_name(
    name: str,
    local_binds: set[str],
    global_binds: set[str],
    declared_globals: set[str],
    declared_nonlocals: set[str],
) -> None:
    if name in declared_globals:
        global_binds.add(name)
    elif name not in declared_nonlocals:
        local_binds.add(name)


def _collect_walrus_in_expr(
    node: ast.AST,
    local_binds: set[str],
    global_binds: set[str],
    declared_globals: set[str],
    declared_nonlocals: set[str],
) -> None:
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        if isinstance(child, ast.NamedExpr):
            _bind_name(child.target.id, local_binds, global_binds, declared_globals, declared_nonlocals)
        _collect_walrus_in_expr(child, local_binds, global_binds, declared_globals, declared_nonlocals)


def _has_future_annotations(tree: ast.Module) -> bool:
    for stmt in tree.body:
        if isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, str):
            continue
        if isinstance(stmt, ast.ImportFrom) and stmt.module == "__future__":
            if any(alias.name == "annotations" for alias in stmt.names):
                return True
            continue
        if not isinstance(stmt, ast.ImportFrom):
            break
    return False


def _is_type_checking_guard(test: ast.AST) -> bool:
    return (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
        isinstance(test, ast.Attribute) and test.attr == "TYPE_CHECKING"
    )


def _fn_arg_names(args: ast.arguments) -> set[str]:
    names = {a.arg for a in (*getattr(args, "posonlyargs", ()), *args.args, *args.kwonlyargs)}
    if args.vararg:
        names.add(args.vararg.arg)
    if args.kwarg:
        names.add(args.kwarg.arg)
    return names


def _type_param_names(node: ast.AST) -> set[str]:
    return {tp.name for tp in getattr(node, "type_params", ()) if hasattr(tp, "name")}


class _Checker:
    def __init__(self, relpath: str, future_annotations: bool) -> None:
        self.relpath = relpath
        self.future_annotations = future_annotations
        self.errors: list[tuple[int, int, str]] = []
        self.module_globals: set[str] = set()
        self.scope_stack: list[tuple[str, set[str], bool]] = []

    def is_bound(self, name: str) -> bool:
        if name in BUILTIN_NAMES or name in self.module_globals:
            return True
        effective_top = len(self.scope_stack) - 1
        while effective_top > 0 and self.scope_stack[effective_top][0] == "type_params":
            effective_top -= 1
        for idx in range(len(self.scope_stack) - 1, -1, -1):
            kind, names, has_star = self.scope_stack[idx]
            if kind == "class" and idx != effective_top:
                continue
            if has_star or name in names:
                return True
        return False

    def visit_module(self, mod: ast.Module) -> None:
        declared_globals: set[str] = set()
        declared_nonlocals: set[str] = set()
        has_star = _collect_block_bindings(mod.body, self.module_globals, self.module_globals, declared_globals, declared_nonlocals)
        self.scope_stack.append(("module", self.module_globals, has_star))
        for stmt in mod.body:
            self.visit_stmt(stmt)
        self.scope_stack.pop()

    def visit_stmt(self, stmt: ast.AST) -> None:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            self.visit_function(stmt)
        elif isinstance(stmt, ast.ClassDef):
            self.visit_class(stmt)
        elif isinstance(stmt, ast.If) and _is_type_checking_guard(stmt.test):
            self.visit_expr(stmt.test)
            for sub in stmt.orelse:
                self.visit_stmt(sub)
        elif isinstance(stmt, (ast.Import, ast.ImportFrom, ast.Global, ast.Nonlocal, ast.Pass, ast.Break, ast.Continue)):
            return
        elif isinstance(stmt, ast.AnnAssign):
            self.visit_target(stmt.target)
            if not self.future_annotations:
                self.visit_expr(stmt.annotation)
            if stmt.value is not None:
                self.visit_expr(stmt.value)
        elif hasattr(ast, "TypeAlias") and isinstance(stmt, ast.TypeAlias):
            return
        else:
            for field, value in ast.iter_fields(stmt):
                if isinstance(value, ast.AST):
                    self.visit_any(value)
                elif isinstance(value, list):
                    for item in value:
                        if isinstance(item, ast.AST):
                            self.visit_any(item)

    def visit_any(self, node: ast.AST) -> None:
        if isinstance(node, ast.stmt):
            self.visit_stmt(node)
        elif isinstance(node, ast.expr):
            self.visit_expr(node)
        else:
            for child in ast.iter_child_nodes(node):
                self.visit_any(child)

    def visit_target(self, target: ast.AST) -> None:
        if isinstance(target, ast.Name):
            return
        if isinstance(target, (ast.Tuple, ast.List)):
            for elt in target.elts:
                self.visit_target(elt)
        elif isinstance(target, ast.Starred):
            self.visit_target(target.value)
        else:
            self.visit_expr(target)

    def visit_function(self, fn: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        for dec in fn.decorator_list:
            self.visit_expr(dec)
        for default in (*fn.args.defaults, *(d for d in fn.args.kw_defaults if d is not None)):
            self.visit_expr(default)
        tp_names = _type_param_names(fn)
        if not self.future_annotations:
            self.scope_stack.append(("type_params", tp_names, False))
            for arg in (*getattr(fn.args, "posonlyargs", ()), *fn.args.args, *fn.args.kwonlyargs):
                if arg.annotation is not None:
                    self.visit_expr(arg.annotation)
            if fn.args.vararg and fn.args.vararg.annotation is not None:
                self.visit_expr(fn.args.vararg.annotation)
            if fn.args.kwarg and fn.args.kwarg.annotation is not None:
                self.visit_expr(fn.args.kwarg.annotation)
            if fn.returns is not None:
                self.visit_expr(fn.returns)
            self.scope_stack.pop()

        local_binds = _fn_arg_names(fn.args) | tp_names
        declared_globals: set[str] = set()
        declared_nonlocals: set[str] = set()
        has_star = _collect_block_bindings(fn.body, local_binds, self.module_globals, declared_globals, declared_nonlocals)
        self.scope_stack.append(("function", local_binds | declared_nonlocals, has_star))
        for stmt in fn.body:
            self.visit_stmt(stmt)
        self.scope_stack.pop()

    def visit_class(self, cls: ast.ClassDef) -> None:
        for dec in cls.decorator_list:
            self.visit_expr(dec)
        tp_names = _type_param_names(cls)
        self.scope_stack.append(("type_params", tp_names, False))
        for base in cls.bases:
            self.visit_expr(base)
        for kw in cls.keywords:
            self.visit_expr(kw.value)
        self.scope_stack.pop()

        class_binds = set(tp_names)
        declared_globals: set[str] = set()
        declared_nonlocals: set[str] = set()
        has_star = _collect_block_bindings(cls.body, class_binds, self.module_globals, declared_globals, declared_nonlocals)
        self.scope_stack.append(("class", class_binds | declared_nonlocals, has_star))
        for stmt in cls.body:
            self.visit_stmt(stmt)
        self.scope_stack.pop()

    def visit_comprehension(self, node: ast.ListComp | ast.SetComp | ast.DictComp | ast.GeneratorExp) -> None:
        self.visit_expr(node.generators[0].iter)
        comp_binds: set[str] = set()
        for gen in node.generators:
            comp_binds.update(_target_names(gen.target))
        self.scope_stack.append(("comp", comp_binds, False))
        for idx, gen in enumerate(node.generators):
            if idx > 0:
                self.visit_expr(gen.iter)
            self.visit_target(gen.target)
            for cond in gen.ifs:
                self.visit_expr(cond)
        if isinstance(node, ast.DictComp):
            self.visit_expr(node.key)
            self.visit_expr(node.value)
        else:
            self.visit_expr(node.elt)
        self.scope_stack.pop()

    def visit_expr(self, expr: ast.AST) -> None:
        if isinstance(expr, ast.Name):
            if isinstance(expr.ctx, ast.Load) and not self.is_bound(expr.id):
                self.errors.append((expr.lineno, expr.col_offset + 1, expr.id))
            return
        if isinstance(expr, ast.Lambda):
            for default in (*expr.args.defaults, *(d for d in expr.args.kw_defaults if d is not None)):
                self.visit_expr(default)
            self.scope_stack.append(("function", _fn_arg_names(expr.args), False))
            self.visit_expr(expr.body)
            self.scope_stack.pop()
            return
        if isinstance(expr, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            self.visit_comprehension(expr)
            return
        if isinstance(expr, ast.NamedExpr):
            self.visit_expr(expr.value)
            return
        if isinstance(expr, ast.Assign):
            self.visit_target(expr.value)
            return
        for child in ast.iter_child_nodes(expr):
            self.visit_expr(child)


def check_source(source: str, relpath: str) -> list[tuple[int, int, str]]:
    tree = ast.parse(source, filename=relpath)
    checker = _Checker(relpath, future_annotations=_has_future_annotations(tree))
    checker.visit_module(tree)
    return checker.errors


def collect_python_files(root: Path, targets: list[str]) -> list[Path]:
    paths: list[Path] = []
    scan_roots = [Path(t) if Path(t).is_absolute() else root / t for t in (targets or list(DEFAULT_DIRS))]
    for base in scan_roots:
        if not base.exists():
            continue
        if base.is_file():
            if base.suffix == ".py":
                paths.append(base)
            continue
        for candidate in sorted(base.rglob("*.py")):
            if any(part in SKIP_PARTS for part in candidate.relative_to(root).parts):
                continue
            paths.append(candidate)
    return paths


def main(argv: list[str] | None = None) -> int:
    root = Path(__file__).resolve().parents[1]
    targets = list(sys.argv[1:] if argv is None else argv)
    files = collect_python_files(root, targets)
    violations: list[str] = []
    for path in files:
        rel = str(path.relative_to(root))
        source = path.read_text(encoding="utf-8")
        for line, col, name in check_source(source, rel):
            violations.append(f"{rel}:{line}:{col}: undefined name '{name}'")
    if violations:
        for entry in violations:
            print(entry, file=sys.stderr)
        return 1
    print(f"[python-names] checked {len(files)} files, 0 undefined names")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
