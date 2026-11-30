# Third-Party Notices

Phytory incorporates or depends on the following open-source software and vendored components.

## Upstream Components

### DeepSeek Harness (`@deepseek-ai/dsh`)

- Repository: <https://github.com/deepseek-ai/deepseek-harness>
- Runtime: `@deepseek-ai/dsh`, pinned by [`packaging/dsh-runtime/package.json`](packaging/dsh-runtime/package.json) and its lockfile; installed from npm for desktop packaging.
- License: MIT
- Copyright: `Copyright (c) 2026 DeepSeek`
- Full upstream license text (also distributed in the npm package):

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### ThoughtDAG (`vendor/thoughtdag` and ported modules in `workbench/`)

- Repository: <https://github.com/chenxiachan/thoughtdag>
- Pinned reference commit: `7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f` (`dsh-thoughtdag@0.5.22`)
- License: MIT
- Copyright: `Copyright (c) 2026 Xia Chen`
- Full license text: [`vendor/thoughtdag/LICENSE`](vendor/thoughtdag/LICENSE) and [`workbench/LICENSE`](workbench/LICENSE)

## Runtime Ecosystems

- **JavaScript / TypeScript (`workbench/package-lock.json`, `apps/desktop/package-lock.json`)**: Permissive OSI-licensed packages (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, BlueOak-1.0.0, Unlicense). Verified automatically by `scripts/check_base_compliance.mjs` in CI.
- **Packaged `dsh` Runtime Transitive Dependencies (`packaging/dsh-runtime/package-lock.json`)**: All non-dev transitive dependencies are permissive OSI-licensed except the following explicitly exempted, unmodified weak-copyleft runtime packages bundled by `@deepseek-ai/dsh` (enforced via exact allowlist in `scripts/check_base_compliance.mjs`):
  - `@deepseek-ai/libreoffice-kit` and platform packages (`darwin-arm64`, `darwin-x64`, `wasm`, `win32-arm64`, `win32-x64`): `MPL-2.0`
  - `@img/sharp-libvips-*` (`darwin-arm64`, `darwin-x64`, `linux-arm`, `linux-arm64`, `linux-ppc64`, `linux-riscv64`, `linux-s390x`, `linux-x64`, `linuxmusl-arm64`, `linuxmusl-x64`), `@img/sharp-wasm32`, and `@img/sharp-win32-*` (`arm64`, `ia32`, `x64`): `LGPL-3.0-or-later` (and `Apache-2.0 AND LGPL-3.0-or-later` / `Apache-2.0 AND LGPL-3.0-or-later AND MIT`)
- **Python (`requirements.txt`)**: Permissive OSI-licensed packages (`duckdb`, `numpy`, `pandas`, `scipy`, `scikit-learn`, `fastapi`, `uvicorn`, `jsonschema`, `python-docx`, `openpyxl`, `python-pptx`, `Pillow`, `lxml`). Verified automatically by `scripts/check_base_compliance.mjs` in CI.
