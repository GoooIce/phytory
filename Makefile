PYTHON ?= .venv/bin/python
PORT ?= 3080

.PHONY: setup workbench-install desktop-install desktop-dev workbench-build workbench-lint workbench-test check-compliance check-python check-protocols check-dsh check-desktop python-runtime smoke-python-runtime check web

setup:
	python3 -m venv .venv
	.venv/bin/pip install -r requirements.txt -r requirements-dev.txt

workbench-install:
	npm --prefix workbench ci

desktop-install:
	npm --prefix apps/desktop ci

desktop-dev:
	node scripts/dev_desktop.mjs

workbench-build:
	npm --prefix workbench run build

workbench-lint:
	npm --prefix workbench run lint

workbench-test:
	npm --prefix workbench test

check-compliance:
	node scripts/check_base_compliance.mjs
	node --test scripts/check_base_compliance.test.mjs scripts/build_python_runtime.test.mjs scripts/desktop_release_lib.test.mjs scripts/prepare_desktop_app.test.mjs

python-runtime:
	node scripts/build_python_runtime.mjs --out-dir .build/runtime

smoke-python-runtime:
	node scripts/smoke_python_runtime.mjs --runtime-dir .build/runtime --restore-writable

check-protocols:
	node --test packages/workbench-protocols/tests/*.test.mjs

check-dsh:
	node --test --test-concurrency=4 --test-timeout=30000 workbench/dsh/*.test.mjs

check-python:
	@$(PYTHON) -m ruff --version >/dev/null 2>&1 || { echo "ruff is missing in $(PYTHON); run: uv pip install --python $(PYTHON) -r requirements-dev.txt" >&2; exit 1; }
	$(PYTHON) -m ruff check --select F821 --extend-exclude vendor .
	$(PYTHON) -m pytest tests/ -q

check-desktop:
	PHYTORY_PYTHON_BIN=$(CURDIR)/$(PYTHON) node --test --test-concurrency=4 --test-timeout=30000 apps/desktop/tests/*.test.mjs

check: check-compliance check-protocols check-dsh workbench-lint workbench-test workbench-build check-python check-desktop

web: workbench-build
	$(PYTHON) -m pipeline.workbench_launcher --port $(PORT)
