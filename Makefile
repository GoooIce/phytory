GIT_COMMON_DIR := $(shell git rev-parse --git-common-dir 2>/dev/null)
MAIN_WORKTREE := $(if $(GIT_COMMON_DIR),$(abspath $(GIT_COMMON_DIR)/..),)
DEFAULT_PYTHON := $(if $(wildcard .venv/bin/python),.venv/bin/python,$(if $(wildcard $(MAIN_WORKTREE)/.venv/bin/python),$(MAIN_WORKTREE)/.venv/bin/python,.venv/bin/python))
PYTHON ?= $(DEFAULT_PYTHON)
PORT ?= 3080

.PHONY: setup worktree-deps install-hooks workbench-install desktop-install desktop-dev workbench-build workbench-typecheck workbench-lint workbench-test check-compliance check-python check-protocols check-dsh check-desktop check-fast check-live python-runtime smoke-python-runtime forma-runtime smoke-forma-runtime check web web-isolated

setup:
	python3 -m venv .venv
	.venv/bin/pip install -r requirements.txt -r requirements-dev.txt

worktree-deps:
	node scripts/bootstrap_worktree.mjs

install-hooks:
	chmod +x .githooks/pre-push
	git config core.hooksPath .githooks

workbench-install:
	npm --prefix workbench ci

desktop-install:
	npm --prefix apps/desktop ci

desktop-dev:
	node scripts/dev_desktop.mjs

workbench-typecheck:
	@echo '==> workbench-typecheck'
	npm --prefix workbench run typecheck

workbench-build:
	@echo '==> workbench-build'
	npm --prefix workbench run build

workbench-lint:
	@echo '==> workbench-lint'
	npm --prefix workbench run lint

workbench-test:
	@echo '==> workbench-test'
	npm --prefix workbench test

check-compliance:
	@echo '==> check-compliance'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs --stage check-compliance

python-runtime:
	node scripts/build_python_runtime.mjs --out-dir .build/runtime

smoke-python-runtime:
	node scripts/smoke_python_runtime.mjs --runtime-dir .build/runtime --restore-writable

forma-runtime:
	node scripts/build_forma_runtime.mjs --out-dir .build/runtime

smoke-forma-runtime:
	node scripts/smoke_forma_runtime.mjs --runtime-dir .build/runtime --restore-writable

check-protocols:
	@echo '==> check-protocols'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs --stage check-protocols

check-dsh:
	@echo '==> check-dsh'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs --stage check-dsh

check-python:
	@echo '==> check-python'
	@$(PYTHON) -m ruff --version >/dev/null 2>&1 || { echo "ruff is missing in $(PYTHON); run: uv pip install --python $(PYTHON) -r requirements-dev.txt" >&2; exit 1; }
	$(PYTHON) -m ruff check --select F --extend-exclude vendor .
	$(PYTHON) -m pytest tests/ -q

check-desktop:
	@echo '==> check-desktop'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs --stage check-desktop

check-fast:
	@echo '==> check-fast'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs fast

check-live:
	@echo '==> check-live'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs live

check:
	@echo '==> check (parallel full verification)'
	PHYTORY_PYTHON_BIN=$(abspath $(PYTHON)) node scripts/verify.mjs full

web: workbench-build
	$(PYTHON) -m pipeline.workbench_launcher --port $(PORT)

web-isolated: workbench-build
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m pipeline.workbench_launcher --port $(PORT) --dsh-home /tmp/phytory-verify-$(PORT)-dsh --state-dir /tmp/phytory-verify-$(PORT)-state $(if $(DEFAULT_MODEL),--default-model $(DEFAULT_MODEL),)
