# Third-Party Notices

Phytory incorporates or depends on the following open-source software and vendored components.

## Vendored / Submodule Components

### DeepSeek Harness (`vendor/deepseek-harness`)

- Repository: <https://github.com/deepseek-ai/deepseek-harness>
- Pinned commit: `687f282e8625c6b8d11ff58211a90524be2e4317`
- License: MIT
- Copyright: `Copyright (c) 2026 DeepSeek`
- Full license text: [`vendor/deepseek-harness/LICENSE`](vendor/deepseek-harness/LICENSE)

### ThoughtDAG (`vendor/thoughtdag` and ported modules in `workbench/`)

- Repository: <https://github.com/chenxiachan/thoughtdag>
- Pinned reference commit: `7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f` (`dsh-thoughtdag@0.5.22`)
- License: MIT
- Copyright: `Copyright (c) 2026 Xia Chen`
- Full license text: [`vendor/thoughtdag/LICENSE`](vendor/thoughtdag/LICENSE) and [`workbench/LICENSE`](workbench/LICENSE)

## Runtime Ecosystems

- **JavaScript / TypeScript (`workbench/package-lock.json`)**: Permissive OSI-licensed packages (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, BlueOak-1.0.0, Unlicense). Verified automatically by `scripts/check_base_compliance.mjs` in CI.
- **Python (`requirements.txt`)**: Permissive OSI-licensed packages (`duckdb`, `numpy`, `pandas`, `scipy`, `scikit-learn`, `fastapi`, `uvicorn`, `jsonschema`, `python-docx`, `openpyxl`, `python-pptx`, `Pillow`, `lxml`). Verified automatically by `scripts/check_base_compliance.mjs` in CI.
