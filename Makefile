PYTHON ?= .venv/bin/python
SYSTEM_PYTHON ?= python3
PORT ?= 3080

.PHONY: setup workbench-install desktop-install workbench-build workbench-lint workbench-test check-compliance check-python check-protocols check-dsh check-desktop python-runtime smoke-python-runtime check web verify-standalone

setup:
	python3 -m venv .venv
	.venv/bin/pip install -r requirements.txt -r requirements-dev.txt

workbench-install:
	npm --prefix workbench ci

desktop-install:
	npm --prefix apps/desktop ci

workbench-build:
	npm --prefix workbench run build

workbench-lint:
	npm --prefix workbench run lint

workbench-test:
	npm --prefix workbench test

check-compliance:
	node scripts/check_base_compliance.mjs
	node --test scripts/check_base_compliance.test.mjs scripts/build_python_runtime.test.mjs scripts/desktop_release_lib.test.mjs scripts/lib/workbench-browser.test.mjs

python-runtime:
	node scripts/build_python_runtime.mjs --out-dir .build/runtime

smoke-python-runtime:
	node scripts/smoke_python_runtime.mjs --runtime-dir .build/runtime --restore-writable

check-protocols:
	node --test packages/workbench-protocols/tests/*.test.mjs

check-dsh:
	node --test workbench/dsh/*.test.mjs

check-python:
	$(SYSTEM_PYTHON) -m unittest discover -s scripts -p 'check_python_names_test.py'
	$(SYSTEM_PYTHON) scripts/check_python_names.py
	$(PYTHON) -m pytest tests/ -q

check-desktop:
	PHYTORY_PYTHON_BIN=$(CURDIR)/$(PYTHON) node --test apps/desktop/tests/*.test.mjs

check: check-compliance check-protocols check-dsh workbench-lint workbench-test workbench-build check-python check-desktop

web: workbench-build
	$(PYTHON) -m pipeline.workbench_launcher --port $(PORT)

verify-standalone: workbench-build
	node scripts/verify_base_standalone.mjs
