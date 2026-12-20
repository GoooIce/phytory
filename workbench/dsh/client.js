// GENERATED FILE — DO NOT EDIT DIRECTLY.
// First-party native dsh client adapter, ported from dsh-thoughtdag 0.5.22.
// Upstream 7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f, MIT; see ../LICENSE and ../UPSTREAM.md.
// Source: workbench/dsh/client-src/{entry.mjs,floating-popover.mjs,host-bridge.mjs,model-connection.mjs,sidebar-locale.mjs,sidebar-primitives.mjs,sidebar-pure.mjs,sidebar-shell.mjs,client.css}
// Rebuild: npm --prefix workbench run build:client
(() => {
  // dsh/client-src/client.css
  var client_default = '/* First-party Phytory host shell stylesheet (compiled into workbench/dsh/client.js).\n * Sections:\n *   1. Native workbench container\n *   2. Sidebar shell, workspace/session tree & 3-theme workbench palette\n *   3. Preview welcome notice dialog\n *   4. ADR-0014 Model Connection launcher, menu & dialog (light + dark cascade)\n */\n\n/* === Section 1: Native Workbench Container === */\n.dsh-td-native-workbench {\n  display: block;\n  width: 100%;\n  height: 100%;\n  min-height: 100%;\n  box-sizing: border-box;\n  background: #faf9f6;\n}\n\nhtml[data-platform="darwin"] .dsh-td-native-workbench {\n  padding-top: var(--dsh-frame-top-clearance, 0px);\n}\n\n.dsh-td-native-workbench-error {\n  margin: 24px;\n  padding: 16px;\n  border: 1px solid rgba(166, 38, 38, 0.25);\n  border-radius: 10px;\n  background: #fdf2f2;\n  color: #a62626;\n  font: 13px/1.6 "Geist", "SF Pro Text", system-ui, "PingFang SC", sans-serif;\n}\n\n/* === Section 2: Sidebar Shell, Workspace/Session Tree & Theme Tokens === */\n.dsh-td-sidebar,\n.dsh-td-ws,\n.dsh-td-floating-popover {\n  --td-surface: #faf9f6;\n  --td-card: #ffffff;\n  --td-hover: #f2f1ec;\n  --td-line: #e4e2da;\n  --td-border-strong: #cbc8bc;\n  --td-ink: #18181b;\n  --td-muted: #52525b;\n  --td-faint: #71717a;\n  --td-accent: #1f5e4b;\n  --td-accent-hover: #17493a;\n  --td-on-accent: #ffffff;\n  --td-selection: #eef5f2;\n  --td-badge-bg: #eef5f2;\n  --td-badge-ink: #17493a;\n  --td-badge-border: #c6ddd4;\n  --td-return-border: #c6ddd4;\n  --td-return-ink: #17493a;\n  --td-return-hover: #e2efe9;\n  --td-warn: #9a5b13;\n  --td-danger: #a62626;\n  --td-danger-bg: #a62626;\n  --td-on-danger: #ffffff;\n  --td-danger-tint: #fdf2f2;\n  --td-danger-line: #e5b4b4;\n  --td-danger-text: #7f1d1d;\n  --td-shadow: 0 12px 30px rgb(24 24 27 / 18%);\n}\n\n[data-ds-dark-theme] .dsh-td-sidebar,\n[data-ds-dark-theme] .dsh-td-ws,\n[data-ds-dark-theme].dsh-td-floating-popover,\n[data-ds-dark-theme] .dsh-td-floating-popover {\n  --td-surface: var(--dsw-specific-sidebar-fill, #18181b);\n  --td-card: #202024;\n  --td-hover: #27272a;\n  --td-line: #2e2e32;\n  --td-border-strong: #46464c;\n  --td-ink: #f4f4f5;\n  --td-muted: #a1a1aa;\n  --td-faint: #8e8e96;\n  --td-accent: #7ec4ac;\n  --td-accent-hover: #9ad3bf;\n  --td-on-accent: #0f1f1a;\n  --td-selection: #1f2e29;\n  --td-badge-bg: #1f2e29;\n  --td-badge-ink: #7ec4ac;\n  --td-badge-border: #2d4a40;\n  --td-return-border: #2d4a40;\n  --td-return-ink: #7ec4ac;\n  --td-return-hover: #263b34;\n  --td-warn: #e5a93c;\n  --td-danger: #f87171;\n  --td-danger-bg: #ef6b6b;\n  --td-on-danger: #081016;\n  --td-danger-tint: #2b1518;\n  --td-danger-line: #5c262c;\n  --td-danger-text: #fca5a5;\n  --td-shadow: 0 12px 30px rgb(0 0 0 / 45%);\n}\n\nhtml[data-phytory-theme="archival-light"] {\n  color-scheme: light;\n  background-color: #faf9f6;\n}\n\nhtml[data-phytory-theme="precision-dark"] {\n  color-scheme: dark;\n  background-color: #0a0f14;\n}\n\nhtml[data-phytory-theme="command-dark"] {\n  color-scheme: dark;\n  background-color: #050c17;\n}\n\nbody[data-phytory-theme="archival-light"] {\n  --dsw-specific-sidebar-fill: #faf9f6;\n  --dsw-alias-bg-base: #faf9f6;\n  --dsw-alias-bg-layer-1: #ffffff;\n  --dsw-alias-border-l3: #e4e2da;\n  background-color: #faf9f6;\n  color: #18181b;\n}\n\nbody[data-phytory-theme="precision-dark"] {\n  --dsw-specific-sidebar-fill: #0a0f14;\n  --dsw-alias-bg-base: #0a0f14;\n  --dsw-alias-bg-layer-1: #101720;\n  --dsw-alias-border-l3: #233142;\n  background-color: #0a0f14;\n  color: #eef4f8;\n}\n\nbody[data-phytory-theme="command-dark"] {\n  --dsw-specific-sidebar-fill: #050c17;\n  --dsw-alias-bg-base: #050c17;\n  --dsw-alias-bg-layer-1: #091527;\n  --dsw-alias-border-l3: #1b3252;\n  background-color: #050c17;\n  color: #f1f6fb;\n}\n\n[data-phytory-theme="precision-dark"] .dsh-td-sidebar,\n[data-phytory-theme="precision-dark"] .dsh-td-ws,\n[data-phytory-theme="precision-dark"].dsh-td-floating-popover,\n[data-phytory-theme="precision-dark"] .dsh-td-floating-popover {\n  --td-surface: #0a0f14;\n  --td-card: #101720;\n  --td-hover: #16202c;\n  --td-line: #233142;\n  --td-border-strong: #33475e;\n  --td-ink: #eef4f8;\n  --td-muted: #9fb0c3;\n  --td-faint: #73879c;\n  --td-accent: #22c58b;\n  --td-accent-hover: #38d69d;\n  --td-on-accent: #04150f;\n  --td-selection: #122a24;\n  --td-badge-bg: #122a24;\n  --td-badge-ink: #38d69d;\n  --td-badge-border: #1f4f41;\n  --td-return-border: #1f4f41;\n  --td-return-ink: #38d69d;\n  --td-return-hover: #16372e;\n  --td-warn: #e5a93c;\n  --td-danger: #ef6b6b;\n  --td-danger-bg: #e55353;\n  --td-on-danger: #081016;\n  --td-danger-tint: #2b1518;\n  --td-danger-line: #5c262c;\n  --td-danger-text: #fca5a5;\n  --td-shadow: 0 12px 30px rgb(0 0 0 / 55%);\n}\n\n[data-phytory-theme="command-dark"] .dsh-td-sidebar,\n[data-phytory-theme="command-dark"] .dsh-td-ws,\n[data-phytory-theme="command-dark"].dsh-td-floating-popover,\n[data-phytory-theme="command-dark"] .dsh-td-floating-popover {\n  --td-surface: #050c17;\n  --td-card: #091527;\n  --td-hover: #0f2038;\n  --td-line: #1b3252;\n  --td-border-strong: #2a4a73;\n  --td-ink: #f1f6fb;\n  --td-muted: #9eb4cc;\n  --td-faint: #718aa8;\n  --td-accent: #2ee68a;\n  --td-accent-hover: #56f0a2;\n  --td-on-accent: #03160f;\n  --td-selection: #0c2b26;\n  --td-badge-bg: #0c2b26;\n  --td-badge-ink: #56f0a2;\n  --td-badge-border: #1d5e4b;\n  --td-return-border: #1d5e4b;\n  --td-return-ink: #56f0a2;\n  --td-return-hover: #123b33;\n  --td-warn: #f5b82e;\n  --td-danger: #f87171;\n  --td-danger-bg: #ef6b6b;\n  --td-on-danger: #050c17;\n  --td-danger-tint: #2e1419;\n  --td-danger-line: #632630;\n  --td-danger-text: #fca5a5;\n  --td-shadow: 0 12px 30px rgb(0 0 0 / 65%);\n}\n\n.dsh-td-sidebar {\n  box-sizing: border-box;\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  min-width: 0;\n  color: var(--td-ink);\n  background: var(--td-surface);\n  font: 13px/1.5 "Geist", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif;\n  padding: 0 12px;\n  border-right: 1px solid var(--td-line);\n}\n\n.dsh-td-sidebar *,\n.dsh-td-ws * {\n  box-sizing: border-box;\n}\n\n.dsh-td-sidebar [hidden],\n.dsh-td-ws [hidden] {\n  display: none !important;\n}\n\n.dsh-td-sidebar button,\n.dsh-td-sidebar input {\n  font: inherit;\n}\n\n.dsh-td-sidebar button {\n  color: inherit;\n  cursor: pointer;\n}\n\n.dsh-td-sidebar button:disabled {\n  opacity: 0.5;\n  cursor: default;\n}\n\n.dsh-td-sidebar :is(button, input, summary):focus-visible {\n  outline: 2px solid var(--td-accent);\n  outline-offset: 2px;\n}\n\n.dsh-td-sidebar svg {\n  flex: none;\n}\n\n.dsh-td-sidebar-brand {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  height: 52px;\n  min-height: 52px;\n  margin: 0 -12px;\n  padding: 0 12px;\n  border-bottom: 1px solid var(--td-line);\n}\n\n.dsh-td-sidebar-brand-btn,\n.dsh-td-sidebar-brand-identity {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  flex: 1;\n  min-width: 0;\n  padding: 4px 6px;\n  margin-left: -6px;\n  border: 0;\n  border-radius: 7px;\n  background: transparent;\n  color: inherit;\n  text-align: left;\n}\n\n.dsh-td-sidebar-brand-btn {\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-sidebar-brand-btn:hover {\n  background: var(--td-hover);\n}\n\n.dsh-td-sidebar-wordmark {\n  display: flex;\n  align-items: baseline;\n  gap: 7px;\n  font-size: 18px;\n  font-weight: 650;\n  letter-spacing: -0.6px;\n  flex: 1;\n  white-space: nowrap;\n}\n\n.dsh-td-sidebar-wordmark small {\n  font-size: 12px;\n  font-weight: 500;\n  letter-spacing: 0.08em;\n  color: var(--td-muted);\n}\n\n.dsh-td-sidebar-mark {\n  display: grid;\n  place-items: center;\n  width: 28px;\n  height: 28px;\n  color: var(--td-accent);\n}\n\n.dsh-td-sidebar-mark img {\n  display: block;\n  object-fit: contain;\n}\n\n.dsh-td-brand-mark {\n  --td-mark-bg: #faf9f6;\n  --td-mark-border: #e4e2da;\n  --td-mark-ink: #1f5e4b;\n  position: relative;\n  display: inline-grid;\n  place-items: center;\n  flex: none;\n}\n\n.dsh-td-brand-mark-light {\n  position: absolute;\n  inset: 0;\n  display: block;\n  object-fit: contain;\n  opacity: 0;\n}\n\n.dsh-td-brand-mark-dark {\n  display: block;\n}\n\n:where(.dsh-td-brand-mark.is-light-img-loaded) .dsh-td-brand-mark-light {\n  opacity: 1;\n}\n\n:where(.dsh-td-brand-mark.is-light-img-loaded) .dsh-td-brand-mark-dark {\n  display: none;\n}\n\n[data-ds-dark-theme] .dsh-td-brand-mark {\n  --td-mark-bg: #1f2e29;\n  --td-mark-border: #2d4a40;\n  --td-mark-ink: #7ec4ac;\n}\n\n[data-phytory-theme="precision-dark"] .dsh-td-brand-mark {\n  --td-mark-bg: #122a24;\n  --td-mark-border: #1f4f41;\n  --td-mark-ink: #22c58b;\n}\n\n[data-phytory-theme="command-dark"] .dsh-td-brand-mark {\n  --td-mark-bg: #0c2b26;\n  --td-mark-border: #1d5e4b;\n  --td-mark-ink: #2ee68a;\n}\n\n[data-ds-dark-theme] .dsh-td-brand-mark-light,\n[data-phytory-theme="precision-dark"] .dsh-td-brand-mark-light,\n[data-phytory-theme="command-dark"] .dsh-td-brand-mark-light {\n  display: none;\n}\n\n[data-ds-dark-theme] .dsh-td-brand-mark-dark,\n[data-phytory-theme="precision-dark"] .dsh-td-brand-mark-dark,\n[data-phytory-theme="command-dark"] .dsh-td-brand-mark-dark {\n  display: block;\n}\n\n.dsh-td-brand-mark-frame {\n  fill: var(--td-mark-bg);\n  stroke: var(--td-mark-border);\n  stroke-width: 1.2;\n}\n\n.dsh-td-brand-mark-glyph {\n  fill: none;\n  stroke: var(--td-mark-ink);\n  stroke-width: 2.5;\n  stroke-linecap: square;\n  stroke-linejoin: miter;\n}\n\n.dsh-td-brand-mark-twig {\n  fill: none;\n  stroke: var(--td-mark-ink);\n  stroke-width: 1.3;\n  stroke-linecap: round;\n}\n\n.dsh-td-brand-mark-leaf {\n  fill: var(--td-mark-ink);\n}\n\n.dsh-td-sidebar-icon {\n  display: grid;\n  place-items: center;\n  width: 32px;\n  height: 32px;\n  padding: 0;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--td-muted);\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-sidebar-icon:hover {\n  background: var(--td-hover);\n  color: var(--td-ink);\n}\n\n.dsh-td-sidebar-return {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n  min-height: 32px;\n  margin: 8px 0 4px;\n  padding: 5px 10px;\n  border: 1px solid var(--td-return-border);\n  border-radius: 6px;\n  background: var(--td-selection);\n  color: var(--td-return-ink);\n  font-size: 12.5px;\n  font-weight: 500;\n  text-align: left;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-sidebar-return:hover {\n  background: var(--td-return-hover);\n  border-color: var(--td-accent);\n}\n\n.dsh-td-sidebar-browser {\n  flex: 1;\n  min-height: 0;\n  margin-top: 12px;\n}\n\n.dsh-td-sidebar-foot {\n  flex: none;\n  padding: 10px 0 8px;\n  border-top: 1px solid var(--td-line);\n}\n\n.dsh-td-sidebar-disclosure {\n  max-height: 35vh;\n  overflow: auto;\n}\n\n.dsh-td-sidebar-disclosure > summary {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  list-style: none;\n  min-height: 36px;\n  padding: 6px 8px;\n  border-radius: 6px;\n  color: var(--td-muted);\n  cursor: pointer;\n}\n\n.dsh-td-sidebar-disclosure > summary:hover {\n  background: var(--td-hover);\n  color: var(--td-ink);\n}\n\n.dsh-td-sidebar-disclosure > summary::-webkit-details-marker {\n  display: none;\n}\n\n.dsh-td-sidebar-disclosure > summary .dsh-td-chevron {\n  margin-left: auto;\n  display: flex;\n  transition: transform 140ms ease;\n}\n\n.dsh-td-sidebar-disclosure[open] > summary .dsh-td-chevron {\n  transform: rotate(90deg);\n}\n\n.dsh-td-sidebar-panel {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  width: 100%;\n  min-height: 36px;\n  padding: 6px 8px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  text-align: left;\n}\n\n.dsh-td-sidebar-panel:hover {\n  background: var(--td-hover);\n}\n\n.dsh-td-sidebar-panel[aria-current="page"] {\n  background: var(--td-selection);\n  color: var(--td-accent);\n  font-weight: 600;\n}\n\n.dsh-td-sidebar-panel-label {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-td-sidebar-account {\n  margin-top: 6px;\n}\n\n.dsh-td-sidebar:not(.is-collapsed) .dsh-td-sidebar-account > * {\n  width: 100% !important;\n  margin-left: 0 !important;\n  margin-right: 0 !important;\n}\n\n.dsh-td-sidebar:not(.is-collapsed) .dsh-td-sidebar-account > * > *,\n.dsh-td-sidebar:not(.is-collapsed) .dsh-td-sidebar-account [class*="triggerRow"] {\n  width: 100% !important;\n  margin-left: 0 !important;\n  margin-right: 0 !important;\n}\n\n.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-account {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n}\n\n.dsh-td-sidebar.is-collapsed {\n  padding: 0 8px;\n  align-items: center;\n}\n\n.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-brand {\n  flex-direction: column;\n  gap: 6px;\n  height: auto;\n  min-height: 0;\n  margin: 0;\n  padding: 14px 0;\n  border-bottom: 0;\n}\n\n.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-brand-btn {\n  flex: none;\n  justify-content: center;\n  width: 36px;\n  height: 36px;\n  padding: 4px;\n  margin-left: 0;\n}\n\n.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-foot {\n  margin-top: auto;\n  width: 100%;\n  border: 0;\n}\n\n.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-icon {\n  margin: 4px auto;\n}\n\n.dsh-td-sidebar-rail-actions {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 2px;\n  width: 100%;\n  padding-top: 8px;\n  border-top: 1px solid var(--td-line);\n}\n\n.dsh-td-ws {\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  height: 100%;\n  min-height: 0;\n  color: var(--td-ink, inherit);\n  font-size: 13px;\n  line-height: 1.5;\n}\n\n.dsh-td-ws-head {\n  flex: none;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  min-height: 28px;\n  padding: 0 2px;\n}\n\n.dsh-td-ws-title {\n  color: var(--td-muted);\n  font-size: 11.5px;\n  font-weight: 600;\n  letter-spacing: 0.03em;\n}\n\n.dsh-td-ws-add-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  min-height: 26px;\n  padding: 2px 8px;\n  border: 1px solid var(--td-line);\n  border-radius: 6px;\n  background: var(--td-card);\n  color: var(--td-muted);\n  font-size: 11.5px;\n  font-weight: 500;\n  white-space: nowrap;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-add-btn:hover:not(:disabled) {\n  background: var(--td-selection);\n  border-color: var(--td-badge-border);\n  color: var(--td-badge-ink);\n}\n\n.dsh-td-ws-banner {\n  flex: none;\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 7px 9px;\n  border: 1px solid var(--td-badge-border);\n  border-radius: 7px;\n  background: var(--td-selection);\n  color: var(--td-badge-ink);\n  font-size: 11.5px;\n  line-height: 1.45;\n  word-break: break-word;\n}\n\n.dsh-td-ws-banner.is-error {\n  border-color: var(--td-danger-line);\n  background: var(--td-danger-tint);\n  color: var(--td-danger-text);\n}\n\n.dsh-td-ws-banner-text {\n  flex: 1;\n  min-width: 0;\n}\n\n.dsh-td-ws-banner-close {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 20px;\n  height: 20px;\n  padding: 0;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: inherit;\n  font-size: 14px;\n  line-height: 1;\n  opacity: 0.75;\n}\n\n.dsh-td-ws-banner-close:hover {\n  background: var(--td-hover);\n  opacity: 1;\n}\n\n.dsh-td-ws-search-wrap {\n  position: relative;\n  display: flex;\n  align-items: center;\n  color: var(--td-muted);\n  flex: none;\n}\n\n.dsh-td-ws-search-wrap > svg {\n  position: absolute;\n  left: 10px;\n  pointer-events: none;\n}\n\n.dsh-td-ws-search {\n  width: 100%;\n  height: 34px;\n  padding: 0 38px 0 32px;\n  border: 1px solid var(--td-line);\n  border-radius: 7px;\n  background: var(--td-card);\n  color: var(--td-ink);\n  font: inherit;\n  font-size: 12.5px;\n}\n\ninput[type="search"].dsh-td-ws-search::-webkit-search-cancel-button,\ninput[type="search"].dsh-td-ws-search::-webkit-search-decoration {\n  -webkit-appearance: none;\n  appearance: none;\n}\n\n.dsh-td-sidebar input.dsh-td-ws-search:focus,\n.dsh-td-sidebar input.dsh-td-ws-search:focus-visible,\n.dsh-td-sidebar input.dsh-td-ws-rename:focus,\n.dsh-td-sidebar input.dsh-td-ws-rename:focus-visible,\n.dsh-td-floating-popover input.dsh-td-ws-rename:focus,\n.dsh-td-floating-popover input.dsh-td-ws-rename:focus-visible {\n  outline: 2px solid var(--td-accent);\n  outline-offset: -1px;\n  border-color: var(--td-accent);\n}\n\n.dsh-td-ws-search-kbd {\n  position: absolute;\n  right: 8px;\n  pointer-events: none;\n  padding: 1px 5px;\n  border: 1px solid var(--td-line);\n  border-radius: 4px;\n  background: var(--td-surface);\n  color: var(--td-faint);\n  font: 500 10.5px/15px "Geist Mono", "SF Mono", ui-monospace, Menlo, monospace;\n}\n\n.dsh-td-ws-search-clear {\n  position: absolute;\n  right: 5px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 24px;\n  height: 24px;\n  padding: 0;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: var(--td-muted);\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-search-clear:hover {\n  background: var(--td-hover);\n  color: var(--td-ink);\n}\n\n.dsh-td-ws-filter-chip {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  margin: 2px 0 6px;\n  padding: 4px 8px;\n  border: 1px solid var(--td-badge-border);\n  border-radius: 6px;\n  background: var(--td-selection);\n  color: var(--td-badge-ink);\n  font-size: 11px;\n}\n\n.dsh-td-ws-filter-chip > span {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-td-ws-filter-chip button {\n  white-space: nowrap;\n  flex-shrink: 0;\n  padding: 1px 6px;\n  border: 1px solid var(--td-badge-border);\n  border-radius: 4px;\n  background: var(--td-card);\n  color: var(--td-badge-ink);\n  font-size: 10.5px;\n}\n\n.dsh-td-association-source {\n  grid-column: 1 / -1;\n  padding: 0 8px 5px;\n  color: var(--td-muted);\n  font-size: 11px;\n  overflow-wrap: anywhere;\n}\n\n.dsh-td-ws-scroll {\n  flex: 1;\n  min-height: 0;\n  overflow-x: hidden;\n  overflow-y: auto;\n  scrollbar-gutter: stable;\n  margin: 0 -2px;\n  padding: 2px 2px 14px;\n  scrollbar-width: thin;\n  scrollbar-color: var(--td-border-strong) transparent;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n@supports not (scrollbar-color: auto) {\n  .dsh-td-ws-scroll,\n  .dsh-td-ws-popover-list {\n    scrollbar-width: auto;\n  }\n\n  .dsh-td-ws-scroll::-webkit-scrollbar,\n  .dsh-td-ws-popover-list::-webkit-scrollbar {\n    width: 6px;\n    height: 6px;\n  }\n\n  .dsh-td-ws-scroll::-webkit-scrollbar-thumb,\n  .dsh-td-ws-popover-list::-webkit-scrollbar-thumb {\n    border-radius: 999px;\n    background: var(--td-border-strong);\n  }\n\n  .dsh-td-ws-scroll::-webkit-scrollbar-track,\n  .dsh-td-ws-popover-list::-webkit-scrollbar-track {\n    background: transparent;\n  }\n}\n\n.dsh-td-ws-tree {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.dsh-td-ws-group {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.dsh-td-ws-group.is-ungrouped {\n  margin-top: 4px;\n  padding-top: 6px;\n  border-top: 1px solid var(--td-line);\n}\n\n.dsh-td-ws-group-head {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) auto;\n  align-items: center;\n  gap: 2px;\n  min-height: 30px;\n  border-radius: 6px;\n}\n\n.dsh-td-ws-group-head:hover {\n  background: var(--td-hover);\n}\n\n.dsh-td-ws-group-head.is-current .dsh-td-ws-group-toggle > svg {\n  color: var(--td-accent);\n}\n\n.dsh-td-ws-group-toggle {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  min-height: 28px;\n  min-block-size: 28px;\n  padding: 3px 6px 3px 4px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--td-ink);\n  font-size: 12.5px;\n  font-weight: 600;\n  text-align: left;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-group.is-ungrouped .dsh-td-ws-group-toggle {\n  color: var(--td-muted);\n}\n\n.dsh-td-ws-group-toggle > svg {\n  flex: none;\n  color: var(--td-muted);\n}\n\n.dsh-td-ws-group-toggle[aria-expanded="true"] .dsh-td-ws-section-chevron {\n  transform: rotate(90deg);\n}\n\n.dsh-td-ws-group-title {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-td-ws-group-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  padding-right: 2px;\n}\n\n.dsh-td-ws-group-action {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 26px;\n  height: 26px;\n  padding: 0;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: var(--td-muted);\n  cursor: pointer;\n  opacity: 0;\n  transition: opacity 140ms cubic-bezier(0.2, 0, 0, 1), background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-group-head:hover .dsh-td-ws-group-action,\n.dsh-td-ws-group-head:focus-within .dsh-td-ws-group-action,\n.dsh-td-ws-group-action:focus-visible,\n.dsh-td-ws-group-action[aria-expanded="true"] {\n  opacity: 1;\n}\n\n@media (hover: none) {\n  .dsh-td-ws-group-action {\n    opacity: 1;\n  }\n}\n\n.dsh-td-ws-group-action:hover,\n.dsh-td-ws-group-action[aria-expanded="true"] {\n  background: var(--td-card);\n  color: var(--td-ink);\n}\n\n.dsh-td-ws-group-body {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  margin-left: 9px;\n  padding-left: 8px;\n  border-left: 1px solid var(--td-line);\n}\n\n.dsh-td-ws-subgroup {\n  display: flex;\n  flex-direction: column;\n  gap: 1px;\n}\n\n.dsh-td-ws-subgroup-label {\n  padding: 4px 6px 2px;\n  color: var(--td-faint);\n  font-size: 10.5px;\n  font-weight: 600;\n  letter-spacing: 0.04em;\n}\n\n.dsh-td-ws-menu-header {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 2px 4px 4px;\n}\n\n.dsh-td-ws-menu-back {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 24px !important;\n  min-height: 24px !important;\n  padding: 0 !important;\n  flex: none;\n  border-radius: 5px;\n  color: var(--td-muted);\n}\n\n.dsh-td-ws-menu-title {\n  flex: 1;\n  min-width: 0;\n  color: var(--td-muted);\n  font-size: 11.5px;\n  font-weight: 600;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-td-ws-move-option {\n  gap: 7px;\n}\n\n.dsh-td-ws-move-label {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-td-ws-section {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-height: 30px;\n  padding: 0;\n  color: var(--td-muted);\n  font-size: 11px;\n  font-weight: 600;\n  letter-spacing: 0.03em;\n}\n\n.dsh-td-ws-section-toggle {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  min-height: 28px;\n  min-block-size: 28px;\n  padding: 4px 6px 4px 4px;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  letter-spacing: inherit;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-section-toggle:hover {\n  background: var(--td-hover);\n  color: var(--td-ink);\n}\n\n.dsh-td-ws-section-chevron {\n  display: inline-flex;\n  transition: transform 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-section-toggle[aria-expanded="true"] .dsh-td-ws-section-chevron {\n  transform: rotate(90deg);\n}\n\n.dsh-td-ws-section .dsh-td-ws-section-add {\n  margin-left: auto;\n  display: inline-flex;\n  align-items: center;\n  gap: 3px;\n  min-height: 26px;\n  padding: 2px 7px;\n  border: 1px solid var(--td-line);\n  border-radius: 6px;\n  background: var(--td-card);\n  color: var(--td-muted);\n  font-size: 11.5px;\n  font-weight: 500;\n  letter-spacing: 0;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-section .dsh-td-ws-section-add:hover {\n  background: var(--td-selection);\n  border-color: var(--td-badge-border);\n  color: var(--td-badge-ink);\n}\n\n.dsh-td-ws-item {\n  position: relative;\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) 28px;\n  align-items: center;\n  gap: 2px;\n  margin-bottom: 2px;\n  border-radius: 7px;\n  border: 1px solid transparent;\n}\n\n.dsh-td-ws-item:has(.is-active) {\n  background: var(--td-selection);\n  border-color: var(--td-badge-border);\n}\n\n.dsh-td-ws-row {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-height: 36px;\n  min-width: 0;\n  padding: 7px 8px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  text-align: left;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-row > svg {\n  flex: none;\n  color: var(--td-muted);\n}\n\n.dsh-td-ws-row:hover {\n  background: var(--td-hover);\n}\n\n/* The active row carries weight and aria-current as well as a fill, so the state\n   survives a dark palette and a colour-blind reader. */\n.dsh-td-ws-row.is-active {\n  font-weight: 600;\n  color: var(--td-accent);\n}\n\n.dsh-td-ws-row.is-active > svg {\n  color: inherit;\n}\n\n.dsh-td-ws-default-tag {\n  flex: none;\n  padding: 1px 6px;\n  border-radius: 999px;\n  background: var(--td-badge-bg);\n  color: var(--td-badge-ink);\n  border: 1px solid var(--td-badge-border);\n  font-size: 10.5px;\n  font-weight: 600;\n  line-height: 1.4;\n}\n\n.dsh-td-ws-unbound-tag {\n  flex: none;\n  padding: 0 5px;\n  border-radius: 4px;\n  background: var(--td-hover);\n  color: var(--td-muted);\n  border: 1px solid var(--td-line);\n  font-size: 10px;\n  font-weight: 500;\n  line-height: 1.6;\n}\n\n.dsh-td-ws-linked-tag {\n  flex: none;\n  padding: 0 5px;\n  border-radius: 4px;\n  background: var(--td-card);\n  color: var(--td-muted);\n  border: 1px solid var(--td-line);\n  font-size: 10px;\n  font-weight: 500;\n  line-height: 1.6;\n}\n\n.dsh-td-ws-activity-badge {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 0 5px;\n  border-radius: 999px;\n  font-size: 10px;\n  font-weight: 600;\n  line-height: 1.6;\n  white-space: nowrap;\n}\n\n.dsh-td-ws-activity-badge.is-running {\n  background: var(--td-badge-bg);\n  color: var(--td-badge-ink);\n  border: 1px solid var(--td-badge-border);\n}\n\n.dsh-td-ws-activity-badge.is-approval {\n  background: var(--td-card);\n  color: var(--td-warn);\n  border: 1px solid var(--td-warn);\n}\n\n.dsh-td-ws-activity-dot {\n  width: 5px;\n  height: 5px;\n  border-radius: 50%;\n  background: currentColor;\n  animation: dsh-td-activity-pulse 1.6s ease-in-out infinite;\n}\n\n@keyframes dsh-td-activity-pulse {\n  0%, 100% { opacity: 1; }\n  50% { opacity: 0.35; }\n}\n\n.dsh-td-ws-dot {\n  flex: none;\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: var(--td-border-strong);\n}\n\n.dsh-td-ws-row.is-active .dsh-td-ws-dot {\n  background: var(--td-accent);\n}\n\n.dsh-td-ws-label {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  overflow-wrap: anywhere;\n  display: -webkit-box;\n  -webkit-line-clamp: 2;\n  -webkit-box-orient: vertical;\n  line-height: 1.45;\n}\n\n.dsh-td-ws-row[data-td-session-untitled="true"] .dsh-td-ws-label {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n  overflow: hidden;\n}\n\n.dsh-td-ws-session-title {\n  display: block;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  line-height: 1.4;\n}\n\n.dsh-td-ws-session-meta {\n  display: block;\n  margin-top: 1px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  color: var(--td-muted);\n  font-size: 11px;\n  font-weight: 400;\n  line-height: 1.35;\n  font-variant-numeric: tabular-nums;\n}\n\n.dsh-td-ws-badge {\n  flex: none;\n  padding: 0 5px;\n  border: 1px solid var(--td-line);\n  border-radius: 999px;\n  color: var(--td-faint);\n  font-size: 10px;\n  line-height: 15px;\n}\n\n.dsh-td-ws-menu-status {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 4px 8px 5px;\n  color: var(--td-muted);\n  font-size: 11px;\n  line-height: 1.4;\n}\n\n.dsh-td-ws-more {\n  width: 28px;\n  height: 30px;\n  padding: 0;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: var(--td-muted);\n  font: inherit;\n  line-height: 1;\n  cursor: pointer;\n  opacity: 0;\n  transition: opacity 140ms cubic-bezier(0.2, 0, 0, 1), background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-item:hover .dsh-td-ws-more,\n.dsh-td-ws-item:focus-within .dsh-td-ws-more,\n.dsh-td-ws-more:focus-visible,\n.dsh-td-ws-more[aria-expanded="true"] {\n  opacity: 1;\n}\n\n@media (hover: none) {\n  .dsh-td-ws-more {\n    opacity: 1;\n  }\n}\n\n.dsh-td-ws-more:hover,\n.dsh-td-ws-more[aria-expanded="true"] {\n  background: var(--td-hover);\n  color: var(--td-ink);\n}\n\n.dsh-td-ws-menu {\n  min-width: 176px;\n  max-width: min(260px, calc(100vw - 16px));\n  padding: 4px;\n}\n\n.dsh-td-ws-menu button {\n  display: flex;\n  align-items: center;\n  width: 100%;\n  min-height: 30px;\n  padding: 5px 8px;\n  border: 0;\n  border-radius: var(--dsw-radius-xs, 5px);\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  font-size: 12.5px;\n  text-align: left;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-menu button:hover:not(:disabled) {\n  background: var(--td-hover);\n}\n\n.dsh-td-ws-menu button.is-danger {\n  color: var(--td-danger);\n}\n\n.dsh-td-ws-menu button.is-danger:hover:not(:disabled) {\n  background: var(--td-danger-tint);\n}\n\n.dsh-td-ws-menu button:disabled {\n  opacity: 0.5;\n  cursor: default;\n}\n\n.dsh-td-ws-sep {\n  border: 0;\n  height: 1px;\n  margin: 4px 2px;\n  background: var(--td-line);\n}\n\n.dsh-td-ws-note {\n  grid-column: 1 / -1;\n  padding: 6px 8px;\n  color: var(--td-muted);\n  font-size: 12px;\n  line-height: 1.5;\n  word-break: break-word;\n}\n\n.dsh-td-ws-note.is-error {\n  color: var(--td-danger);\n}\n\n.dsh-td-ws-note.is-toast {\n  padding: 3px 8px;\n  font-size: 11px;\n  line-height: 1.4;\n}\n\n.dsh-td-ws-load-more {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  width: 100%;\n  min-height: 28px;\n  min-block-size: 28px;\n  margin-top: 2px;\n  padding: 4px 8px;\n  border: 1px dashed var(--td-line);\n  border-radius: 6px;\n  background: transparent;\n  color: var(--td-muted);\n  font-size: 11.5px;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-load-more:hover {\n  background: var(--td-hover);\n  border-color: var(--td-border-strong);\n  color: var(--td-ink);\n}\n\n.dsh-td-ws-search-degraded {\n  padding: 4px 8px;\n  color: var(--td-faint);\n  font-size: 11px;\n  line-height: 1.4;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.dsh-td-ws-empty {\n  padding: 10px 8px;\n  color: var(--td-muted);\n  font-size: 12px;\n}\n\n.dsh-td-ws-empty-card {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin: 4px 0 6px;\n  padding: 10px;\n  border: 1px solid var(--td-line);\n  border-radius: 7px;\n  background: var(--td-card);\n}\n\n.dsh-td-ws-empty-text {\n  color: var(--td-muted);\n  font-size: 12px;\n  line-height: 1.45;\n}\n\n.dsh-td-ws-empty-cta {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  width: 100%;\n  min-height: 32px;\n  padding: 0 10px;\n  border: 1px solid var(--td-badge-border);\n  border-radius: 6px;\n  background: var(--td-selection);\n  color: var(--td-badge-ink);\n  font-size: 12px;\n  font-weight: 500;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-ws-empty-cta:hover {\n  background: var(--td-return-hover);\n  border-color: var(--td-accent);\n}\n\n.dsh-td-ws-rename {\n  min-width: 0;\n  width: 100%;\n  height: 34px;\n  padding: 0 6px;\n  border: 1px solid var(--td-accent);\n  border-radius: 6px;\n  background: var(--td-card);\n  color: inherit;\n  font: inherit;\n}\n\n.dsh-td-canvas-rename-form {\n  grid-column: 1 / -1;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n  padding: 4px;\n}\n\n.dsh-td-canvas-rename-actions {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.dsh-td-canvas-rename-actions button {\n  min-height: 30px;\n  padding: 4px 10px;\n  border: 1px solid var(--td-line);\n  border-radius: 5px;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  cursor: pointer;\n}\n\n.dsh-td-canvas-rename-actions button:first-child {\n  border-color: var(--td-accent);\n  color: var(--td-accent);\n}\n\n.dsh-td-canvas-rename-form small {\n  font-size: 11px;\n  line-height: 1.5;\n  color: var(--td-muted);\n}\n\n.dsh-td-canvas-rename-form [role="alert"] {\n  color: var(--td-danger);\n}\n\n.dsh-td-ws-watermark {\n  padding: 8px 8px 2px;\n  color: var(--td-faint);\n  font-size: 10.5px;\n  font-weight: 600;\n  letter-spacing: 0.04em;\n}\n\n.dsh-td-ws-hit {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  width: 100%;\n  padding: 5px 8px;\n  border: 0;\n  border-radius: var(--dsw-radius-sm, 7px);\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  text-align: left;\n  cursor: pointer;\n}\n\n.dsh-td-ws-hit:hover {\n  background: var(--td-hover);\n}\n\n.dsh-td-ws-hit-title {\n  font-size: 11.5px;\n}\n\n.dsh-td-ws-hit-snippet {\n  color: var(--td-faint);\n  font-size: 10.5px;\n  line-height: 1.5;\n  display: -webkit-box;\n  -webkit-line-clamp: 2;\n  -webkit-box-orient: vertical;\n  overflow: hidden;\n}\n\n.dsh-td-ws-rail {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  width: 36px;\n  height: 36px;\n  margin: 6px auto;\n  border: 0;\n  border-radius: 8px;\n  background: transparent;\n  color: inherit;\n  cursor: pointer;\n}\n\n.dsh-td-ws-rail:hover {\n  background: var(--td-hover);\n}\n\n/* Native <dialog>.showModal() boundary confirmations (replaces legacy unmodal .dsh-td-ws-dialog) */\ndialog.dsh-td-confirm-dialog {\n  width: min(420px, calc(100vw - 32px));\n  max-height: calc(100vh - 32px);\n  overflow-y: auto;\n  box-sizing: border-box;\n  margin: auto;\n  padding: 20px 22px;\n  border: 1px solid var(--td-line);\n  border-radius: 12px;\n  background: var(--td-card);\n  color: var(--td-ink);\n  box-shadow: var(--td-shadow);\n  font: 13px/1.55 "Geist", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif;\n}\n\ndialog.dsh-td-confirm-dialog[open] {\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\ndialog.dsh-td-confirm-dialog:modal {\n  overscroll-behavior: contain;\n}\n\ndialog.dsh-td-confirm-dialog::backdrop {\n  overflow: hidden;\n  overscroll-behavior: contain;\n  background: rgba(24, 24, 27, 0.34);\n  backdrop-filter: blur(2px);\n}\n\n[data-ds-dark-theme] dialog.dsh-td-confirm-dialog::backdrop {\n  background: rgba(0, 0, 0, 0.58);\n}\n\n[data-phytory-theme="precision-dark"] dialog.dsh-td-confirm-dialog::backdrop {\n  background: rgba(4, 8, 14, 0.62);\n}\n\n[data-phytory-theme="command-dark"] dialog.dsh-td-confirm-dialog::backdrop {\n  background: rgba(2, 6, 14, 0.68);\n}\n\ndialog.dsh-td-confirm-dialog * {\n  box-sizing: border-box;\n}\n\ndialog.dsh-td-confirm-dialog :is(button, input):focus-visible {\n  outline: 2px solid var(--td-accent);\n  outline-offset: 2px;\n}\n\n.dsh-td-confirm-title {\n  margin: 0;\n  font-size: 16px;\n  font-weight: 600;\n  line-height: 1.35;\n  letter-spacing: -0.015em;\n  color: var(--td-ink);\n}\n\n.dsh-td-confirm-body {\n  margin: 0;\n  color: var(--td-muted);\n  font-size: 13px;\n  line-height: 1.55;\n  word-break: break-word;\n}\n\n.dsh-td-confirm-list {\n  margin: 0;\n  padding: 8px 12px 8px 26px;\n  border: 1px solid var(--td-line);\n  border-radius: 6px;\n  background: var(--td-surface);\n  color: var(--td-muted);\n  font-size: 12px;\n  line-height: 1.55;\n}\n\n.dsh-td-confirm-actions {\n  display: flex;\n  flex-wrap: wrap;\n  justify-content: flex-end;\n  gap: 8px;\n  margin-top: 6px;\n}\n\n.dsh-td-confirm-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-height: 34px;\n  padding: 0 14px;\n  border: 1px solid var(--td-border-strong);\n  border-radius: 6px;\n  background: var(--td-card);\n  color: var(--td-ink);\n  font-family: inherit;\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-confirm-btn:hover {\n  background: var(--td-hover);\n}\n\n.dsh-td-confirm-btn.is-primary {\n  border-color: var(--td-accent);\n  background: var(--td-accent);\n  color: var(--td-on-accent);\n}\n\n.dsh-td-confirm-btn.is-primary:hover {\n  border-color: var(--td-accent-hover);\n  background: var(--td-accent-hover);\n}\n\n.dsh-td-confirm-btn.is-danger {\n  border-color: var(--td-danger-bg);\n  background: var(--td-danger-bg);\n  color: var(--td-on-danger);\n}\n\n.dsh-td-confirm-btn.is-danger:hover {\n  border-color: var(--td-danger);\n  background: var(--td-danger);\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dsh-td-chevron,\n  .dsh-td-sidebar-brand-btn,\n  .dsh-td-sidebar-icon,\n  .dsh-td-sidebar-return,\n  .dsh-td-ws-trigger,\n  .dsh-td-ws-trigger-chevron,\n  .dsh-td-ws-create-cta,\n  .dsh-td-ws-empty-cta,\n  .dsh-td-ws-section-toggle,\n  .dsh-td-ws-section-chevron,\n  .dsh-td-ws-section .dsh-td-ws-section-add,\n  .dsh-td-ws-menu button,\n  .dsh-td-ws-more,\n  .dsh-td-ws-load-more,\n  .dsh-td-ws-search-clear,\n  .dsh-td-confirm-btn,\n  .dsh-td-ws-row {\n    transition: none !important;\n  }\n  .dsh-td-ws-activity-dot {\n    animation: none !important;\n  }\n}\n\n/* === Section 3: Welcome Notice Dialog === */\ndialog.dsh-td-welcome-dialog {\n  width: min(580px, calc(100vw - 40px));\n  max-height: calc(100vh - 40px);\n  overflow-y: auto;\n  box-sizing: border-box;\n  margin: auto;\n  padding: 28px;\n  border-radius: 16px;\n  border: 1px solid var(--dsw-alias-border-l2, #e5e2dc);\n  background: var(--dsw-alias-bg-elevated, #ffffff);\n  color: var(--dsw-alias-label-primary, #1f1f24);\n  box-shadow: 0 24px 64px rgba(15, 23, 42, 0.22);\n  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;\n}\n\ndialog.dsh-td-welcome-dialog::backdrop {\n  background: rgba(15, 23, 42, 0.42);\n  backdrop-filter: blur(3px);\n}\n\n.dsh-td-welcome-head {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n}\n\n.dsh-td-welcome-head img {\n  border-radius: 9px;\n  flex: 0 0 auto;\n}\n\n.dsh-td-welcome-title {\n  margin: 0;\n  font-size: 20px;\n  font-weight: 600;\n  line-height: 28px;\n  color: var(--dsw-alias-label-primary, #1f1f24);\n  outline: none;\n}\n\n.dsh-td-welcome-copy {\n  margin-top: 18px;\n  font-size: 14px;\n  line-height: 24px;\n  color: var(--dsw-alias-label-secondary, #52525b);\n}\n\n.dsh-td-welcome-copy p {\n  margin: 0;\n}\n\n.dsh-td-welcome-copy p + p {\n  margin-top: 12px;\n}\n\n.dsh-td-welcome-error {\n  margin: 14px 0 0;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-state-error-primary, #dc2626);\n}\n\n.dsh-td-welcome-actions {\n  display: flex;\n  justify-content: flex-end;\n  margin-top: 24px;\n}\n\n.dsh-td-welcome-primary {\n  min-width: 120px;\n  height: 38px;\n  padding: 0 20px;\n  border: 0;\n  border-radius: 10px;\n  background: #1f5e4b;\n  color: #ffffff;\n  font-size: 14px;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color 140ms ease, opacity 140ms ease;\n}\n\n.dsh-td-welcome-primary:hover:not(:disabled) {\n  background: #17493a;\n}\n\n.dsh-td-welcome-primary:disabled {\n  opacity: 0.6;\n  cursor: default;\n}\n\n@media (max-width: 560px) {\n  dialog.dsh-td-welcome-dialog {\n    padding: 22px;\n  }\n\n  .dsh-td-welcome-primary {\n    width: 100%;\n  }\n}\n\n/* === Section 4: ADR-0014 Model Connection Launcher, Menu & Dialog === */\n.dsh-td-mc-launcher {\n  position: relative;\n  width: 100%;\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-cta {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  gap: 8px;\n  width: 100%;\n  min-height: 36px;\n  padding: 0 12px;\n  border: 0;\n  border-radius: 6px;\n  background: var(--td-accent, #1f5e4b);\n  color: var(--td-on-accent, #ffffff);\n  font-size: 13px;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-cta:hover {\n  background: var(--td-accent-hover, #17493a);\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-cta.is-rail {\n  width: 36px;\n  height: 36px;\n  padding: 0;\n  margin: 0 auto;\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-status-btn {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  width: 100%;\n  min-height: 36px;\n  padding: 0 10px;\n  border: 1px solid var(--td-border-strong, #cbc8bc);\n  border-radius: 6px;\n  background: var(--td-card, #ffffff);\n  color: var(--td-ink, #18181b);\n  font-size: 12.5px;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-status-btn:hover {\n  background: var(--td-hover, #f2f1ec);\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-status-btn.is-rail {\n  width: 36px;\n  height: 36px;\n  padding: 0;\n  justify-content: center;\n  margin: 0 auto;\n  position: relative;\n}\n\n.dsh-td-mc-status-main {\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  min-width: 0;\n  flex: 1;\n}\n\n.dsh-td-mc-status-label {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-td-mc-dot {\n  width: 7px;\n  height: 7px;\n  border-radius: 50%;\n  background: var(--td-accent, #1f6e50);\n  flex: none;\n}\n\n.dsh-td-mc-launcher button.dsh-td-mc-status-btn.is-rail .dsh-td-mc-dot {\n  position: absolute;\n  top: 6px;\n  right: 6px;\n  width: 6px;\n  height: 6px;\n}\n\n.dsh-td-mc-micro {\n  flex: none;\n  padding: 1px 5px;\n  border-radius: 4px;\n  background: var(--td-badge-bg, #eef5f2);\n  color: var(--td-badge-ink, #17493a);\n  font: 600 10px/14px "Geist Mono", "SF Mono", ui-monospace, Menlo, monospace;\n}\n\n/* Shared viewport-aware floating popover surface (portaled outside sidebar clipping columns;\n * theme --td-* tokens are shared via Section 2 blocks above) */\n.dsh-td-floating-popover {\n  position: fixed;\n  inset: auto;\n  margin: 0;\n  z-index: 1000;\n  box-sizing: border-box;\n  overflow: auto;\n  color: var(--td-ink);\n  background: var(--td-card);\n  border: 1px solid var(--td-line);\n  border-radius: 8px;\n  box-shadow: var(--td-shadow);\n  font: 13px/1.5 "Geist", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif;\n}\n\n[data-ds-dark-theme].dsh-td-floating-popover,\n[data-ds-dark-theme] .dsh-td-floating-popover,\n[data-phytory-theme="precision-dark"].dsh-td-floating-popover,\n[data-phytory-theme="precision-dark"] .dsh-td-floating-popover,\n[data-phytory-theme="command-dark"].dsh-td-floating-popover,\n[data-phytory-theme="command-dark"] .dsh-td-floating-popover {\n  color-scheme: dark;\n}\n\n.dsh-td-floating-popover * {\n  box-sizing: border-box;\n}\n\n.dsh-td-floating-popover button,\n.dsh-td-floating-popover input {\n  font: inherit;\n}\n\n.dsh-td-floating-popover button {\n  color: inherit;\n  cursor: pointer;\n}\n\n.dsh-td-floating-popover :is(button, input, summary):focus-visible {\n  outline: 2px solid var(--td-accent);\n  outline-offset: 2px;\n}\n\n.dsh-td-mc-menu {\n  min-width: 224px;\n  max-width: min(280px, calc(100vw - 16px));\n  padding: 4px;\n}\n\n.dsh-td-mc-menu-head {\n  padding: 6px 8px;\n  border-bottom: 1px solid var(--td-line, #e4e2da);\n  margin-bottom: 4px;\n  color: var(--td-faint, #71717a);\n  font: 600 11px/16px "Geist Mono", "SF Mono", ui-monospace, Menlo, monospace;\n}\n\n.dsh-td-mc-menu button.dsh-td-mc-menu-item {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  width: 100%;\n  min-height: 32px;\n  padding: 6px 8px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: inherit;\n  font-size: 12.5px;\n  text-align: left;\n  cursor: pointer;\n  transition: background-color 140ms ease;\n}\n\n.dsh-td-mc-menu button.dsh-td-mc-menu-item:hover {\n  background: var(--td-hover, #f2f1ec);\n}\n\n.dsh-td-mc-menu-left {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.dsh-td-mc-menu-sep {\n  height: 1px;\n  margin: 4px 2px;\n  background: var(--td-line, #e4e2da);\n}\n\n.dsh-td-mc-pill {\n  flex: none;\n  padding: 1px 6px;\n  border-radius: 4px;\n  font-size: 11px;\n  font-weight: 500;\n  background: var(--td-hover, #f2f1ec);\n  color: var(--td-faint, #71717a);\n}\n\n.dsh-td-mc-pill.is-ok {\n  background: var(--td-badge-bg, #eef5f2);\n  color: var(--td-badge-ink, #17493a);\n}\n\n.dsh-td-mc-shortcut {\n  color: var(--td-faint, #71717a);\n  font: 500 11px/1 "Geist Mono", "SF Mono", ui-monospace, Menlo, monospace;\n}\n\ndialog.dsh-td-mc-dialog {\n  --mc-bg: #ffffff;\n  --mc-paper: #f6f5f0;\n  --mc-wash: #f2f1ec;\n  --mc-control: #ffffff;\n  --mc-control-hover: #f2f1ec;\n  --mc-line: #e4e2da;\n  --mc-line-strong: #cbc8bc;\n  --mc-ink: #18181b;\n  --mc-ink-muted: #52525b;\n  --mc-ink-faint: #71717a;\n  --mc-accent: #1f5e4b;\n  --mc-accent-hover: #17493a;\n  --mc-on-accent: #ffffff;\n  --mc-accent-tint: #eef5f2;\n  --mc-accent-line: #c6ddd4;\n  --mc-accent-text: #17493a;\n  --mc-ok: #1f6e50;\n  --mc-danger: #a62626;\n  --mc-danger-bg: #a62626;\n  --mc-on-danger: #ffffff;\n  --mc-danger-tint: #fdf2f2;\n  --mc-danger-line: #e5b4b4;\n  --mc-danger-text: #7f1d1d;\n  --mc-danger-outline-bg: #ffffff;\n  --mc-danger-outline-hover: #fdf2f2;\n  --mc-track: #e9e7e0;\n  color-scheme: light;\n  width: min(504px, calc(100vw - 32px));\n  max-height: calc(100vh - 32px);\n  overflow-y: auto;\n  box-sizing: border-box;\n  margin: auto;\n  padding: 24px;\n  border-radius: 12px;\n  border: 1px solid var(--mc-line);\n  background: var(--mc-bg);\n  color: var(--mc-ink);\n  box-shadow: 0 24px 64px rgba(24, 24, 27, 0.18);\n  font: 13px/1.55 "Geist", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif;\n}\n\ndialog.dsh-td-mc-dialog::backdrop {\n  background: rgba(24, 24, 27, 0.30);\n  backdrop-filter: blur(2px);\n}\n\ndialog.dsh-td-mc-dialog * {\n  box-sizing: border-box;\n}\n\ndialog.dsh-td-mc-dialog :is(button, input, select):focus-visible {\n  outline: 2px solid var(--mc-accent);\n  outline-offset: 2px;\n}\n\n.dsh-td-mc-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n.dsh-td-mc-head-brand {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n}\n\n.dsh-td-mc-head-brand img {\n  border-radius: 6px;\n  flex: none;\n}\n\n.dsh-td-mc-title {\n  margin: 0;\n  font-size: 18px;\n  font-weight: 600;\n  line-height: 24px;\n  letter-spacing: -0.015em;\n  outline: none;\n  color: var(--mc-ink);\n}\n\n.dsh-td-mc-sub {\n  margin: 6px 0 0;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--mc-ink-muted);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-close {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--mc-ink-faint);\n  cursor: pointer;\n  flex: none;\n  transition: background-color 140ms ease;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-close:hover {\n  background: var(--mc-wash);\n  color: var(--mc-ink);\n}\n\n.dsh-td-mc-tabs {\n  display: grid;\n  grid-template-columns: 1fr 1fr;\n  gap: 4px;\n  margin: 18px 0 16px;\n  padding: 4px;\n  border-radius: 8px;\n  border: 1px solid var(--mc-line);\n  background: var(--mc-wash);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-tab {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  height: 32px;\n  padding: 0 10px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--mc-ink-muted);\n  font-family: inherit;\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  transition: background-color 140ms ease;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-tab:hover {\n  color: var(--mc-ink);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-tab[aria-selected="true"] {\n  background: var(--mc-control);\n  color: var(--mc-ink);\n  font-weight: 600;\n  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.06);\n}\n\n.dsh-td-mc-tab-badge {\n  padding: 1px 5px;\n  border-radius: 4px;\n  border: 1px solid var(--mc-accent-line);\n  background: var(--mc-accent-tint);\n  color: var(--mc-accent-text);\n  font-size: 10.5px;\n  font-weight: 600;\n}\n\n.dsh-td-mc-field {\n  margin-bottom: 14px;\n}\n\n.dsh-td-mc-field-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-bottom: 6px;\n}\n\n.dsh-td-mc-label {\n  display: block;\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--mc-ink);\n}\n\n.dsh-td-mc-stored {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  font-size: 11.5px;\n  font-weight: 500;\n  color: var(--mc-ok);\n}\n\n.dsh-td-mc-input-wrap {\n  position: relative;\n  display: flex;\n  align-items: center;\n}\n\n.dsh-td-mc-input,\n.dsh-td-mc-select {\n  width: 100%;\n  height: 36px;\n  padding: 0 11px;\n  border: 1px solid var(--mc-line-strong);\n  border-radius: 6px;\n  background: var(--mc-control);\n  color: var(--mc-ink);\n  font: 400 13px/20px "Geist Mono", "SF Mono", ui-monospace, Menlo, monospace;\n  font-variant-numeric: tabular-nums;\n}\n\n.dsh-td-mc-select {\n  font-family: inherit;\n}\n\n.dsh-td-mc-input.has-eye {\n  padding-right: 36px;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-eye {\n  position: absolute;\n  right: 4px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: var(--mc-ink-faint);\n  cursor: pointer;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-eye:hover {\n  color: var(--mc-ink);\n  background: var(--mc-wash);\n}\n\n.dsh-td-mc-help {\n  display: flex;\n  align-items: flex-start;\n  gap: 6px;\n  margin: 6px 0 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--mc-ink-muted);\n}\n\n.dsh-td-mc-help svg {\n  margin-top: 2px;\n  flex: none;\n  color: var(--mc-ink-faint);\n}\n\n.dsh-td-mc-adv {\n  margin-bottom: 14px;\n  border: 1px solid var(--mc-line);\n  border-radius: 6px;\n  background: var(--mc-paper);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-adv-toggle {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  width: 100%;\n  padding: 9px 11px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: inherit;\n  font-size: 12.5px;\n  font-weight: 600;\n  text-align: left;\n  cursor: pointer;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-adv-toggle:hover {\n  background: var(--mc-wash);\n}\n\n.dsh-td-mc-adv-left {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.dsh-td-mc-adv-chevron {\n  transition: transform 140ms ease;\n  color: var(--mc-ink-muted);\n}\n\n.dsh-td-mc-adv-chevron.is-open {\n  transform: rotate(90deg);\n}\n\n.dsh-td-mc-adv-summary {\n  font: 500 11.5px/16px "Geist Mono", "SF Mono", ui-monospace, Menlo, monospace;\n  color: var(--mc-ink-muted);\n}\n\n.dsh-td-mc-adv-body {\n  padding: 11px;\n  border-top: 1px solid var(--mc-line);\n  background: var(--mc-control);\n  border-radius: 0 0 6px 6px;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n.dsh-td-mc-adv-label {\n  display: block;\n  margin-bottom: 4px;\n  font-size: 12px;\n  font-weight: 500;\n  color: var(--mc-ink-muted);\n}\n\n.dsh-td-mc-note {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  margin-bottom: 14px;\n  padding: 10px 12px;\n  border-radius: 6px;\n  border: 1px solid var(--mc-line);\n  background: var(--mc-paper);\n  color: var(--mc-ink-muted);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dsh-td-mc-note.is-ok {\n  border-color: var(--mc-accent-line);\n  background: var(--mc-accent-tint);\n  color: var(--mc-accent-text);\n}\n\n.dsh-td-mc-note-left {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n}\n\n.dsh-td-mc-alert {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  margin-bottom: 14px;\n  padding: 10px 12px;\n  border-radius: 6px;\n  border: 1px solid var(--mc-danger-line);\n  background: var(--mc-danger-tint);\n  color: var(--mc-danger-text);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dsh-td-mc-confirm {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  margin-bottom: 14px;\n  padding: 10px 12px;\n  border-radius: 6px;\n  border: 1px solid var(--mc-danger-line);\n  background: var(--mc-danger-tint);\n  color: var(--mc-danger-text);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dsh-td-mc-progress {\n  margin-bottom: 14px;\n}\n\n.dsh-td-mc-progress-text {\n  font-size: 12px;\n  color: var(--mc-ink-muted);\n  margin-bottom: 6px;\n}\n\n.dsh-td-mc-progress-track {\n  height: 3px;\n  width: 100%;\n  border-radius: 999px;\n  background: var(--mc-track);\n  overflow: hidden;\n}\n\n.dsh-td-mc-progress-bar {\n  height: 100%;\n  width: 42%;\n  border-radius: 999px;\n  background: var(--mc-accent);\n  animation: dshTdMcSlide 1.3s cubic-bezier(0.2, 0, 0, 1) infinite;\n}\n\n@keyframes dshTdMcSlide {\n  0% {\n    transform: translateX(-100%);\n  }\n  100% {\n    transform: translateX(260%);\n  }\n}\n\n.dsh-td-mc-card {\n  padding: 12px 14px;\n  border: 1px solid var(--mc-line);\n  border-radius: 8px;\n  background: var(--mc-paper);\n  margin-bottom: 14px;\n}\n\n.dsh-td-mc-card-title {\n  font-size: 13px;\n  font-weight: 600;\n  margin: 0 0 4px;\n  color: var(--mc-ink);\n}\n\n.dsh-td-mc-card-copy {\n  font-size: 12px;\n  line-height: 19px;\n  color: var(--mc-ink-muted);\n  margin: 0;\n}\n\n.dsh-td-mc-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 12px 14px;\n  border: 1px solid var(--mc-line);\n  border-radius: 8px;\n  background: var(--mc-control);\n  margin-bottom: 14px;\n}\n\n.dsh-td-mc-link-row {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin-top: 10px;\n}\n\n.dsh-td-mc-link-row .dsh-td-mc-input {\n  height: 32px;\n  font-size: 11.5px;\n  background: var(--mc-control);\n  color: var(--mc-ink);\n  border-color: var(--mc-line-strong);\n}\n\n.dsh-td-mc-foot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  margin-top: 18px;\n  padding-top: 4px;\n}\n\n.dsh-td-mc-foot-left,\n.dsh-td-mc-foot-right {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  min-height: 36px;\n  padding: 0 14px;\n  border: 1px solid var(--mc-line-strong);\n  border-radius: 6px;\n  background: var(--mc-control);\n  color: var(--mc-ink);\n  font-size: 13px;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color 140ms ease, border-color 140ms ease;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn:hover:not(:disabled) {\n  background: var(--mc-control-hover);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn:disabled {\n  opacity: 0.55;\n  cursor: default;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-sm {\n  min-height: 30px;\n  padding: 0 10px;\n  font-size: 12px;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-primary {\n  border-color: var(--mc-accent);\n  background: var(--mc-accent);\n  color: var(--mc-on-accent);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-primary:hover:not(:disabled) {\n  border-color: var(--mc-accent-hover);\n  background: var(--mc-accent-hover);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-danger {\n  border-color: var(--mc-danger-bg);\n  background: var(--mc-danger-bg);\n  color: var(--mc-on-danger);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-danger-outline {\n  border-color: var(--mc-danger-line);\n  background: var(--mc-danger-outline-bg);\n  color: var(--mc-danger);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-danger-outline:hover:not(:disabled) {\n  border-color: var(--mc-danger);\n  background: var(--mc-danger-outline-hover);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-ghost {\n  padding: 6px 4px;\n  border: 0;\n  background: transparent;\n  color: var(--mc-ink-muted);\n  font-size: 13px;\n  font-weight: 500;\n  cursor: pointer;\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-ghost:hover {\n  color: var(--mc-ink);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-ghost.is-danger {\n  color: var(--mc-danger);\n}\n\ndialog.dsh-td-mc-dialog button.dsh-td-mc-ghost.is-danger:hover {\n  text-decoration: underline;\n}\n\n/* Dark theme modal token overrides MUST stay AFTER base rules in CSS cascade. */\n[data-ds-dark-theme] dialog.dsh-td-mc-dialog {\n  --mc-bg: #202024;\n  --mc-paper: #18181b;\n  --mc-wash: #27272a;\n  --mc-control: #18181b;\n  --mc-control-hover: #27272a;\n  --mc-line: #2e2e32;\n  --mc-line-strong: #46464c;\n  --mc-ink: #f4f4f5;\n  --mc-ink-muted: #a1a1aa;\n  --mc-ink-faint: #a1a1aa;\n  --mc-accent: #22c58b;\n  --mc-accent-hover: #38d69d;\n  --mc-on-accent: #04150f;\n  --mc-accent-tint: #122a24;\n  --mc-accent-line: #1f4f41;\n  --mc-accent-text: #38d69d;\n  --mc-ok: #22c58b;\n  --mc-danger: #ef6b6b;\n  --mc-danger-bg: #dc2626;\n  --mc-on-danger: #ffffff;\n  --mc-danger-tint: #2b1518;\n  --mc-danger-line: #5c262c;\n  --mc-danger-text: #fca5a5;\n  --mc-danger-outline-bg: #2b1518;\n  --mc-danger-outline-hover: #3a1c20;\n  --mc-track: #2e2e32;\n  color-scheme: dark;\n  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48);\n}\n\n[data-ds-dark-theme] dialog.dsh-td-mc-dialog::backdrop {\n  background: rgba(0, 0, 0, 0.58);\n}\n\n[data-phytory-theme="precision-dark"] dialog.dsh-td-mc-dialog {\n  --mc-bg: #101720;\n  --mc-paper: #0a0f14;\n  --mc-wash: #16202c;\n  --mc-control: #16202c;\n  --mc-control-hover: #1e2b3b;\n  --mc-line: #233142;\n  --mc-line-strong: #33475e;\n  --mc-ink: #eef4f8;\n  --mc-ink-muted: #9fb0c3;\n  --mc-ink-faint: #73879c;\n  --mc-accent: #22c58b;\n  --mc-accent-hover: #38d69d;\n  --mc-on-accent: #04150f;\n  --mc-accent-tint: #122a24;\n  --mc-accent-line: #1f4f41;\n  --mc-accent-text: #38d69d;\n  --mc-ok: #22c58b;\n  --mc-danger: #ef6b6b;\n  --mc-danger-bg: #dc2626;\n  --mc-on-danger: #ffffff;\n  --mc-danger-tint: #2b1518;\n  --mc-danger-line: #5c262c;\n  --mc-danger-text: #fca5a5;\n  --mc-danger-outline-bg: #2b1518;\n  --mc-danger-outline-hover: #3a1c20;\n  --mc-track: #233142;\n  color-scheme: dark;\n  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);\n}\n\n[data-phytory-theme="precision-dark"] dialog.dsh-td-mc-dialog::backdrop {\n  background: rgba(4, 8, 14, 0.62);\n}\n\n[data-phytory-theme="command-dark"] dialog.dsh-td-mc-dialog {\n  --mc-bg: #091527;\n  --mc-paper: #050c17;\n  --mc-wash: #0f2038;\n  --mc-control: #0f2038;\n  --mc-control-hover: #162b4a;\n  --mc-line: #1b3252;\n  --mc-line-strong: #2a4a73;\n  --mc-ink: #f1f6fb;\n  --mc-ink-muted: #9eb4cc;\n  --mc-ink-faint: #718aa8;\n  --mc-accent: #2ee68a;\n  --mc-accent-hover: #56f0a2;\n  --mc-on-accent: #03160f;\n  --mc-accent-tint: #0c2b26;\n  --mc-accent-line: #1d5e4b;\n  --mc-accent-text: #56f0a2;\n  --mc-ok: #2ee68a;\n  --mc-danger: #f87171;\n  --mc-danger-bg: #dc2626;\n  --mc-on-danger: #ffffff;\n  --mc-danger-tint: #2e1419;\n  --mc-danger-line: #632630;\n  --mc-danger-text: #fca5a5;\n  --mc-danger-outline-bg: #2e1419;\n  --mc-danger-outline-hover: #3f1b22;\n  --mc-track: #1b3252;\n  color-scheme: dark;\n  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);\n}\n\n[data-phytory-theme="command-dark"] dialog.dsh-td-mc-dialog::backdrop {\n  background: rgba(2, 6, 14, 0.68);\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dsh-td-mc-cta,\n  .dsh-td-mc-status-btn,\n  .dsh-td-mc-menu-item,\n  .dsh-td-mc-close,\n  .dsh-td-mc-tab,\n  .dsh-td-mc-adv-chevron,\n  .dsh-td-mc-btn {\n    transition: none !important;\n  }\n\n  .dsh-td-mc-progress-bar {\n    animation: none !important;\n    width: 100%;\n    transform: none;\n    opacity: 0.5;\n  }\n}\n\n/* === Stage Fullscreen View (ADR-0039): zero-width hide outer left sidebar (no 56px rail) === */\nhtml[data-phytory-stage-fullscreen="on"] div[style*="grid-template-columns"]:has(.dsh-td-sidebar) {\n  grid-template-columns: 0px minmax(0, 1fr) 0px !important;\n}\n\nhtml[data-phytory-stage-fullscreen="on"] div[style*="grid-template-columns"]:has(.dsh-td-sidebar) > div:has(.dsh-td-sidebar),\nhtml[data-phytory-stage-fullscreen="on"] .dsh-td-sidebar,\nhtml[data-phytory-stage-fullscreen="on"] [data-sidebar-mask] {\n  display: none !important;\n  width: 0 !important;\n  min-width: 0 !important;\n}\n\nhtml[data-phytory-stage-fullscreen="on"] .dsh-td-native-workbench {\n  padding-top: 0 !important;\n}\n';

  // dsh/client-src/floating-popover.mjs
  var DEFAULT_POPOVER_OFFSET = 6;
  var DEFAULT_POPOVER_MARGIN = 8;
  var VALID_SIDES = /* @__PURE__ */ new Set(["top", "bottom", "left", "right"]);
  var VALID_ALIGNS = /* @__PURE__ */ new Set(["start", "end"]);
  function clamp(value, min, max) {
    if (max < min) return min;
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }
  function parsePlacement(raw) {
    const text = typeof raw === "string" ? raw.trim() : "";
    const [rawSide, rawAlign] = text.split("-");
    const side = VALID_SIDES.has(rawSide) ? rawSide : "bottom";
    const align = VALID_ALIGNS.has(rawAlign) ? rawAlign : "start";
    return { side, align };
  }
  function normalizeRect(rect) {
    const left = Number.isFinite(rect?.left) ? rect.left : 0;
    const top = Number.isFinite(rect?.top) ? rect.top : 0;
    const width = Number.isFinite(rect?.width) ? rect.width : Number.isFinite(rect?.right) ? Math.max(0, rect.right - left) : 0;
    const height = Number.isFinite(rect?.height) ? rect.height : Number.isFinite(rect?.bottom) ? Math.max(0, rect.bottom - top) : 0;
    const right = Number.isFinite(rect?.right) ? rect.right : left + width;
    const bottom = Number.isFinite(rect?.bottom) ? rect.bottom : top + height;
    return { left, top, right, bottom, width, height };
  }
  function computeFloatingPopoverPosition({
    anchorRect,
    menuSize,
    viewport,
    placement = "bottom-start",
    offset = DEFAULT_POPOVER_OFFSET,
    margin = DEFAULT_POPOVER_MARGIN
  } = {}) {
    const anchor = normalizeRect(anchorRect);
    const menuW = Number.isFinite(menuSize?.width) && menuSize.width > 0 ? menuSize.width : 224;
    const menuH = Number.isFinite(menuSize?.height) && menuSize.height > 0 ? menuSize.height : 160;
    const vw = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 1280;
    const vh = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 800;
    const gap = Number.isFinite(offset) ? offset : DEFAULT_POPOVER_OFFSET;
    const pad = Number.isFinite(margin) ? margin : DEFAULT_POPOVER_MARGIN;
    const parsed = parsePlacement(placement);
    let side = parsed.side;
    const align = parsed.align;
    let flipped = false;
    if (side === "bottom") {
      const bottomSpace = vh - pad - anchor.bottom - gap;
      const topSpace = anchor.top - pad - gap;
      if (bottomSpace < menuH && (topSpace >= menuH || topSpace > bottomSpace)) {
        side = "top";
        flipped = true;
      }
    } else if (side === "top") {
      const topSpace = anchor.top - pad - gap;
      const bottomSpace = vh - pad - anchor.bottom - gap;
      if (topSpace < menuH && (bottomSpace >= menuH || bottomSpace > topSpace)) {
        side = "bottom";
        flipped = true;
      }
    } else if (side === "right") {
      const rightSpace = vw - pad - anchor.right - gap;
      const leftSpace = anchor.left - pad - gap;
      if (rightSpace < menuW && (leftSpace >= menuW || leftSpace > rightSpace)) {
        side = "left";
        flipped = true;
      }
    } else if (side === "left") {
      const leftSpace = anchor.left - pad - gap;
      const rightSpace = vw - pad - anchor.right - gap;
      if (leftSpace < menuW && (rightSpace >= menuW || rightSpace > leftSpace)) {
        side = "right";
        flipped = true;
      }
    }
    let rawLeft = pad;
    let rawTop = pad;
    if (side === "bottom" || side === "top") {
      rawTop = side === "bottom" ? anchor.bottom + gap : anchor.top - gap - menuH;
      rawLeft = align === "end" ? anchor.right - menuW : anchor.left;
    } else {
      rawLeft = side === "right" ? anchor.right + gap : anchor.left - gap - menuW;
      rawTop = align === "end" ? anchor.bottom - menuH : anchor.top;
    }
    const maxWidth = Math.max(120, Math.floor(vw - pad * 2));
    const maxHeight = Math.max(120, Math.floor(vh - pad * 2));
    const effectiveW = Math.min(menuW, maxWidth);
    const effectiveH = Math.min(menuH, maxHeight);
    const left = Math.round(clamp(rawLeft, pad, vw - pad - effectiveW));
    const top = Math.round(clamp(rawTop, pad, vh - pad - effectiveH));
    return {
      top,
      left,
      placement: `${side}-${align}`,
      flipped,
      maxWidth,
      maxHeight
    };
  }
  function readHostThemeAttributes(doc) {
    const rawBody = doc?.body?.getAttribute?.("data-phytory-theme");
    const rawHtml = doc?.documentElement?.getAttribute?.("data-phytory-theme");
    const raw = rawBody || rawHtml || "archival-light";
    const theme = raw === "precision-dark" || raw === "command-dark" || raw === "archival-light" ? raw : "archival-light";
    const hasDarkAttr = Boolean(
      doc?.body?.hasAttribute?.("data-ds-dark-theme") || doc?.documentElement?.hasAttribute?.("data-ds-dark-theme")
    );
    return {
      theme,
      isDark: theme !== "archival-light" || hasDarkAttr
    };
  }
  function supportsNativePopover(globalObj = globalThis) {
    try {
      const ctor = globalObj?.HTMLElement;
      return typeof ctor === "function" && Object.prototype.hasOwnProperty.call(ctor.prototype, "popover");
    } catch {
      return false;
    }
  }
  function elementContains(container, target) {
    if (!container || !target) return false;
    if (container === target) return true;
    if (typeof container.contains === "function") {
      try {
        return Boolean(container.contains(target));
      } catch {
        return false;
      }
    }
    return false;
  }
  function createFloatingPopover({
    React,
    ReactDOM = null,
    doc = null,
    win = null,
    requestAnimationFrameFn = null
  } = {}) {
    const h = React.createElement;
    const useIsoLayoutEffect = React.useLayoutEffect ?? React.useEffect;
    const nativePopoverSupported = supportsNativePopover(win ?? globalThis);
    const activeStack = [];
    const readViewport = () => ({
      width: typeof win?.innerWidth === "number" && win.innerWidth > 0 ? win.innerWidth : typeof doc?.documentElement?.clientWidth === "number" && doc.documentElement.clientWidth > 0 ? doc.documentElement.clientWidth : 1280,
      height: typeof win?.innerHeight === "number" && win.innerHeight > 0 ? win.innerHeight : typeof doc?.documentElement?.clientHeight === "number" && doc.documentElement.clientHeight > 0 ? doc.documentElement.clientHeight : 800
    });
    const FloatingPopover = ({
      open,
      anchorRef,
      onClose,
      placement = "bottom-start",
      offset = DEFAULT_POPOVER_OFFSET,
      margin = DEFAULT_POPOVER_MARGIN,
      matchAnchorWidth = false,
      minWidth = null,
      estimatedWidth = 224,
      estimatedHeight = 160,
      scrollBehavior = "reposition",
      closeOnTab = void 0,
      role = void 0,
      className = "",
      ariaLabel = void 0,
      ariaLabelledBy = void 0,
      portalContainer = void 0,
      style = void 0,
      children,
      ...rest
    }) => {
      const popoverRef = React.useRef(null);
      const onCloseRef = React.useRef(onClose);
      onCloseRef.current = onClose;
      const measureAndCompute = () => {
        const anchorEl = anchorRef?.current ?? null;
        const anchorRect = typeof anchorEl?.getBoundingClientRect === "function" ? anchorEl.getBoundingClientRect() : null;
        if (!anchorRect) return null;
        const popEl = popoverRef.current;
        const popRect = typeof popEl?.getBoundingClientRect === "function" ? popEl.getBoundingClientRect() : null;
        const resolvedMinWidth = Math.max(
          Number.isFinite(minWidth) ? minWidth : 0,
          matchAnchorWidth && Number.isFinite(anchorRect.width) ? Math.round(anchorRect.width) : 0
        );
        const measuredW = popRect && popRect.width > 0 ? popRect.width : typeof popEl?.offsetWidth === "number" && popEl.offsetWidth > 0 ? popEl.offsetWidth : Math.max(estimatedWidth, resolvedMinWidth);
        const measuredH = popRect && popRect.height > 0 ? popRect.height : typeof popEl?.offsetHeight === "number" && popEl.offsetHeight > 0 ? popEl.offsetHeight : estimatedHeight;
        const pos = computeFloatingPopoverPosition({
          anchorRect,
          menuSize: { width: measuredW, height: measuredH },
          viewport: readViewport(),
          placement,
          offset,
          margin
        });
        return { ...pos, anchorWidth: Math.round(anchorRect.width || 0), minWidth: resolvedMinWidth };
      };
      const [position, setPosition] = React.useState(null);
      const [themeAttrs, setThemeAttrs] = React.useState(() => readHostThemeAttributes(doc));
      useIsoLayoutEffect(() => {
        if (!open) return void 0;
        setThemeAttrs(readHostThemeAttributes(doc));
        const popEl = popoverRef.current;
        if (nativePopoverSupported && popEl && typeof popEl.showPopover === "function") {
          try {
            if (typeof popEl.matches !== "function" || !popEl.matches(":popover-open")) {
              popEl.showPopover();
            }
          } catch {
          }
        }
        const nextPos = measureAndCompute();
        if (nextPos) setPosition(nextPos);
        return () => {
          if (nativePopoverSupported && popEl && typeof popEl.hidePopover === "function") {
            try {
              if (typeof popEl.matches !== "function" || popEl.matches(":popover-open")) {
                popEl.hidePopover();
              }
            } catch {
            }
          }
        };
      }, [open, placement, offset, margin, matchAnchorWidth, minWidth, estimatedWidth, estimatedHeight]);
      React.useEffect(() => {
        if (!open) return void 0;
        let active = true;
        let dismissed = false;
        let rafId = null;
        const stackEntry = { popoverRef, anchorRef };
        activeStack.push(stackEntry);
        const shouldCloseOnTab = typeof closeOnTab === "boolean" ? closeOnTab : role === "menu";
        const isTopmost = () => activeStack[activeStack.length - 1] === stackEntry;
        const isInsideUpperPopover = (target) => {
          const idx = activeStack.indexOf(stackEntry);
          if (idx < 0) return false;
          for (let i = idx + 1; i < activeStack.length; i += 1) {
            const upper = activeStack[i];
            if (elementContains(upper.popoverRef.current, target) || elementContains(upper.anchorRef?.current, target)) {
              return true;
            }
          }
          return false;
        };
        const isInsideModalDialog = (target) => {
          if (!target || typeof target.closest !== "function") return false;
          try {
            return target.closest("dialog") !== null;
          } catch {
            return false;
          }
        };
        const hasOpenModalDialog = () => {
          try {
            return Boolean(doc?.querySelector?.("dialog[open]"));
          } catch {
            return false;
          }
        };
        const closeOnce = (reason) => {
          if (!active || dismissed) return;
          dismissed = true;
          onCloseRef.current?.(reason);
        };
        const scheduleReposition = () => {
          const apply = () => {
            rafId = null;
            if (!active || dismissed) return;
            const next = measureAndCompute();
            if (next) setPosition(next);
          };
          if (typeof requestAnimationFrameFn === "function") {
            if (rafId !== null) return;
            rafId = requestAnimationFrameFn(apply);
          } else {
            apply();
          }
        };
        const onPointerDown = (event) => {
          const target = event?.target ?? null;
          if (elementContains(popoverRef.current, target) || elementContains(anchorRef?.current, target) || isInsideUpperPopover(target) || isInsideModalDialog(target)) {
            return;
          }
          closeOnce("outside");
        };
        const onKeyDown = (event) => {
          if (!event) return;
          if (event.key === "Escape") {
            if (hasOpenModalDialog() || !isTopmost()) return;
            const target = event.target ?? null;
            const targetTag = String(target?.tagName ?? target?.tag ?? "").toUpperCase();
            if ((targetTag === "INPUT" || targetTag === "TEXTAREA") && elementContains(popoverRef.current, target)) {
              return;
            }
            event.preventDefault?.();
            event.stopPropagation?.();
            closeOnce("escape");
            anchorRef?.current?.focus?.();
            return;
          }
          if (event.key === "Tab") {
            if (shouldCloseOnTab && isTopmost()) {
              closeOnce("tab");
            }
            return;
          }
          if (role === "menu" && isTopmost() && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            const popEl = popoverRef.current;
            if (!popEl || typeof popEl.querySelectorAll !== "function") return;
            const items = [...popEl.querySelectorAll('[role="menuitem"], button')].filter((el) => !el.disabled && el.getAttribute?.("aria-disabled") !== "true");
            if (items.length === 0) return;
            event.preventDefault?.();
            const activeEl = doc?.activeElement ?? null;
            const currentIdx = items.indexOf(activeEl);
            let nextIdx = 0;
            if (event.key === "Home") nextIdx = 0;
            else if (event.key === "End") nextIdx = items.length - 1;
            else if (event.key === "ArrowDown") nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
            else if (event.key === "ArrowUp") nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
            items[nextIdx]?.focus?.();
          }
        };
        const onResize = () => {
          if (!active || dismissed) return;
          setThemeAttrs(readHostThemeAttributes(doc));
          scheduleReposition();
        };
        const onScroll = (event) => {
          const target = event?.target ?? null;
          if (target && (elementContains(popoverRef.current, target) || isInsideUpperPopover(target))) return;
          if (scrollBehavior === "close") {
            closeOnce("scroll");
            return;
          }
          scheduleReposition();
        };
        doc?.addEventListener?.("pointerdown", onPointerDown, true);
        doc?.addEventListener?.("keydown", onKeyDown, true);
        win?.addEventListener?.("resize", onResize);
        const scrollHost = typeof win?.addEventListener === "function" ? win : doc;
        scrollHost?.addEventListener?.("scroll", onScroll, true);
        return () => {
          active = false;
          const idx = activeStack.indexOf(stackEntry);
          if (idx >= 0) activeStack.splice(idx, 1);
          doc?.removeEventListener?.("pointerdown", onPointerDown, true);
          doc?.removeEventListener?.("keydown", onKeyDown, true);
          win?.removeEventListener?.("resize", onResize);
          scrollHost?.removeEventListener?.("scroll", onScroll, true);
        };
      }, [open, role, closeOnTab, scrollBehavior, placement, offset, margin, matchAnchorWidth, minWidth, estimatedWidth, estimatedHeight]);
      if (!open) return null;
      const livePos = position ?? measureAndCompute();
      const liveTheme = doc ? readHostThemeAttributes(doc) : themeAttrs;
      const activeTheme = liveTheme.theme;
      const activeDark = liveTheme.isDark;
      const mergedStyle = {
        ...livePos ? {
          top: `${livePos.top}px`,
          left: `${livePos.left}px`,
          maxWidth: `${livePos.maxWidth}px`,
          maxHeight: `${livePos.maxHeight}px`,
          ...livePos.minWidth > 0 ? { minWidth: `${livePos.minWidth}px` } : {}
        } : {},
        ...style && typeof style === "object" ? style : {}
      };
      const popoverProps = {
        ...rest,
        ref: popoverRef,
        role,
        className: ["dsh-td-floating-popover", className].filter(Boolean).join(" "),
        style: mergedStyle,
        "aria-label": ariaLabel,
        "aria-labelledby": ariaLabelledBy,
        "data-td-floating-popover": "",
        "data-placement": livePos?.placement ?? placement,
        "data-phytory-theme": activeTheme,
        ...activeDark ? { "data-ds-dark-theme": "" } : {},
        ...nativePopoverSupported ? { popover: "manual" } : {}
      };
      const element = h("div", popoverProps, children);
      const targetContainer = portalContainer !== void 0 ? portalContainer : doc?.body && typeof doc.body.appendChild === "function" ? doc.body : null;
      if (targetContainer && typeof ReactDOM?.createPortal === "function") {
        return ReactDOM.createPortal(element, targetContainer);
      }
      return element;
    };
    return { FloatingPopover };
  }

  // ../packages/workbench-protocols/src/screen-ink-contract.mjs
  var SCREEN_INK_API_BASE_PATH = "/thoughtdag/api/screen-ink";
  var SCREEN_INK_ATTACHMENT_KIND = "screen-ink-snapshot";
  var SCREEN_INK_PRIMITIVE_KINDS = Object.freeze([
    "highlight_box",
    "circle",
    "arrow",
    "spotlight_dim",
    "short_label"
  ]);
  var SCREEN_INK_DRAW_TOOLS = Object.freeze(["pen", "rect", "arrow"]);
  var SCREEN_INK_SEMANTIC_COLORS = Object.freeze(["accent", "warn", "danger", "info", "ok"]);
  var SCREEN_INK_THEMES = Object.freeze(["archival-light", "precision-dark", "command-dark"]);
  var SCREEN_INK_MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
  var SCREEN_INK_OVERLAY_CHANNELS = Object.freeze({
    STATE_PUSH: "phytory:screen-ink-overlay:state",
    READY: "phytory:screen-ink-overlay:ready",
    CANCEL: "phytory:screen-ink-overlay:cancel",
    SUBMIT: "phytory:screen-ink-overlay:submit"
  });
  var SCREEN_INK_THEME_PALETTES = Object.freeze({
    "archival-light": Object.freeze({
      accent: "#1f6f54",
      warn: "#b4691e",
      danger: "#c23a3a",
      info: "#0369a1",
      ok: "#1f7a56",
      toolbarBg: "rgba(252, 251, 248, 0.96)",
      toolbarInk: "#18181b",
      toolbarMuted: "#52525b",
      toolbarBorder: "#d6d3cb",
      toolbarActiveBg: "#e4f2ec",
      toolbarActiveInk: "#15543e",
      badgeBg: "rgba(24, 24, 27, 0.90)",
      badgeInk: "#fafaf9",
      scrim: "rgba(24, 24, 27, 0.42)"
    }),
    "precision-dark": Object.freeze({
      accent: "#22c58b",
      warn: "#e5a93c",
      danger: "#ef6b6b",
      info: "#38bdf8",
      ok: "#22c58b",
      toolbarBg: "rgba(16, 23, 32, 0.95)",
      toolbarInk: "#eef4f8",
      toolbarMuted: "#9fb0c3",
      toolbarBorder: "#2d3f54",
      toolbarActiveBg: "#122a24",
      toolbarActiveInk: "#38d69d",
      badgeBg: "rgba(10, 15, 20, 0.92)",
      badgeInk: "#eef4f8",
      scrim: "rgba(5, 12, 23, 0.54)"
    }),
    "command-dark": Object.freeze({
      accent: "#2dd4bf",
      warn: "#f0b44c",
      danger: "#f27474",
      info: "#60a5fa",
      ok: "#34d399",
      toolbarBg: "rgba(17, 24, 22, 0.95)",
      toolbarInk: "#edf5f1",
      toolbarMuted: "#9cb2a9",
      toolbarBorder: "#2a3d36",
      toolbarActiveBg: "#12312a",
      toolbarActiveInk: "#5eead4",
      badgeBg: "rgba(11, 17, 15, 0.92)",
      badgeInk: "#edf5f1",
      scrim: "rgba(8, 14, 12, 0.56)"
    })
  });
  var PRIMITIVE_KIND_SET = new Set(SCREEN_INK_PRIMITIVE_KINDS);
  var DRAW_TOOL_SET = new Set(SCREEN_INK_DRAW_TOOLS);
  var SEMANTIC_COLOR_SET = new Set(SCREEN_INK_SEMANTIC_COLORS);
  var THEME_SET = new Set(SCREEN_INK_THEMES);
  var MAX_LABEL_CHARS = 120;
  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  function sanitizeShortText(value, maxChars = MAX_LABEL_CHARS) {
    if (typeof value !== "string") return "";
    return value.replace(/[\0\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxChars);
  }
  var MODIFIER_ALIASES = Object.freeze({
    commandorcontrol: "CommandOrControl",
    cmdorctrl: "CommandOrControl",
    command: "Command",
    cmd: "Command",
    meta: "Command",
    super: "Super",
    control: "Control",
    ctrl: "Control",
    alt: "Alt",
    option: "Alt",
    opt: "Alt",
    shift: "Shift"
  });
  var MODIFIER_ORDER = Object.freeze(["CommandOrControl", "Command", "Control", "Super", "Alt", "Shift"]);
  var SAFE_SNAPSHOT_ID_RE = /^[A-Za-z0-9._-]{1,96}$/;
  var METADATA_MARKER_PREFIX = "<!-- phytory:screen-ink-snapshot ";
  function extensionForMediaType(mediaType) {
    switch (String(mediaType || "").toLowerCase()) {
      case "image/jpeg":
      case "image/jpg":
        return "jpg";
      case "image/webp":
        return "webp";
      case "image/gif":
        return "gif";
      default:
        return "png";
    }
  }
  function buildScreenInkAttachmentFilename(snapshotId, mediaType = "image/png") {
    const safeId = typeof snapshotId === "string" && SAFE_SNAPSHOT_ID_RE.test(snapshotId.trim()) ? snapshotId.trim() : "snapshot";
    return `screen-ink-snapshot__${safeId}.${extensionForMediaType(mediaType)}`;
  }
  function buildScreenInkMetadataMarker(meta) {
    if (!isPlainObject(meta)) return "";
    const snapshotId = typeof meta.snapshotId === "string" && SAFE_SNAPSHOT_ID_RE.test(meta.snapshotId.trim()) ? meta.snapshotId.trim() : "";
    if (!snapshotId) return "";
    const apps = Array.isArray(meta.apps) ? [...new Set(meta.apps.filter((a) => typeof a === "string" && a.trim()).map((a) => sanitizeShortText(a, 64)))] : void 0;
    const payload = {
      snapshotId,
      ...typeof meta.source === "string" && meta.source.trim() ? { source: sanitizeShortText(meta.source, 64) } : {},
      ...apps && apps.length > 0 ? { apps } : {},
      ...typeof meta.capturedAt === "string" && meta.capturedAt.trim() ? { capturedAt: sanitizeShortText(meta.capturedAt, 48) } : {},
      ...typeof meta.strokeCount === "number" && Number.isFinite(meta.strokeCount) && meta.strokeCount >= 0 ? { strokeCount: Math.trunc(meta.strokeCount) } : {},
      ...typeof meta.keyframeId === "string" && SAFE_SNAPSHOT_ID_RE.test(meta.keyframeId.trim()) ? { keyframeId: meta.keyframeId.trim() } : {}
    };
    const encodedPayload = JSON.stringify(payload).replaceAll("-->", "--\\u003e");
    return `${METADATA_MARKER_PREFIX}${encodedPayload} -->`;
  }

  // dsh/client-src/sidebar-locale.mjs
  var WB_NS = "dsh-thoughtdag-workbench";
  var PHYTORY_THEME_KEY = "thoughtdag.workbench.theme";
  var PHYTORY_LOCALE_KEY = "thoughtdag.workbench.locale";
  var SIDEBAR_GROUP_EXPANSION_KEY = "thoughtdag.sidebar.group-expansion.v1";
  var DEFAULT_WORKSPACE_DIRECTORY = "default-workspace";
  var UNGROUPED_WORKSPACE_KEY = "";
  var TREE_WATERMARK_BASE = 5;
  var TREE_WATERMARK_AUTO_MAX = 50;
  var SIDEBAR_NOTE_DISMISS_MS = 3500;
  var WELCOME_NOTICE_SETTINGS_NS = "ui-settings-general";
  var WELCOME_NOTICE_ACK_FIELD = "welcomeNoticeVersion";
  var WELCOME_NOTICE_VERSION = "2026-09-28.1";
  var BRAND_DOC_TITLE = "Phytory 禾络";
  var REBRAND_NAME_ZH = "禾络（Phytory）";
  var REBRAND_NAME_EN = "Phytory";
  var UPSTREAM_GENERIC_PRESET_NAME = "dsh 通用模式";
  var BUILTIN_PRESET_ZH = Object.freeze({
    standard: Object.freeze({
      name: "标准模式",
      description: "处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。"
    }),
    ptc: Object.freeze({
      name: "PTC 模式",
      description: "包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。"
    }),
    minimal: Object.freeze({
      name: "极简模式",
      description: "Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。"
    }),
    cordis: Object.freeze({
      name: "创造模式",
      description: "用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。"
    })
  });
  var WORKBENCH_LOCALE_DICTS = Object.freeze({
    zh: Object.freeze({
      panel: "工作台",
      workspaces: "工作区",
      search: "搜索画布或会话",
      clearSearch: "清除搜索",
      navigation: "研究导航",
      expand: "展开侧边栏",
      collapse: "收起侧边栏",
      home: "返回工作台",
      tools: "工具与管理",
      manage: "工作区管理",
      manageShort: "管理",
      defaultBadge: "默认",
      defaultWorkspaceName: "默认工作区",
      ungroupedWorkspace: "未分组",
      addWorkspace: "添加工作区",
      addWorkspaceAria: "添加本地工作区",
      workspaceTreeAria: "工作区导航树",
      workspaceQuickNewCanvasAria: "在「{title}」新建画布",
      workspaceQuickNewSessionAria: "在「{title}」新建会话",
      workspaceAddedOk: "已添加工作区「{title}」。",
      workspaceAddFailed: "添加工作区失败：{error}",
      actionRenameWorkspace: "重命名工作区",
      actionMoveCanvasToWorkspace: "移动到其他工作区…",
      moveCanvasMenuHeading: "移动到工作区",
      moveCanvasBack: "返回",
      moveCanvasCurrentBadge: "当前",
      moveCanvasNoOtherWorkspaces: "暂无其他工作区",
      canvasMovedOk: "已移动到「{title}」。",
      canvasMoveFailed: "移动画布失败：{error}",
      showMoreItemsTemplate: "显示更多（剩余 {count} 条）",
      showLessItems: "收起",
      noTreeMatch: "没有匹配的画布或会话。",
      noWorkspacesEmpty: "尚未登记本地工作区。",
      createOrSelectWorkspace: "建立或选择本地工作区",
      noWorkspacesYet: "尚未登记本地工作区，点击下方按钮建立或选择。",
      closeNotice: "关闭提示",
      unboundBadge: "未绑定",
      unboundCanvases: "未绑定画布",
      noWorkspaceCanvases: "当前工作区还没有画布",
      createFirstCanvas: "新建第一张画布",
      canvasLinkedBadge: "关联画布",
      sessionActivityRunning: "运行中",
      sessionActivityApproval: "待审批",
      sessionActivityRunningAria: "该会话有运行中的任务",
      sessionActivityApprovalAria: "该会话有待审批确认的操作",
      objects: "研究对象",
      canvasTab: "画布",
      sessionTab: "会话记录",
      canvasSearch: "查找画布",
      sessionSearch: "搜索会话标题或内容",
      newCanvas: "新建画布",
      newSession: "新会话",
      newSessionAria: "新建会话",
      noCanvasMatch: "没有匹配的画布",
      saved: "已保存",
      openInHostSession: "打开原始会话",
      canvases: "画布",
      corpus: "默认画布",
      sessions: "会话",
      noCanvases: "还没有画布",
      noSessions: "没有可读会话",
      untitledSession: "未命名会话",
      titleSearchOnly: "当前仅按标题搜索",
      noTitleMatch: "标题没有匹配。",
      noTitleOrContentMatch: "标题与内容都没有匹配。",
      expandAll: "展开全部",
      collapseList: "收起",
      loadMoreSessionsTemplate: "显示更多（剩余 {count} 条）",
      timeBucketToday: "今天",
      timeBucketYesterday: "昨天",
      timeBucketEarlier: "更早",
      activityFallback: "任务",
      nativeWorkbenchLoadFailed: "工作台加载失败：{error}。确认 workbench/dist/workbench.mjs 已构建（cd workbench && npm run build）。",
      contentSearchUnavailable: "宿主没有会话内容搜索接口",
      contentSearchFailed: "会话内容搜索失败",
      contentSearchHeading: "会话内容",
      contentSearchHeadingCount: "会话内容 · {count}",
      contentSearchHeadingCountMore: "会话内容 · {count}（宿主仅返回前几条）",
      contentSearchErrorBanner: "内容搜索失败：{error}；这不代表没有匹配。",
      contentSearchLoading: "搜索会话内容…",
      contentSearchEmptyFilteredMore: "宿主返回的这批结果中没有关联会话；可换用更具体的关键词。",
      contentSearchEmpty: "会话内容没有匹配。",
      lifecycleArchivedCanvas: "已归档画布",
      lifecycleDeletedCanvas: "原画布已删除",
      lifecycleUnknownCanvas: "原画布不可确认",
      hostMissingMethod: "宿主没有 {name}",
      hostMissingSessionRename: "宿主没有会话重命名接口",
      renameFailed: "重命名失败",
      canvasBridgeUnavailable: "画布桥不可用",
      canvasBridgeNotReady: "画布桥尚不可用",
      operationIncomplete: "操作未完成；请查看工作台错误并重试。",
      sessionPinnedOk: "已置顶。",
      sessionUnpinnedOk: "已取消置顶。",
      sessionArchivedOk: "已归档；从“已归档”里可以取消归档。",
      sessionStoppedAndArchivedOk: "已中断 {count} 个任务并归档。",
      sessionUnarchivedOk: "已取消归档。",
      sessionForkedOk: "已分叉，并打开子会话。",
      sessionIdCopiedOk: "已复制会话 ID：{prefix}…",
      sessionIdCopyFailed: "复制失败；可手动选择会话 ID：{id}",
      sessionLinkedOk: "已关联到画布；原会话和历史保留，未导入回合。",
      sessionRenamedOk: "已重命名为「{title}」。",
      associationSourceReference: " · 引用",
      associationPendingStatus: " · 关联待修复；原会话保留，未重发。",
      associationRepairing: "修复中…",
      associationRepair: "修复关联",
      sessionActionsAria: "{label} 的操作",
      sessionMoreActionsAria: "{label} 的更多操作",
      actionUnarchive: "取消归档",
      actionPin: "置顶",
      actionUnpin: "取消置顶",
      actionRename: "重命名",
      actionFork: "分叉",
      actionLinkToCanvas: "关联到“{name}”",
      currentCanvasFallback: "当前画布",
      actionOpenEditableCanvasToLink: "打开可编辑画布后关联",
      actionArchive: "归档",
      actionCopySessionId: "复制会话 ID",
      renameSessionAria: "重命名会话",
      archivedBadge: "已归档",
      archivedSectionCount: "已归档 ({count})",
      pinnedSectionHeading: "置顶",
      filterChipCanvasOnly: "仅看画布：{label}",
      clearAction: "清除",
      associationsLoadFailed: "关联记录无法读取：{error}。",
      reloadAction: "重新读取",
      associationsLoading: "读取关联会话…",
      associationsEmpty: "此画布还没有关联会话。新研究执行会在这里出现；旧会话可在会话菜单中明确关联。",
      deletedCanvasSessionsRetained: "原画布已删除；会话保留。停止运行中的任务仍需单独操作。",
      sessionUnavailableInHost: "会话 {id} 未在宿主列表中，可能已不可用。",
      canvasCreateFailed: "新建画布失败：{error}",
      canvasNameEmptyError: "名称不能为空，请输入画布名称。",
      canvasCreatedOk: "画布已创建。",
      canvasRenamedOk: "画布名称已更新。",
      canvasRenameSaveFailed: "名称未保存：{error}",
      canvasTitleUnlockedOk: "已解锁自动命名，后续将随画布演进按需更新标题。",
      canvasTitleUnlockFailed: "解锁自动命名失败：{error}",
      canvasTitleRegeneratedOk: "已重新生成画布标题。",
      canvasTitleRegenerateNoContent: "当前画布尚无实质节点内容，保持当前标题。",
      canvasTitleRegenerateFailed: "重新生成画布标题失败：{error}",
      canvasArchivedOk: "已归档画布；从“已归档”里可以取消归档。",
      canvasUnarchivedOk: "已取消归档。",
      canvasArchiveFailed: "归档画布失败：{error}",
      canvasUnarchiveFailed: "取消归档画布失败：{error}",
      canvasDeletedOk: "已删除画布「{name}」；已保存的对话会话与本地工作区文件不受影响。",
      canvasDeleteFailed: "删除画布失败：{error}",
      canvasSwitchFailed: "切换画布失败：{error}",
      renameCanvasAria: "重命名画布",
      savingName: "保存中…",
      saveName: "保存名称",
      cancelRename: "取消命名",
      canvasCreatedKeepDefaultHint: "画布已创建；取消命名会保留默认名称。",
      canvasTitleLockedTooltip: "{name}（已锁定自动命名，双击重命名）",
      canvasMoreActionsAria: "{name} 的更多操作",
      canvasActionsAria: "{name} 的操作",
      canvasTitleLockedStatus: "标题已锁定 · 手动命名",
      actionCanvasSessions: "关联会话",
      actionRenameCanvas: "重命名画布",
      actionRegenerateTitle: "重新生成标题",
      actionUnlockTitle: "解锁自动命名",
      actionDeleteEllipsis: "删除…",
      archivedCanvasesCount: "已归档画布 ({count})",
      workspaceOpenFailed: "打开工作区失败：{error}",
      workspaceCreateNotReady: "当前工作台尚未就绪，暂时无法打开本地工作区创建窗口，请稍后重试。",
      workspaceCreateReadOnly: "当前处于只读或切换状态，暂时无法打开本地工作区创建窗口。",
      workspaceCreateFailed: "无法打开本地工作区创建窗口：{error}。请确认工作台已加载后重试。",
      workspaceRenamedOk: "工作区已重命名为「{title}」。",
      workspaceRenameFailed: "重命名工作区失败：{error}",
      workspaceRemovedOk: "已移除工作区登记；本地目录、文件、画布与历史会话均已保留，原条目已移入「未分组」。",
      workspaceRemoveFailed: "移除工作区失败：{error}",
      workspaceSetDefaultOk: "已将「{title}」设为默认工作区。",
      workspaceSetDefaultFailed: "设置默认工作区失败：{error}。请确认本地服务正常后重试。",
      renameWorkspaceAria: "重命名工作区",
      workspaceMoreActionsAria: "{title} 的更多操作",
      workspaceActionsAria: "{title} 的操作",
      workspaceIsDefault: "已是默认工作区",
      workspaceSetDefault: "设为默认工作区",
      workspaceRemoveMenu: "移除工作区登记…",
      confirmCancel: "取消",
      confirmArchiveSessionTitle: "归档运行中的会话？",
      confirmArchiveSessionBody: "「{title}」有 {count} 个任务正在运行，归档会先停止这些任务。",
      confirmArchiveSessionConfirm: "停止任务并归档",
      confirmRemoveWorkspaceTitle: "移除工作区登记？",
      confirmRemoveWorkspaceBody: "仅将「{title}」从工作区列表移除，不会删除本地目录、文件、画布或历史会话；原画布与会话将保留在底部「未分组」中。",
      confirmRemoveWorkspaceConfirm: "移除登记",
      confirmDeleteCanvasTitle: "删除画布？",
      confirmDeleteCanvasBody: "删除后，「{name}」中的节点与画布内容将无法恢复；底层已保存的对话会话与本地工作区文件不受影响。",
      confirmDeleteCanvasConfirm: "删除画布",
      welcomeTitle: "禾络（Phytory）预览版说明",
      welcomeBody: "禾络（Phytory）目前仍处于预览阶段，空间思维画布、本地工作区真源与科研技能编排仍在持续打磨中，欢迎反馈问题与改进建议。\n\n本应用采用本地优先架构：工作区文档、思维画布与模型密钥均保存在本机隔离目录或系统凭证保险库中。随着版本迭代，部分界面与能力仍会持续演进并逐步趋于稳定。",
      welcomeContinue: "继续",
      welcomeError: "暂时无法保存确认状态，请重试。",
      hbErrMissingSessionOrPreset: "缺少会话 ID 或目标 Agent preset",
      hbErrPresetSwitchUnsupported: "当前宿主不支持切换空白会话 preset",
      hbErrPresetSwitchFailed: "切换 Agent preset 失败",
      hbErrForkUnsupported: "当前宿主不支持原生会话分叉",
      hbErrMissingSessionId: "缺少会话 ID",
      hbErrCancelSessionFailed: "取消会话失败",
      hbErrCancelSessionUnsupported: "当前宿主会话不支持取消操作",
      hbErrStopGenerationFailed: "停止生成失败",
      hbErrStopGenerationUnsupported: "当前宿主不支持画布停止生成",
      hbErrObserverReleased: "执行观察已释放",
      hbErrPresetUnconfirmed: "无法确认目标 Agent preset（期望 {expected}）；问题未发送",
      hbErrModelSwitchFailed: "切换模型失败（{provider}/{modelId}）：{error}",
      hbErrUnknownError: "未知错误",
      hbErrNoAttachments: "画布引用资料统一通过 @path 引用发送，不支持文件上传或 base64 图片附件",
      hbErrResearchAdmitHttp: "研究任务未获执行接收：HTTP {status}",
      hbErrApprovalObserverReleased: "审批观察已释放",
      hbErrApprovalDecisionUnsupported: "不支持的审批决定",
      hbErrApprovalExpired: "该审批已失效；请重新读取宿主记录",
      hbErrQuestionObserverReleased: "提问观察已释放",
      hbErrQuestionAnswerExpired: "该提问已过期或已提交；请重新读取宿主记录",
      hbErrQuestionCancelExpired: "该提问已过期或已取消；请重新读取宿主记录",
      hbErrWorkspacesUnavailable: "工作区列表不可用",
      hbErrWorkspacePathRequired: "需要有效的工作区路径",
      hbErrWorkspaceCreateUnsupported: "当前宿主不支持创建工作区",
      hbErrWorkspaceCreateNoId: "工作区已创建，但宿主没有返回标识",
      mcTriggerConnect: "登录 / 接入模型",
      mcTriggerMagpie: "Magpie 已连接",
      mcTriggerDeepSeek: "DeepSeek 已登录",
      mcTriggerStatusLabel: "模型接入状态",
      mcMenuMagpie: "管理 Magpie 网关",
      mcMenuDeepSeek: "DeepSeek 账号",
      mcMenuDeepSeekLogin: "登录 DeepSeek 账号",
      mcMenuHostSettings: "宿主高级设置",
      mcBadgeConnected: "已连接",
      mcBadgeNotConnected: "未接入",
      mcBadgeSignedIn: "已登录",
      mcBadgeSignedOut: "未登录",
      mcBadgeDefault: "默认",
      mcTitle: "接入模型",
      mcTitleManage: "管理模型接入",
      mcSubtitle: "配置模型网关或登录账号即可在画布发起对话，密钥仅保存在本机凭证库。",
      mcTabMagpie: "Magpie 网关",
      mcTabDeepSeek: "DeepSeek 账号",
      mcClose: "关闭",
      mcApiUrlLabel: "API 地址",
      mcApiUrlPlaceholder: "http://127.0.0.1:3425/v1 或 https://api.example.com/v1",
      mcApiUrlHint: "支持本机 Magpie 网关或远端兼容接口地址",
      mcApiKeyLabel: "Magpie 密钥",
      mcApiKeyPlaceholder: "输入 Magpie API Key",
      mcApiKeyStoredPlaceholder: "留空保持当前已保存密钥不变",
      mcApiKeyStoredBadge: "已保存在本机凭证库",
      mcApiKeyHint: "密钥经只写通道存入本机加密凭证库，不落浏览器存储、不回读明文。",
      mcShowSecret: "显示密钥",
      mcHideSecret: "隐藏密钥",
      mcAdvancedTitle: "高级选项",
      mcProtocolLabel: "接口协议",
      mcProtoOpenAICompletions: "OpenAI 兼容（默认）",
      mcProtoOpenAIResponses: "OpenAI Responses",
      mcProtoAnthropic: "Anthropic Messages",
      mcProtoShortOpenAICompletions: "OpenAI 兼容",
      mcProtoShortOpenAIResponses: "OpenAI Responses",
      mcProtoShortAnthropic: "Anthropic Messages",
      mcAutoDiscoverShort: "自动拉取 /models",
      mcManualModelsLabel: "手动模型 ID 兜底（逗号或换行分隔，自动拉取失败或需限定模型时填写）",
      mcManualModelsPlaceholder: "例如：group/never-stuck, auto/glm-5.3",
      mcInfoNote: "连接后将自动拉取可用模型列表，并保留已有模型调优参数。",
      mcConnectedNote: "已同步模型列表，更新将按 ID 保留已有模型调优参数。",
      mcRefreshModels: "重新拉取",
      mcRefreshingModels: "拉取中…",
      mcConnectingNote: "正在连接 Magpie 网关并拉取可用模型…",
      mcLater: "稍后配置",
      mcCancel: "取消",
      mcConnectCta: "连接并拉取模型",
      mcSaveCta: "保存并同步模型",
      mcSavingCta: "连接中…",
      mcDisconnect: "断开并清除",
      mcDisconnectConfirm: "确认断开 Magpie 网关并移除对应凭证键？",
      mcDisconnectProceed: "确认移除",
      mcErrUrlRequired: "请输入有效的 http:// 或 https:// API 地址。",
      mcErrKeyRequired: "首次接入请输入 Magpie API 密钥。",
      mcErrKeyInvalid: "密钥格式无效：请勿包含空白字符、引号或 KEY=value 环境变量格式。",
      mcErrSettingsUnavailable: "当前宿主未提供模型接入服务，请确认宿主已就绪。",
      mcErrReadOnly: "当前部署配置为只读，无法保存模型网关配置。",
      mcErrDiscoverPrefix: "自动拉取 /models 失败：",
      mcErrDiscoverFallback: "可核对地址与密钥，或在「高级选项」中手动填入至少一个模型 ID 后保存。",
      mcErrDiscoverEmpty: "网关未返回任何模型，请在「高级选项」中手动填入至少一个模型 ID 后保存。",
      mcDsLoopbackTitle: "系统浏览器回环授权",
      mcDsLoopbackBody: "将调用系统默认浏览器前往 DeepSeek 授权页；回调地址限定在本机回环端口，授权令牌加密存入本机凭证库，与 Magpie 网关共存互不覆盖。",
      mcDsUnavailable: "当前宿主未启用 DeepSeek 账号登录服务。",
      mcDsStatusLabel: "账号状态",
      mcDsSignedInAs: "当前已登录：",
      mcDsSignedOutText: "尚未登录 DeepSeek 账号",
      mcDsStartCta: "前往浏览器登录 DeepSeek",
      mcDsRetryCta: "重新登录 DeepSeek",
      mcDsSignOutCta: "退出 DeepSeek 登录",
      mcDsWaitingTitle: "正在等待浏览器完成授权…",
      mcDsWaitingBody: "如系统浏览器未自动打开，可点击下方按钮或复制授权链接手动打开。",
      mcDsOpenLink: "打开登录页",
      mcDsCopyLink: "复制登录链接",
      mcDsCopiedLink: "已复制",
      mcDsCancelWait: "取消等待",
      mcDsErrExpired: "登录授权已超时，请重新发起登录。",
      mcDsErrNoResponse: "无法连接 DeepSeek 登录服务，请检查网络连接后重试。",
      mcDsErrGeneric: "DeepSeek 登录失败，请重试。",
      mcDsSignOutConfirm: "退出登录不会丢失本地画布与数据，随时可重新登录。确定退出？",
      mcDsSignOutRunning: "当前仍有使用该账号运行的任务，退出可能会中断运行中的任务。确定退出？",
      mcDsSignOutConfirmCta: "确认退出"
    }),
    en: Object.freeze({
      panel: "Workbench",
      workspaces: "Workspaces",
      search: "Search canvases or sessions",
      clearSearch: "Clear search",
      navigation: "Research navigation",
      expand: "Expand sidebar",
      collapse: "Collapse sidebar",
      home: "Back to workbench",
      tools: "Tools and management",
      manage: "Workspace management",
      manageShort: "Manage",
      defaultBadge: "Default",
      defaultWorkspaceName: "Default Workspace",
      ungroupedWorkspace: "Ungrouped",
      addWorkspace: "Add workspace",
      addWorkspaceAria: "Add local workspace",
      workspaceTreeAria: "Workspace navigation tree",
      workspaceQuickNewCanvasAria: 'New canvas in "{title}"',
      workspaceQuickNewSessionAria: 'New session in "{title}"',
      workspaceAddedOk: 'Added workspace "{title}".',
      workspaceAddFailed: "Failed to add workspace: {error}",
      actionRenameWorkspace: "Rename workspace",
      actionMoveCanvasToWorkspace: "Move to another workspace…",
      moveCanvasMenuHeading: "Move to workspace",
      moveCanvasBack: "Back",
      moveCanvasCurrentBadge: "Current",
      moveCanvasNoOtherWorkspaces: "No other workspaces",
      canvasMovedOk: 'Moved to "{title}".',
      canvasMoveFailed: "Failed to move canvas: {error}",
      showMoreItemsTemplate: "Show more ({count} remaining)",
      showLessItems: "Show less",
      noTreeMatch: "No matching canvases or sessions.",
      noWorkspacesEmpty: "No local workspaces registered yet.",
      createOrSelectWorkspace: "Create or select local workspace",
      noWorkspacesYet: "No local workspaces registered yet. Use the button below to add one.",
      closeNotice: "Dismiss notice",
      unboundBadge: "Unbound",
      unboundCanvases: "Unbound canvases",
      noWorkspaceCanvases: "No canvases in this workspace yet",
      createFirstCanvas: "Create first canvas",
      canvasLinkedBadge: "Canvas linked",
      sessionActivityRunning: "Running",
      sessionActivityApproval: "Approval",
      sessionActivityRunningAria: "This session has a running turn",
      sessionActivityApprovalAria: "This session is waiting for approval",
      objects: "Research objects",
      canvasTab: "Canvas",
      sessionTab: "Session records",
      canvasSearch: "Find a canvas",
      sessionSearch: "Search session titles or content",
      newCanvas: "New canvas",
      newSession: "New session",
      newSessionAria: "New session",
      noCanvasMatch: "No matching canvas",
      saved: "Saved",
      openInHostSession: "Open raw session",
      canvases: "Canvases",
      corpus: "Default canvas",
      sessions: "Sessions",
      noCanvases: "No canvases yet",
      noSessions: "No sessions",
      untitledSession: "Untitled session",
      titleSearchOnly: "Title search only",
      noTitleMatch: "No matching titles.",
      noTitleOrContentMatch: "No matching titles or content.",
      expandAll: "Show all",
      collapseList: "Show less",
      loadMoreSessionsTemplate: "Show more ({count} remaining)",
      timeBucketToday: "Today",
      timeBucketYesterday: "Yesterday",
      timeBucketEarlier: "Earlier",
      activityFallback: "Task",
      nativeWorkbenchLoadFailed: "Failed to load workbench: {error}. Verify workbench/dist/workbench.mjs is built (cd workbench && npm run build).",
      contentSearchUnavailable: "Host session content search API is unavailable",
      contentSearchFailed: "Session content search failed",
      contentSearchHeading: "Session content",
      contentSearchHeadingCount: "Session content · {count}",
      contentSearchHeadingCountMore: "Session content · {count} (host returned top results only)",
      contentSearchErrorBanner: "Content search failed: {error}. Matches may still exist.",
      contentSearchLoading: "Searching session content…",
      contentSearchEmptyFilteredMore: "No linked sessions in this result batch; try a more specific query.",
      contentSearchEmpty: "No matching session content.",
      lifecycleArchivedCanvas: "Archived canvas",
      lifecycleDeletedCanvas: "Original canvas deleted",
      lifecycleUnknownCanvas: "Original canvas unavailable",
      hostMissingMethod: "Host does not expose {name}",
      hostMissingSessionRename: "Host session rename API is unavailable",
      renameFailed: "Rename failed",
      canvasBridgeUnavailable: "Canvas bridge unavailable",
      canvasBridgeNotReady: "Canvas bridge not ready yet",
      operationIncomplete: "Operation did not complete; check workbench errors and retry.",
      sessionPinnedOk: "Pinned.",
      sessionUnpinnedOk: "Unpinned.",
      sessionArchivedOk: "Archived. You can unarchive it under Archived.",
      sessionStoppedAndArchivedOk: "Stopped {count} active task(s) and archived.",
      sessionUnarchivedOk: "Unarchived.",
      sessionForkedOk: "Forked and opened child session.",
      sessionIdCopiedOk: "Copied session ID: {prefix}…",
      sessionIdCopyFailed: "Copy failed; select session ID manually: {id}",
      sessionLinkedOk: "Linked to canvas. The original session and its history remain unchanged.",
      sessionRenamedOk: 'Renamed to "{title}".',
      associationSourceReference: " · Reference",
      associationPendingStatus: " · Link pending repair; original session preserved without resending.",
      associationRepairing: "Repairing…",
      associationRepair: "Repair link",
      sessionActionsAria: "Actions for {label}",
      sessionMoreActionsAria: "More actions for {label}",
      actionUnarchive: "Unarchive",
      actionPin: "Pin",
      actionUnpin: "Unpin",
      actionRename: "Rename",
      actionFork: "Fork",
      actionLinkToCanvas: 'Link to "{name}"',
      currentCanvasFallback: "current canvas",
      actionOpenEditableCanvasToLink: "Open an editable canvas to link",
      actionArchive: "Archive",
      actionCopySessionId: "Copy session ID",
      renameSessionAria: "Rename session",
      archivedBadge: "Archived",
      archivedSectionCount: "Archived ({count})",
      pinnedSectionHeading: "Pinned",
      filterChipCanvasOnly: "Canvas only: {label}",
      clearAction: "Clear",
      associationsLoadFailed: "Unable to load linked sessions: {error}.",
      reloadAction: "Retry",
      associationsLoading: "Loading linked sessions…",
      associationsEmpty: "No linked sessions for this canvas yet. New runs appear here automatically, or link existing sessions from the session menu.",
      deletedCanvasSessionsRetained: "Original canvas was deleted; sessions remain intact. Stop any running tasks separately.",
      sessionUnavailableInHost: "Session {id} is not in the host list and may no longer be available.",
      canvasCreateFailed: "Failed to create canvas: {error}",
      canvasNameEmptyError: "Name cannot be empty. Enter a canvas name.",
      canvasCreatedOk: "Canvas created.",
      canvasRenamedOk: "Canvas renamed.",
      canvasRenameSaveFailed: "Failed to save name: {error}",
      canvasTitleUnlockedOk: "Auto-naming unlocked; the title will update as the canvas evolves.",
      canvasTitleUnlockFailed: "Failed to unlock auto-naming: {error}",
      canvasTitleRegeneratedOk: "Canvas title regenerated.",
      canvasTitleRegenerateNoContent: "Not enough node content yet; keeping the current title.",
      canvasTitleRegenerateFailed: "Failed to regenerate canvas title: {error}",
      canvasArchivedOk: "Canvas archived. You can unarchive it under Archived canvases.",
      canvasUnarchivedOk: "Unarchived.",
      canvasArchiveFailed: "Failed to archive canvas: {error}",
      canvasUnarchiveFailed: "Failed to unarchive canvas: {error}",
      canvasDeletedOk: 'Deleted canvas "{name}". Saved conversation sessions and local workspace files are unaffected.',
      canvasDeleteFailed: "Failed to delete canvas: {error}",
      canvasSwitchFailed: "Failed to switch canvas: {error}",
      renameCanvasAria: "Rename canvas",
      savingName: "Saving…",
      saveName: "Save name",
      cancelRename: "Cancel",
      canvasCreatedKeepDefaultHint: "Canvas created; cancelling keeps the default name.",
      canvasTitleLockedTooltip: "{name} (auto-naming locked; double-click to rename)",
      canvasMoreActionsAria: "More actions for {name}",
      canvasActionsAria: "Actions for {name}",
      canvasTitleLockedStatus: "Title locked · Manual",
      actionCanvasSessions: "Linked sessions",
      actionRenameCanvas: "Rename canvas",
      actionRegenerateTitle: "Regenerate title",
      actionUnlockTitle: "Unlock auto-naming",
      actionDeleteEllipsis: "Delete…",
      archivedCanvasesCount: "Archived canvases ({count})",
      workspaceOpenFailed: "Failed to open workspace: {error}",
      workspaceCreateNotReady: "Workbench is not ready yet; unable to open workspace creation dialog. Please retry shortly.",
      workspaceCreateReadOnly: "Cannot open workspace creation dialog while read-only or switching.",
      workspaceCreateFailed: "Unable to open workspace creation dialog: {error}. Verify the workbench is loaded and retry.",
      workspaceRenamedOk: 'Workspace renamed to "{title}".',
      workspaceRenameFailed: "Failed to rename workspace: {error}",
      workspaceRemovedOk: "Workspace registration removed. Local folders, files, canvases, and sessions are preserved under Ungrouped.",
      workspaceRemoveFailed: "Failed to remove workspace: {error}",
      workspaceSetDefaultOk: 'Set "{title}" as the default workspace.',
      workspaceSetDefaultFailed: "Failed to set default workspace: {error}. Verify the local service is running and retry.",
      renameWorkspaceAria: "Rename workspace",
      workspaceMoreActionsAria: "More actions for {title}",
      workspaceActionsAria: "Actions for {title}",
      workspaceIsDefault: "Default workspace",
      workspaceSetDefault: "Set as default workspace",
      workspaceRemoveMenu: "Remove workspace registration…",
      confirmCancel: "Cancel",
      confirmArchiveSessionTitle: "Archive active session?",
      confirmArchiveSessionBody: '"{title}" has {count} active task(s) running. Archiving will stop those tasks first.',
      confirmArchiveSessionConfirm: "Stop tasks and archive",
      confirmRemoveWorkspaceTitle: "Remove workspace?",
      confirmRemoveWorkspaceBody: 'Removes "{title}" from your workspace list only. Local folders, files, canvases, and session history are preserved under Ungrouped.',
      confirmRemoveWorkspaceConfirm: "Remove workspace",
      confirmDeleteCanvasTitle: "Delete canvas?",
      confirmDeleteCanvasBody: 'Deleting "{name}" permanently removes its nodes and canvas layout. Saved conversation sessions and local workspace files are unaffected.',
      confirmDeleteCanvasConfirm: "Delete canvas",
      welcomeTitle: "Phytory Preview Notice",
      welcomeBody: "Phytory (禾络) is currently in preview. The spatial canvas, local workspace truth store, and research skill workflows are under active refinement, and feedback is welcome.\n\nPhytory is local-first: your workspaces, canvases, and model credentials remain on this machine in isolated directories or the OS credential vault. Features and interfaces will continue to evolve as releases stabilize.",
      welcomeContinue: "Continue",
      welcomeError: "Unable to save acknowledgement right now. Please try again.",
      hbErrMissingSessionOrPreset: "Missing session ID or target Agent preset",
      hbErrPresetSwitchUnsupported: "Host does not support switching preset on an empty session",
      hbErrPresetSwitchFailed: "Failed to switch Agent preset",
      hbErrForkUnsupported: "Host does not support native session forking",
      hbErrMissingSessionId: "Missing session ID",
      hbErrCancelSessionFailed: "Failed to cancel session",
      hbErrCancelSessionUnsupported: "Host session does not support cancellation",
      hbErrStopGenerationFailed: "Failed to stop generation",
      hbErrStopGenerationUnsupported: "Host does not support stopping canvas generation",
      hbErrObserverReleased: "Execution observer has been released",
      hbErrPresetUnconfirmed: "Unable to confirm target Agent preset (expected {expected}); prompt was not sent",
      hbErrModelSwitchFailed: "Failed to switch model ({provider}/{modelId}): {error}",
      hbErrUnknownError: "Unknown error",
      hbErrNoAttachments: "Canvas references use @path syntax; file uploads and base64 image attachments are not supported",
      hbErrResearchAdmitHttp: "Research task was not admitted for execution: HTTP {status}",
      hbErrApprovalObserverReleased: "Approval observer has been released",
      hbErrApprovalDecisionUnsupported: "Unsupported approval decision",
      hbErrApprovalExpired: "Approval is no longer valid; reload host state",
      hbErrQuestionObserverReleased: "Question observer has been released",
      hbErrQuestionAnswerExpired: "Question has expired or was already submitted; reload host state",
      hbErrQuestionCancelExpired: "Question has expired or was already cancelled; reload host state",
      hbErrWorkspacesUnavailable: "Workspace list is unavailable",
      hbErrWorkspacePathRequired: "A valid workspace path is required",
      hbErrWorkspaceCreateUnsupported: "Host does not support creating workspaces",
      hbErrWorkspaceCreateNoId: "Workspace was created, but the host did not return an ID",
      mcTriggerConnect: "Sign in / Connect model",
      mcTriggerMagpie: "Magpie connected",
      mcTriggerDeepSeek: "DeepSeek signed in",
      mcTriggerStatusLabel: "Model connection",
      mcMenuMagpie: "Manage Magpie gateway",
      mcMenuDeepSeek: "DeepSeek account",
      mcMenuDeepSeekLogin: "Sign in with DeepSeek",
      mcMenuHostSettings: "Host settings",
      mcBadgeConnected: "Connected",
      mcBadgeNotConnected: "Not set",
      mcBadgeSignedIn: "Signed in",
      mcBadgeSignedOut: "Signed out",
      mcBadgeDefault: "Default",
      mcTitle: "Connect Model",
      mcTitleManage: "Manage Model Connection",
      mcSubtitle: "Connect a model gateway or sign in to start canvas conversations. Secrets stay in the local vault.",
      mcTabMagpie: "Magpie Gateway",
      mcTabDeepSeek: "DeepSeek Account",
      mcClose: "Close",
      mcApiUrlLabel: "API Base URL",
      mcApiUrlPlaceholder: "http://127.0.0.1:3425/v1 or https://api.example.com/v1",
      mcApiUrlHint: "Supports local Magpie gateways and remote compatible endpoints",
      mcApiKeyLabel: "Magpie API Key",
      mcApiKeyPlaceholder: "Enter Magpie API Key",
      mcApiKeyStoredPlaceholder: "Leave blank to keep stored key",
      mcApiKeyStoredBadge: "Saved in local vault",
      mcApiKeyHint: "Stored write-only in the local encrypted vault; never saved to browser storage or read back.",
      mcShowSecret: "Show secret",
      mcHideSecret: "Hide secret",
      mcAdvancedTitle: "Advanced options",
      mcProtocolLabel: "Wire protocol",
      mcProtoOpenAICompletions: "OpenAI Compatible (default)",
      mcProtoOpenAIResponses: "OpenAI Responses",
      mcProtoAnthropic: "Anthropic Messages",
      mcProtoShortOpenAICompletions: "OpenAI Compatible",
      mcProtoShortOpenAIResponses: "OpenAI Responses",
      mcProtoShortAnthropic: "Anthropic Messages",
      mcAutoDiscoverShort: "Auto-fetch /models",
      mcManualModelsLabel: "Manual model IDs fallback (comma or newline separated)",
      mcManualModelsPlaceholder: "e.g. group/never-stuck, auto/glm-5.3",
      mcInfoNote: "Available models are fetched automatically while preserving existing per-model tuning.",
      mcConnectedNote: "Model list synced; updates merge by model ID to preserve existing overrides.",
      mcRefreshModels: "Refresh models",
      mcRefreshingModels: "Fetching…",
      mcConnectingNote: "Connecting to Magpie gateway and discovering models…",
      mcLater: "Configure later",
      mcCancel: "Cancel",
      mcConnectCta: "Connect & fetch models",
      mcSaveCta: "Save & sync models",
      mcSavingCta: "Connecting…",
      mcDisconnect: "Disconnect & clear",
      mcDisconnectConfirm: "Disconnect Magpie gateway and remove its stored credential?",
      mcDisconnectProceed: "Remove",
      mcErrUrlRequired: "Enter a valid http:// or https:// API base URL.",
      mcErrKeyRequired: "Enter a Magpie API key for initial setup.",
      mcErrKeyInvalid: "Invalid key format: avoid whitespace, quotes, or KEY=value syntax.",
      mcErrSettingsUnavailable: "Host settings service is unavailable.",
      mcErrReadOnly: "Host settings are read-only.",
      mcErrDiscoverPrefix: "Failed to fetch /models: ",
      mcErrDiscoverFallback: "Check the URL/key or enter at least one manual model ID under Advanced options.",
      mcErrDiscoverEmpty: "No models returned by endpoint. Enter at least one manual model ID under Advanced options.",
      mcDsLoopbackTitle: "System browser loopback OAuth",
      mcDsLoopbackBody: "Opens your system browser to sign in with DeepSeek. Callback is restricted to loopback and the grant is stored in the local vault alongside Magpie.",
      mcDsUnavailable: "DeepSeek account service is not enabled on this host.",
      mcDsStatusLabel: "Account status",
      mcDsSignedInAs: "Signed in as: ",
      mcDsSignedOutText: "Not signed in to DeepSeek",
      mcDsStartCta: "Sign in with DeepSeek in browser",
      mcDsRetryCta: "Retry DeepSeek sign-in",
      mcDsSignOutCta: "Sign out",
      mcDsWaitingTitle: "Waiting for browser authorization…",
      mcDsWaitingBody: "If your browser did not open automatically, open or copy the authorization link below.",
      mcDsOpenLink: "Open sign-in page",
      mcDsCopyLink: "Copy sign-in link",
      mcDsCopiedLink: "Copied",
      mcDsCancelWait: "Cancel",
      mcDsErrExpired: "Sign-in timed out. Please try again.",
      mcDsErrNoResponse: "Unable to reach DeepSeek sign-in service. Check your network and retry.",
      mcDsErrGeneric: "DeepSeek sign-in failed. Please retry.",
      mcDsSignOutConfirm: "Local canvases and data remain intact. Sign out of DeepSeek?",
      mcDsSignOutRunning: "Active tasks using this account may be interrupted. Sign out now?",
      mcDsSignOutConfirmCta: "Sign out"
    })
  });
  function workspaceDisplayTitle(title, localizedDefault = WORKBENCH_LOCALE_DICTS.zh.defaultWorkspaceName) {
    const raw = typeof title === "string" ? title.trim() : "";
    return raw === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : raw;
  }
  function normalizeHostWorkbenchLocale(value) {
    if (typeof value !== "string") return null;
    const normalized = value.trim().toLowerCase();
    if (!normalized) return null;
    if (normalized === "en" || normalized.startsWith("en-") || normalized.startsWith("en_")) return "en";
    if (normalized === "zh" || normalized.startsWith("zh-") || normalized.startsWith("zh_")) return "zh";
    return null;
  }
  function formatWorkbenchText(translate, key, params = {}) {
    let text = String((typeof translate === "function" ? translate(key) : tWorkbench(key)) ?? "");
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value ?? ""));
    }
    return text;
  }
  function tWorkbench(key, localeOrParams = "zh", params = null) {
    const locale = typeof localeOrParams === "string" ? localeOrParams.toLowerCase().startsWith("en") ? "en" : "zh" : "zh";
    const vars = typeof localeOrParams === "object" && localeOrParams !== null ? localeOrParams : params;
    const raw = WORKBENCH_LOCALE_DICTS[locale]?.[key] ?? WORKBENCH_LOCALE_DICTS.zh[key] ?? key;
    if (!vars) return raw;
    return formatWorkbenchText(() => raw, key, vars);
  }
  function rebrandUpstreamLocaleDicts(localeService) {
    const dicts = localeService?.dicts;
    if (!dicts || typeof dicts.values !== "function") return false;
    let changed = false;
    for (const locales of dicts.values()) {
      if (!locales || typeof locales.entries !== "function" || typeof locales.set !== "function") continue;
      for (const [localeId, entries] of locales.entries()) {
        if (!entries || typeof entries !== "object") continue;
        const replacement = String(localeId).toLowerCase().startsWith("zh") ? REBRAND_NAME_ZH : REBRAND_NAME_EN;
        let cloned = null;
        for (const [key, val] of Object.entries(entries)) {
          if (typeof val === "string" && /DeepSeek Harness/i.test(val)) {
            if (!cloned) cloned = { ...entries };
            cloned[key] = val.replace(/DeepSeek Harness/gi, replacement);
          }
        }
        if (cloned) {
          locales.set(localeId, cloned);
          changed = true;
        }
      }
    }
    if (changed && typeof localeService?.publish === "function" && localeService?.snapshot?.active) {
      localeService.publish(localeService.snapshot.active, false);
    }
    return changed;
  }
  function normalizeFsPath(value) {
    return typeof value === "string" ? value.replaceAll("\\", "/").replace(/\/+$/, "") : "";
  }
  function cwdMatchesWorkspace(cwd, wsPath) {
    const normCwd = normalizeFsPath(cwd);
    const normWs = normalizeFsPath(wsPath);
    if (!normCwd || !normWs) return false;
    return normCwd === normWs || normCwd.startsWith(`${normWs}/`);
  }
  function formatLocalYmd(timestamp) {
    if (typeof timestamp !== "number" || timestamp <= 0 || !Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return "";
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  function isSidebarSystemPath(rawPath) {
    if (typeof rawPath !== "string" || rawPath.trim() === "") return false;
    const normalized = normalizeFsPath(rawPath);
    const lower = normalized.toLowerCase();
    if (lower === "/tmp" || lower.startsWith("/tmp/") || lower === "/private/tmp" || lower.startsWith("/private/tmp/") || lower === "/var/folders" || lower.startsWith("/var/folders/") || lower === "/private/var/folders" || lower.startsWith("/private/var/folders/") || lower.includes("/temp/") || lower.endsWith("/temp")) {
      return true;
    }
    const basename = normalized.split("/").filter(Boolean).at(-1) ?? "";
    return /^phytory-verify-/i.test(basename) || /^tmp[-_]/i.test(basename);
  }
  function formatSidebarUntitledSessionMeta(session, { workspaces = [] } = {}) {
    if (!session || typeof session !== "object") return "";
    const timestamp = [session.updatedAt, session.createdAt, session.mtime].find(
      (value) => typeof value === "number" && value > 0 && Number.isFinite(value)
    );
    const datePart = formatLocalYmd(timestamp);
    const workspaceItems = Array.isArray(workspaces) ? workspaces : [];
    const matchedWorkspace = workspaceItems.find((ws) => ws && (Array.isArray(ws.sessionIds) && ws.sessionIds.includes(session.id) || session.cwd && cwdMatchesWorkspace(session.cwd, ws.path)));
    const rawWorkspaceTitle = typeof matchedWorkspace?.title === "string" ? matchedWorkspace.title.trim() : "";
    const workspaceTitle = rawWorkspaceTitle ? workspaceDisplayTitle(rawWorkspaceTitle, WORKBENCH_LOCALE_DICTS.zh.defaultWorkspaceName) : "";
    const cwdBasename = typeof session.cwd === "string" && !isSidebarSystemPath(session.cwd) ? normalizeFsPath(session.cwd).split("/").filter(Boolean).at(-1) ?? "" : "";
    const contextPart = workspaceTitle || cwdBasename;
    return [datePart, contextPart].filter(Boolean).join(" · ");
  }

  // dsh/client-src/host-bridge.mjs
  var ALLOWED_IMAGE_MEDIA_TYPES = /* @__PURE__ */ new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
  var DSH_FILE_UPLOAD_PATH = "/api/session/uploadFileBinary";
  function decodeBase64ToBytes(rawBase64) {
    const clean = typeof rawBase64 === "string" ? rawBase64.replace(/^data:[^;]+;base64,/i, "").trim() : "";
    if (!clean) return new Uint8Array(0);
    if (typeof globalThis.atob === "function") {
      const bin = globalThis.atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    if (typeof Buffer !== "undefined") {
      return Uint8Array.from(Buffer.from(clean, "base64"));
    }
    return new Uint8Array(0);
  }
  function encodeBytesToBase64(bytes) {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(bytes).toString("base64");
    }
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    return globalThis.btoa(bin);
  }
  var WORKBENCH_PANEL_ID = "native-workbench";
  var DEFAULT_WORKSPACE_DIRECTORY2 = "default-workspace";
  var CUA_TOOL_NAME_RE = /^(?:cua|cua_run_code|computer_use|cua-app-access|cua-system-input)$/i;
  var ALLOWED_CUA_PERMISSION_TARGETS = /* @__PURE__ */ new Set(["accessibility", "screenRecording"]);
  function readQuestionSnapshot(interaction) {
    if (!interaction || interaction.kind !== "question") return void 0;
    if (typeof interaction.getSnapshot === "function") {
      try {
        return interaction.getSnapshot();
      } catch {
      }
    }
    if (typeof interaction.snapshot === "function") {
      try {
        return interaction.snapshot();
      } catch {
      }
    }
    return void 0;
  }
  function isQuestionChannelAnswerable(questionState) {
    if (!questionState || questionState.closed) return false;
    if (questionState.state !== void 0 && questionState.state !== "open") return false;
    return questionState.channel === "waterfall" || questionState.channel === "rpc";
  }
  function classifyCuaPendingInteraction(interaction) {
    if (!interaction || typeof interaction !== "object") return null;
    if (interaction.kind === "question" && Array.isArray(interaction.questions)) {
      const cuaQuestion = interaction.questions.find((q) => q && typeof q === "object" && (q.id === "cua-app-access" || q.id === "cua-system-input" || q.intent?.kind === "approval"));
      if (cuaQuestion) {
        const approvalType = cuaQuestion.id === "cua-system-input" ? "cua-system-input" : cuaQuestion.id === "cua-app-access" ? "cua-app-access" : "cua-approval";
        const subjectName = typeof cuaQuestion.intent?.subject?.name === "string" && cuaQuestion.intent.subject.name.trim() ? cuaQuestion.intent.subject.name.trim() : null;
        const toolName = typeof interaction.toolName === "string" && interaction.toolName.trim() ? interaction.toolName.trim() : approvalType;
        return {
          approvalType,
          appName: subjectName,
          toolName
        };
      }
    }
    if (interaction.kind === "approval") {
      const toolName = typeof interaction.toolName === "string" ? interaction.toolName.trim() : "";
      if (toolName && CUA_TOOL_NAME_RE.test(toolName)) {
        return {
          approvalType: "cua-approval",
          appName: null,
          toolName
        };
      }
    }
    return null;
  }
  function isDefaultWorkspaceEntry(item) {
    if (!item || typeof item !== "object") return false;
    if (item.title === DEFAULT_WORKSPACE_DIRECTORY2) return true;
    if (typeof item.path === "string" && item.path.trim()) {
      const normalized = item.path.replaceAll("\\", "/").replace(/\/+$/, "");
      const leaf = normalized.split("/").pop();
      if (leaf === DEFAULT_WORKSPACE_DIRECTORY2) return true;
    }
    return false;
  }
  var FALLBACK_PRESETS = Object.freeze([
    Object.freeze({
      id: "standard",
      name: BUILTIN_PRESET_ZH.standard.name,
      description: BUILTIN_PRESET_ZH.standard.description,
      isDefault: true
    })
  ]);
  function resolveWorkbenchDevOrigin({ storage = null, transport = null } = {}) {
    try {
      const raw = typeof storage?.getItem === "function" ? storage.getItem("thoughtdag.workbenchDev") : null;
      if (raw === "off") return null;
      const injected = typeof transport?.workbenchDevOrigin === "string" ? transport.workbenchDevOrigin : null;
      const value = raw !== null && raw !== "" ? raw === "on" ? "http://127.0.0.1:5173" : raw : injected;
      if (!value) return null;
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return null;
      return url.origin;
    } catch {
      return null;
    }
  }
  function foldLiveCanvasAnswers(sessionId, entries) {
    const settled = /* @__PURE__ */ new Set();
    const attempts = /* @__PURE__ */ new Map();
    for (const entry of entries ?? []) {
      const event = entry?.event;
      const data = event?.data;
      if (entry?.type === "event" && event?.type === "assistant/message" && Number.isSafeInteger(data?.turn) && Number.isSafeInteger(data?.step)) {
        settled.add(`${data.turn}:${data.step}`);
      }
      if (entry?.type !== "transient" || event?.type !== "assistant/live-chunk" || !Number.isSafeInteger(data?.turn) || !Number.isSafeInteger(data?.step) || typeof data?.attemptId !== "string" || !data.attemptId) {
        continue;
      }
      const key = JSON.stringify([data.turn, data.step, data.attemptId]);
      let attempt = attempts.get(key);
      if (!attempt) {
        attempt = { sessionId, turn: data.turn, step: data.step, attemptId: data.attemptId, blocks: /* @__PURE__ */ new Map() };
        attempts.set(key, attempt);
      }
      const chunk = data.chunk;
      if (!Number.isSafeInteger(chunk?.index) || chunk.index < 0) continue;
      if (chunk.type === "block-start" && chunk.blockType === "text") {
        attempt.blocks.set(chunk.index, { text: "", closed: false });
      } else if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        const block = attempt.blocks.get(chunk.index);
        if (block && !block.closed) block.text += chunk.text;
      } else if (chunk.type === "block-end" && chunk.block?.type === "text" && typeof chunk.block.text === "string") {
        attempt.blocks.set(chunk.index, { text: chunk.block.text, closed: true });
      }
    }
    return [...attempts.values()].filter((item) => !settled.has(`${item.turn}:${item.step}`)).flatMap((item) => {
      const text = [...item.blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block.text).join("\n");
      return text.trim() ? [{ sessionId: item.sessionId, turn: item.turn, step: item.step, attemptId: item.attemptId, text }] : [];
    });
  }
  function extractSessionEventProgress(eventEntries) {
    let lastSeq = 0;
    let tokenCount = 0;
    for (const entry of eventEntries ?? []) {
      const ev = entry?.event;
      if (typeof ev?.seq === "number" && ev.seq > lastSeq) lastSeq = ev.seq;
      const usage = ev?.data?.usage ?? ev?.data?.message?.usage;
      if (usage && typeof usage === "object") {
        const total = typeof usage.total_tokens === "number" ? usage.total_tokens : (typeof usage.input_tokens === "number" ? usage.input_tokens : 0) + (typeof usage.output_tokens === "number" ? usage.output_tokens : 0);
        if (total > 0) tokenCount = total;
      }
    }
    return { lastSeq, tokenCount };
  }
  function localizeHostPreset(item) {
    const id = item.id;
    const builtin = BUILTIN_PRESET_ZH[id];
    const rawName = typeof item.name === "string" ? item.name.trim() : "";
    const rawDesc = typeof item.description === "string" ? item.description.trim() : "";
    const useBuiltinName = Boolean(builtin) && (!rawName || rawName.toLowerCase() === id.toLowerCase() || rawName === UPSTREAM_GENERIC_PRESET_NAME);
    const useBuiltinDesc = Boolean(builtin) && !rawDesc;
    return {
      id,
      name: useBuiltinName ? builtin.name : rawName || id,
      description: useBuiltinDesc ? builtin.description : rawDesc,
      isDefault: item.isDefault === true
    };
  }
  function normalizeHostReasoning(raw) {
    if (!raw || typeof raw !== "object") return void 0;
    const efforts = Array.isArray(raw.efforts) ? raw.efforts.map((entry) => {
      if (typeof entry === "string") {
        const id = entry.trim();
        return id ? { id } : null;
      }
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id.trim()) return null;
      return {
        id: entry.id.trim(),
        ...typeof entry.name === "string" && entry.name.trim() ? { name: entry.name.trim() } : {},
        ...typeof entry.description === "string" && entry.description.trim() ? { description: entry.description.trim() } : {}
      };
    }).filter(Boolean) : [];
    const defaultEffort = typeof raw.defaultEffort === "string" && raw.defaultEffort.trim() ? raw.defaultEffort.trim() : void 0;
    if (efforts.length === 0 && !defaultEffort) return void 0;
    return {
      efforts,
      ...defaultEffort ? { defaultEffort } : {}
    };
  }
  function normalizeHostModelDefault(raw) {
    if (!raw || typeof raw !== "object") return null;
    const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
    const model = typeof raw.model === "string" ? raw.model.trim() : "";
    if (!provider || !model) return null;
    const reasoningEffort = typeof raw.reasoningEffort === "string" && raw.reasoningEffort.trim() ? raw.reasoningEffort.trim() : void 0;
    return {
      provider,
      model,
      ...reasoningEffort ? { reasoningEffort } : {}
    };
  }
  function normalizeModelCatalogResponse(value) {
    if (!value || !Array.isArray(value.groups)) {
      return { models: [], default: null, defaultSelection: null };
    }
    const out = [];
    for (const group of value.groups) {
      if (!group || typeof group.id !== "string" || !Array.isArray(group.models)) continue;
      const providerLabel = group.name || group.id;
      for (const model of group.models) {
        if (!model || typeof model.id !== "string") continue;
        const reasoning = normalizeHostReasoning(model.reasoning);
        const efforts = reasoning?.efforts?.length ? reasoning.efforts.map((item) => item.id) : Array.isArray(model.efforts) ? model.efforts.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()) : void 0;
        out.push({
          id: `${group.id}::${model.id}`,
          name: `${model.name || model.id} · ${providerLabel}`,
          provider: group.id,
          providerName: providerLabel,
          ...typeof model.description === "string" && model.description.trim() ? { description: model.description.trim() } : {},
          ...typeof model.vision === "boolean" ? { vision: model.vision } : {},
          ...reasoning ? { reasoning } : {},
          ...efforts && efforts.length > 0 ? { efforts } : {}
        });
      }
    }
    const defaultSelection = normalizeHostModelDefault(value.default);
    return { models: out, default: defaultSelection, defaultSelection };
  }
  function resolvePresetForCreate(options, protocolPresets) {
    if (options && typeof options.agentPreset === "string") {
      return options.agentPreset.trim() === "" || options.agentPreset === "default" ? void 0 : options.agentPreset.trim();
    }
    const map = protocolPresets && typeof protocolPresets === "object" ? protocolPresets : {};
    if (typeof options?.protocol === "string" && options.protocol) {
      if (options.compareExplanations && typeof map[`${options.protocol}:compare`] === "string") {
        return map[`${options.protocol}:compare`];
      }
      if (typeof map[options.protocol] === "string") return map[options.protocol];
    }
    if (options?.researchTask && typeof map.researchTask === "string") return map.researchTask;
    if (typeof map.default === "string") return map.default;
    return "standard";
  }
  function parseExplicitModelTarget(rawModel) {
    const trimmed = typeof rawModel === "string" ? rawModel.trim() : "";
    if (!trimmed || trimmed === "harness/agent") return null;
    if (trimmed.includes("::")) {
      const sep = trimmed.indexOf("::");
      const provider = trimmed.slice(0, sep).trim();
      const modelId = trimmed.slice(sep + 2).trim();
      return provider && modelId ? { provider, modelId } : null;
    }
    if (trimmed.startsWith("harness/agent/")) {
      const rest = trimmed.slice("harness/agent/".length);
      const slash = rest.indexOf("/");
      if (slash > 0 && slash < rest.length - 1) {
        const provider = rest.slice(0, slash).trim();
        const modelId = rest.slice(slash + 1).trim();
        return provider && modelId ? { provider, modelId } : null;
      }
    }
    return null;
  }
  function inferSkillSource(skillPath) {
    if (typeof skillPath !== "string" || !skillPath) return "unknown";
    const normalized = skillPath.replaceAll("\\", "/");
    if (/^\/(?:Users|home)\/[^/]+\/\.dsh\/skills\//.test(normalized)) return "user-dsh";
    if (/^\/(?:Users|home)\/[^/]+\/\.agents\/skills\//.test(normalized)) return "user-agents";
    if (normalized.includes("/.dsh/skills/")) return "project-dsh";
    if (normalized.includes("/.agents/skills/")) return "project-agents";
    return "unknown";
  }
  function normalizeHostSkill(skill) {
    return {
      name: skill.name,
      description: typeof skill.description === "string" ? skill.description : "",
      source: typeof skill.source === "string" && skill.source ? skill.source : inferSkillSource(skill.path),
      ...typeof skill.path === "string" && skill.path ? { path: skill.path } : {},
      modelInvocable: typeof skill.modelInvocable === "boolean" ? skill.modelInvocable : true,
      ...typeof skill.role === "string" ? { role: skill.role } : {},
      ...typeof skill.invocationPolicy === "string" ? { invocationPolicy: skill.invocationPolicy } : {},
      ...typeof skill.category === "string" ? { category: skill.category } : {},
      ...typeof skill.titleZh === "string" ? { titleZh: skill.titleZh } : {},
      ...typeof skill.workItemTargetKind === "string" ? { workItemTargetKind: skill.workItemTargetKind } : {},
      ...typeof skill.presetId === "string" ? { presetId: skill.presetId } : {},
      ...typeof skill.skillMounting === "string" ? { skillMounting: skill.skillMounting } : {},
      ...typeof skill.group === "string" ? { group: skill.group } : {},
      ...typeof skill.groupLabel === "string" ? { groupLabel: skill.groupLabel } : {},
      ...typeof skill.routeSummary === "string" ? { routeSummary: skill.routeSummary } : {},
      ...typeof skill.disabled === "boolean" ? { disabled: skill.disabled } : {}
    };
  }
  function matchWorkspaceFileReferences(items, name, isDirectory = false) {
    const targetKind = isDirectory ? "directory" : "file";
    const base = String(name).replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop();
    const list = Array.isArray(items) ? items : [];
    const exact = list.filter(
      (item) => item.kind === targetKind && item.path.replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop() === base
    );
    if (exact.length === 1) {
      return { status: "matched", workspacePath: exact[0].path, candidates: [exact[0].path] };
    }
    if (exact.length > 1) {
      return { status: "ambiguous", candidates: exact.map((item) => item.path) };
    }
    return { status: "unmatched", candidates: list.slice(0, 5).map((item) => item.path) };
  }
  var DEFAULT_MODEL_CONNECTION_SUMMARY = Object.freeze({
    loaded: false,
    hasAnyAvailableModel: false,
    magpie: Object.freeze({
      connected: false,
      baseURL: "",
      api: "openai-completions",
      modelCount: 0,
      keyConfigured: false
    }),
    deepseek: Object.freeze({
      available: false,
      signedIn: false,
      label: null
    })
  });
  var REJECTED_PROMPT_CODES = /* @__PURE__ */ new Set([
    "gateway/bad-request",
    "session/not-found",
    "session/agent-busy",
    "session/model-unavailable",
    "session/attachment-invalid"
  ]);
  function createHostBridge(adapter = {}) {
    const {
      sessions = null,
      uiSession = null,
      uiWorkspace = null,
      workspaces = null,
      layout = null,
      locale = null,
      onLocaleChange = null,
      getRemoteSession = () => null,
      getRemoteModels = () => null,
      getSessionStatus = () => null,
      getRemotePresets = () => null,
      getRemoteSkills = () => null,
      getRemoteFileRefs = () => null,
      getRemoteWorkspace = () => null,
      getRemoteCuaAccess = () => null,
      getFileUpload = () => null,
      fetchImpl = typeof fetch === "function" ? fetch : null,
      tWorkbench: tWorkbench2 = null,
      workbenchPanelId = WORKBENCH_PANEL_ID
    } = adapter;
    const translate = (key, params = {}) => {
      const resolved = typeof tWorkbench2 === "function" ? tWorkbench2(key) : WORKBENCH_LOCALE_DICTS.zh[key];
      const template = resolved && resolved !== key ? resolved : WORKBENCH_LOCALE_DICTS.zh[key] ?? key;
      return formatWorkbenchText(() => template, key, params);
    };
    const selectedPresetBySession = /* @__PURE__ */ new Map();
    const activeStatusObservers = /* @__PURE__ */ new Set();
    const normalizeSessionStatusSource = (candidate) => {
      if (!candidate || typeof candidate !== "object") return null;
      if (typeof candidate.getSnapshot === "function" && typeof candidate.subscribe === "function") {
        return candidate;
      }
      if (candidate.sessionStatus && typeof candidate.sessionStatus.getSnapshot === "function" && typeof candidate.sessionStatus.subscribe === "function") {
        return candidate.sessionStatus;
      }
      return null;
    };
    const resolveSessionStatusSource = () => {
      try {
        const injected = normalizeSessionStatusSource(getSessionStatus());
        if (injected) return injected;
      } catch {
      }
      try {
        return normalizeSessionStatusSource(uiSession?.sessionStatus);
      } catch {
        return null;
      }
    };
    const syncSessionStatus = () => {
      for (const rebind of [...activeStatusObservers]) {
        try {
          rebind();
        } catch {
        }
      }
    };
    const fetchRemoteModelCatalog = async () => {
      const remoteModels = getRemoteModels();
      if (remoteModels && typeof remoteModels.catalog === "function") {
        return remoteModels.catalog();
      }
      const remoteSession = getRemoteSession();
      if (remoteSession && typeof remoteSession.modelCatalog === "function") {
        return remoteSession.modelCatalog();
      }
      return null;
    };
    let openModelConnectionImpl = () => false;
    let openDshSettingsImpl = null;
    let readModelConnectionSummaryImpl = () => ({
      ...DEFAULT_MODEL_CONNECTION_SUMMARY,
      magpie: { ...DEFAULT_MODEL_CONNECTION_SUMMARY.magpie },
      deepseek: { ...DEFAULT_MODEL_CONNECTION_SUMMARY.deepseek }
    });
    const bindModelConnection = ({ openModal, getSummary } = {}) => {
      if (typeof openModal === "function") openModelConnectionImpl = openModal;
      if (typeof getSummary === "function") readModelConnectionSummaryImpl = getSummary;
    };
    const bindHostSettings = (openSettingsFn) => {
      openDshSettingsImpl = typeof openSettingsFn === "function" ? openSettingsFn : null;
    };
    const currentSession = () => {
      const snapshot = sessions?.list?.getSnapshot?.();
      if (!snapshot?.byId) return null;
      const id = Object.values(snapshot.byId).find((session2) => (session2.retainedBy?.mainView ?? 0) > 0)?.id;
      if (id === void 0) return null;
      const session = snapshot.byId[id];
      return session === void 0 ? null : { id, title: session.displayTitle ?? null, cwd: session.cwd ?? null };
    };
    const openSession = (sessionId) => {
      if (typeof sessionId !== "string" || sessionId === "") return false;
      let opened = false;
      const open = uiWorkspace?.openSession;
      if (typeof open === "function") {
        open.call(uiWorkspace, sessionId);
        opened = true;
      } else {
        const select = sessions?.open ?? sessions?.select;
        if (typeof select === "function") {
          select.call(sessions, sessionId);
          opened = true;
        }
      }
      try {
        layout?.selectPanel?.(null);
      } catch {
      }
      try {
        layout?.openRightbar?.(true, false);
      } catch {
      }
      return opened;
    };
    const canvasExecution = {
      listPresets: async () => {
        try {
          const remotePresets = getRemotePresets();
          if (remotePresets && typeof remotePresets.list === "function") {
            const res = await remotePresets.list();
            if (res?.ok && Array.isArray(res.value?.presets) && res.value.presets.length > 0) {
              return res.value.presets.filter((item) => item && typeof item.id === "string" && !item.broken).map(localizeHostPreset);
            }
          }
        } catch {
        }
        return FALLBACK_PRESETS;
      },
      getModelCatalog: async () => {
        try {
          const res = await fetchRemoteModelCatalog();
          if (res?.ok && Array.isArray(res.value?.groups)) {
            return normalizeModelCatalogResponse(res.value);
          }
        } catch {
        }
        return { models: [], default: null, defaultSelection: null };
      },
      listModels: async () => {
        const catalog = await canvasExecution.getModelCatalog();
        return catalog.models;
      },
      listSkills: async (input) => {
        const sessionId = typeof input === "string" ? input.trim() || void 0 : typeof input?.sessionId === "string" && input.sessionId.trim() ? input.sessionId.trim() : void 0;
        try {
          const remoteSkills = getRemoteSkills();
          if (remoteSkills && typeof remoteSkills.list === "function" && sessionId) {
            const res = await remoteSkills.list({ sessionId });
            if (res?.ok && Array.isArray(res.value?.skills)) {
              return res.value.skills.filter((skill) => skill && typeof skill.name === "string" && skill.name.trim()).map(normalizeHostSkill);
            }
          }
        } catch {
        }
        return [];
      },
      selectPreset: async (sessionId, agentPreset) => {
        if (typeof sessionId !== "string" || !sessionId.trim() || typeof agentPreset !== "string" || !agentPreset.trim()) {
          return { ok: false, error: translate("hbErrMissingSessionOrPreset") };
        }
        const sid = sessionId.trim();
        const targetPreset = agentPreset.trim();
        const remotePresets = getRemotePresets();
        if (!remotePresets || typeof remotePresets.select !== "function") {
          return { ok: false, error: translate("hbErrPresetSwitchUnsupported") };
        }
        try {
          const res = await remotePresets.select(sid, targetPreset);
          if (res?.ok) {
            const resolved = typeof res.value === "string" && res.value.trim() ? res.value.trim() : targetPreset;
            selectedPresetBySession.set(sid, resolved);
            return { ok: true, preset: resolved };
          }
          selectedPresetBySession.delete(sid);
          return { ok: false, error: res?.error?.message ?? translate("hbErrPresetSwitchFailed") };
        } catch (error) {
          selectedPresetBySession.delete(sid);
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
      fork: async (options) => {
        if (typeof sessions?.fork !== "function") throw new Error(translate("hbErrForkUnsupported"));
        let createdId = null;
        const result = await sessions.fork({
          sessionId: options.sessionId,
          ...typeof options.atSeq === "number" ? { atSeq: options.atSeq } : {},
          increaseTitle: false,
          onCreated: (childId) => {
            createdId = childId;
          }
        });
        return createdId ?? (typeof result === "string" ? result : result?.sessionId ?? result?.id);
      },
      create: async (options) => {
        const preset = resolvePresetForCreate(options);
        const cwd = typeof options?.cwd === "string" && options.cwd.trim() ? options.cwd.trim() : void 0;
        return sessions.create({
          ...options?.workspaceId ? { workspaceId: options.workspaceId } : {},
          ...cwd ? { cwd } : {},
          ...preset ? { agentPreset: preset } : {}
        });
      },
      cancel: async (sessionId) => {
        if (typeof sessionId !== "string" || !sessionId.trim()) {
          return { ok: false, error: translate("hbErrMissingSessionId") };
        }
        const sid = sessionId.trim();
        const remoteSession = getRemoteSession();
        if (remoteSession && typeof remoteSession.cancel === "function") {
          try {
            const res = await remoteSession.cancel({ sessionId: sid });
            if (res?.ok !== false) return { ok: true };
            return { ok: false, error: res?.error?.message ?? translate("hbErrCancelSessionFailed") };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        }
        if (!sessions.list.getSnapshot().byId[sid]) await sessions.refresh();
        const reference = sessions.retain(sid, { source: "controllerOperation" });
        try {
          const binding = await reference.ready;
          if (typeof binding.session?.cancel !== "function") {
            return { ok: false, error: translate("hbErrCancelSessionUnsupported") };
          }
          const res = await binding.session.cancel();
          if (res?.ok !== false) return { ok: true };
          return { ok: false, error: res?.error?.message ?? translate("hbErrCancelSessionFailed") };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        } finally {
          reference.release();
        }
      },
      observe: async (sessionId, listener) => {
        if (!sessions.list.getSnapshot().byId[sessionId]) await sessions.refresh();
        const reference = sessions.retain(sessionId, { source: "controllerOperation" });
        let offStatus = null;
        let rebindStatus = null;
        try {
          const binding = await reference.ready;
          const session = binding.session;
          let currentStatusSource = null;
          let released = false;
          const pending = () => {
            const source = currentStatusSource ?? resolveSessionStatusSource();
            if (!source || typeof source.getSnapshot !== "function") return void 0;
            try {
              return source.getSnapshot()?.get?.(sessionId)?.pendingInteraction;
            } catch {
              return void 0;
            }
          };
          let watchedInteraction;
          let offInteraction;
          const answeredQuestions = /* @__PURE__ */ new Set();
          const publish = () => {
            const state = session.getSnapshot();
            const interaction = pending();
            if (interaction !== watchedInteraction) {
              offInteraction?.();
              watchedInteraction = interaction;
              offInteraction = interaction?.kind === "question" ? interaction.subscribe?.(publish) : void 0;
            }
            const question = readQuestionSnapshot(interaction);
            const cuaApproval = classifyCuaPendingInteraction(interaction);
            const eventEntries = binding.eventSource?.getSnapshot().entries ?? [];
            const { lastSeq, tokenCount } = extractSessionEventProgress(eventEntries);
            listener({
              openState: state.openState,
              running: state.running,
              removed: state.removed,
              error: state.openError?.message ?? null,
              liveAnswers: foldLiveCanvasAnswers(sessionId, eventEntries),
              ...lastSeq > 0 ? { lastSeq } : {},
              ...tokenCount > 0 ? { tokenCount } : {},
              interaction: interaction ? {
                key: interaction.key,
                kind: interaction.kind,
                sessionId: interaction.sessionId,
                toolName: interaction.toolName ?? cuaApproval?.toolName ?? null,
                callId: interaction.callId ?? null,
                reason: interaction.reason ?? null,
                answerable: question ? isQuestionChannelAnswerable(question) && !answeredQuestions.has(interaction.callId) : interaction.answerable === true,
                ...question ? { questions: interaction.questions, questionState: question.state } : {},
                ...cuaApproval ? { cuaApproval } : {}
              } : null
            });
          };
          const bindStatusSource = ({ emitIfChanged = false } = {}) => {
            if (released) return;
            const nextSource = resolveSessionStatusSource();
            if (nextSource === currentStatusSource) return;
            offStatus?.();
            offStatus = null;
            currentStatusSource = nextSource;
            if (currentStatusSource) {
              offStatus = currentStatusSource.subscribe(publish);
            }
            if (emitIfChanged) publish();
          };
          const offSession = session.subscribe(publish);
          bindStatusSource({ emitIfChanged: false });
          const offEvents = binding.eventSource?.subscribe(publish);
          rebindStatus = () => bindStatusSource({ emitIfChanged: true });
          activeStatusObservers.add(rebindStatus);
          publish();
          return {
            release: () => {
              if (released) return;
              released = true;
              if (rebindStatus) activeStatusObservers.delete(rebindStatus);
              offSession();
              offStatus?.();
              offStatus = null;
              currentStatusSource = null;
              offEvents?.();
              offInteraction?.();
              reference.release();
            },
            cancel: async () => {
              if (typeof session.cancel === "function") {
                try {
                  const res = await session.cancel();
                  if (res?.ok !== false) return { ok: true };
                  return { ok: false, error: res?.error?.message ?? translate("hbErrStopGenerationFailed") };
                } catch (error) {
                  return { ok: false, error: error instanceof Error ? error.message : String(error) };
                }
              }
              const remoteSession = getRemoteSession();
              if (remoteSession && typeof remoteSession.cancel === "function") {
                try {
                  const res = await remoteSession.cancel({ sessionId });
                  if (res?.ok !== false) return { ok: true };
                  return { ok: false, error: res?.error?.message ?? translate("hbErrStopGenerationFailed") };
                } catch (error) {
                  return { ok: false, error: error instanceof Error ? error.message : String(error) };
                }
              }
              return { ok: false, error: translate("hbErrStopGenerationUnsupported") };
            },
            submit: async (text, beforePrompt, task, materials = [], options = {}) => {
              if (released) throw new Error(translate("hbErrObserverReleased"));
              if (!options?.skipPresetCheck) {
                const expectedPreset = options?.agentPreset ?? resolvePresetForCreate({
                  protocol: task?.protocol,
                  compareExplanations: task?.compareExplanations,
                  researchTask: Boolean(task)
                });
                const projectedPreset = session.projections.faceOf("agentPreset").getSnapshot();
                const confirmedPreset = selectedPresetBySession.get(sessionId);
                if (expectedPreset && projectedPreset !== expectedPreset && confirmedPreset !== expectedPreset) {
                  throw new Error(translate("hbErrPresetUnconfirmed", { expected: expectedPreset }));
                }
                if (confirmedPreset && projectedPreset === confirmedPreset) {
                  selectedPresetBySession.delete(sessionId);
                }
              }
              const requestedEffort = typeof options?.reasoningEffort === "string" && options.reasoningEffort.trim() ? options.reasoningEffort.trim() : void 0;
              const explicitTarget = parseExplicitModelTarget(options?.model);
              let provider = explicitTarget?.provider ?? "";
              let modelId = explicitTarget?.modelId ?? "";
              if (!explicitTarget && requestedEffort) {
                const catalogRes = await fetchRemoteModelCatalog();
                const def = normalizeHostModelDefault(catalogRes?.ok ? catalogRes.value?.default : null);
                if (def) {
                  provider = def.provider;
                  modelId = def.model;
                }
              }
              const remoteSession = getRemoteSession();
              if (provider && modelId && remoteSession && typeof remoteSession.selectModel === "function") {
                const selected = await remoteSession.selectModel({
                  sessionId,
                  provider,
                  model: modelId,
                  ...requestedEffort ? { reasoningEffort: requestedEffort } : {}
                });
                if (!selected?.ok) {
                  throw new Error(translate("hbErrModelSwitchFailed", {
                    provider,
                    modelId,
                    error: selected?.error?.message ?? translate("hbErrUnknownError")
                  }));
                }
              }
              if (Array.isArray(materials) && materials.length > 0) {
                throw new Error(translate("hbErrNoAttachments"));
              }
              const rawAttachments = Array.isArray(options?.attachments) ? options.attachments : [];
              const uploadedRefs = [];
              const promptAttachmentParts = [];
              const metadataMarkers = [];
              for (const att of rawAttachments) {
                if (!att || typeof att !== "object") continue;
                const mediaType = typeof att.mediaType === "string" && ALLOWED_IMAGE_MEDIA_TYPES.has(att.mediaType.toLowerCase()) ? att.mediaType.toLowerCase() : "image/png";
                const isScreenInk = att.kind === SCREEN_INK_ATTACHMENT_KIND;
                const snapshotId = typeof att.snapshotId === "string" && att.snapshotId.trim() ? att.snapshotId.trim() : "";
                const fileName = isScreenInk && snapshotId ? buildScreenInkAttachmentFilename(snapshotId, mediaType) : typeof att.name === "string" && att.name.trim() ? att.name.trim() : "attachment.png";
                if (isScreenInk && snapshotId && typeof fetchImpl === "function" && options?.skipSnapshotPolicyCheck !== true) {
                  const authRes = await fetchImpl(`${SCREEN_INK_API_BASE_PATH}/snapshot/authorize`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                      snapshotId,
                      sessionId,
                      ...typeof att.source === "string" ? { source: att.source } : {},
                      ...Array.isArray(att.apps) ? { apps: att.apps } : {},
                      ...typeof att.displayId === "string" ? { displayId: att.displayId } : {},
                      ...typeof att.capturedAt === "string" ? { capturedAt: att.capturedAt } : {},
                      ...typeof att.strokeCount === "number" ? { strokeCount: att.strokeCount } : {}
                    })
                  });
                  if (!authRes) {
                    throw new Error("Screen Ink snapshot blocked by ReadPolicyHook (no_response)");
                  }
                  if (authRes.status !== 404) {
                    let authJson = null;
                    try {
                      authJson = await authRes.json();
                    } catch {
                      authJson = null;
                    }
                    if (!authRes.ok || authJson?.allowed !== true) {
                      const reason = authJson?.reason || (typeof authJson?.decision === "string" && authJson.decision !== "allow" ? authJson.decision : null) || `http_${authRes.status || 0}`;
                      throw new Error(`Screen Ink snapshot blocked by ReadPolicyHook (${reason})`);
                    }
                  }
                }
                const bytes = att.bytes instanceof Uint8Array ? att.bytes : decodeBase64ToBytes(att.dataBase64 ?? att.data);
                if (bytes.byteLength === 0) continue;
                let staged = null;
                const fileUploadSvc = getFileUpload();
                if (fileUploadSvc && typeof fileUploadSvc.uploadImage === "function") {
                  const body = typeof Blob === "function" ? new Blob([bytes], { type: mediaType }) : bytes;
                  const uploadRes = await fileUploadSvc.uploadImage(sessionId, body, mediaType, fileName);
                  if (uploadRes?.ok && uploadRes.value?.receiptId) {
                    staged = uploadRes.value;
                  } else if (uploadRes && uploadRes.ok === false) {
                    throw new Error(uploadRes.error?.message ?? "Image attachment upload failed");
                  }
                } else if (typeof fetchImpl === "function") {
                  const query = new URLSearchParams({ sessionId, mediaType, name: fileName });
                  const uploadHttp = await fetchImpl(`${DSH_FILE_UPLOAD_PATH}?${query.toString()}`, {
                    method: "POST",
                    headers: { "content-type": "application/octet-stream" },
                    body: bytes
                  });
                  if (uploadHttp?.ok) {
                    let parsed = null;
                    try {
                      parsed = await uploadHttp.json();
                    } catch {
                      parsed = null;
                    }
                    if (parsed?.ok && parsed.value?.receiptId) {
                      staged = parsed.value;
                    } else if (parsed && parsed.ok === false) {
                      throw new Error(parsed.error?.message ?? "Image attachment upload failed");
                    }
                  }
                }
                if (staged?.receiptId) {
                  if (staged.image) uploadedRefs.push(staged.image);
                  promptAttachmentParts.push({ type: "file", receiptId: staged.receiptId });
                } else {
                  const data = typeof att.dataBase64 === "string" && att.dataBase64.trim() ? att.dataBase64.replace(/^data:[^;]+;base64,/i, "").trim() : encodeBytesToBase64(bytes);
                  promptAttachmentParts.push({ type: "image", mediaType, data, name: fileName });
                }
                if (isScreenInk && snapshotId) {
                  const marker = buildScreenInkMetadataMarker({
                    snapshotId,
                    source: att.source,
                    apps: att.apps,
                    capturedAt: att.capturedAt,
                    strokeCount: att.strokeCount,
                    keyframeId: att.keyframeId
                  });
                  if (marker && !String(text).includes(snapshotId)) {
                    metadataMarkers.push(marker);
                  }
                }
              }
              const outgoingText = metadataMarkers.length > 0 ? String(text).trim() ? `${String(text).trim()}
${metadataMarkers.join("\n")}` : metadataMarkers.join("\n") : text;
              const submission = session.beginSubmission({ text: outgoingText, mode: "queue", attachments: uploadedRefs });
              try {
                await beforePrompt(submission.requestId);
              } catch (error) {
                submission.abandon();
                throw error;
              }
              if (task) {
                try {
                  const admission = { ...task, ...task.protocol === "investigation.v1" ? { promptText: outgoingText } : {} };
                  const response = await fetchImpl("/thoughtdag/api/research-tasks/admit", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ ...admission, sessionId, requestId: submission.requestId })
                  });
                  if (!response.ok) throw new Error(translate("hbErrResearchAdmitHttp", { status: response.status }));
                } catch (error) {
                  submission.abandon();
                  throw error;
                }
              }
              const promptParts = [{ type: "text", text: outgoingText }, ...promptAttachmentParts];
              const result = await session.prompt(promptParts, "queue", void 0, submission.requestId);
              if (result.ok) {
                selectedPresetBySession.delete(sessionId);
                return { accepted: true };
              }
              const rejected = REJECTED_PROMPT_CODES.has(result.error.code);
              return { accepted: false, rejected, error: result.error.message };
            },
            answerApproval: async (key, callId, decision) => {
              if (released) throw new Error(translate("hbErrApprovalObserverReleased"));
              if (decision !== "allowed-once" && decision !== "rejected") throw new Error(translate("hbErrApprovalDecisionUnsupported"));
              const interaction = pending();
              if (!interaction || interaction.kind !== "approval" || interaction.key !== key || interaction.callId !== callId || !interaction.answerable) {
                throw new Error(translate("hbErrApprovalExpired"));
              }
              await interaction.answer(decision);
            },
            answerQuestion: async (key, callId, answers) => {
              if (released) throw new Error(translate("hbErrQuestionObserverReleased"));
              const interaction = pending();
              const state = readQuestionSnapshot(interaction);
              if (!interaction || interaction.kind !== "question" || interaction.sessionId !== sessionId || interaction.key !== key || interaction.callId !== callId || answeredQuestions.has(callId) || !isQuestionChannelAnswerable(state)) {
                throw new Error(translate("hbErrQuestionAnswerExpired"));
              }
              answeredQuestions.add(callId);
              publish();
              try {
                await interaction.answer({ answers });
              } catch (error) {
                answeredQuestions.delete(callId);
                publish();
                throw error;
              }
            },
            cancelQuestion: async (key, callId) => {
              if (released) throw new Error(translate("hbErrQuestionObserverReleased"));
              const interaction = pending();
              const state = readQuestionSnapshot(interaction);
              if (!interaction || interaction.kind !== "question" || interaction.sessionId !== sessionId || interaction.key !== key || interaction.callId !== callId || answeredQuestions.has(callId) || !isQuestionChannelAnswerable(state)) {
                throw new Error(translate("hbErrQuestionCancelExpired"));
              }
              answeredQuestions.add(callId);
              publish();
              try {
                if (typeof interaction.cancel === "function") {
                  await interaction.cancel();
                } else {
                  const emptyAnswers = (interaction.questions ?? []).map((q) => ({ id: q.id, selected: [] }));
                  await interaction.answer({ answers: emptyAnswers, cancelled: true });
                }
              } catch (error) {
                answeredQuestions.delete(callId);
                publish();
                throw error;
              }
            }
          };
        } catch (error) {
          if (rebindStatus) activeStatusObservers.delete(rebindStatus);
          offStatus?.();
          reference.release();
          throw error;
        }
      }
    };
    const resolveWorkspaceSessionId = (workspaceId) => {
      const snapshot = workspaces?.list?.getSnapshot?.();
      const workspace = snapshot?.items?.find((item) => item.workspaceId === workspaceId);
      if (!workspace) return null;
      const cur = currentSession();
      if (cur && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(cur.id)) return cur.id;
      const byId = sessions?.list?.getSnapshot?.()?.byId ?? {};
      if (Array.isArray(workspace.sessionIds)) {
        const live = workspace.sessionIds.find((id) => Boolean(byId[id]));
        if (live) return live;
        if (workspace.sessionIds[0]) return workspace.sessionIds[0];
      }
      if (typeof workspace.path === "string" && workspace.path) {
        const matchedSession = Object.values(byId).find((session) => session && session.cwd === workspace.path);
        if (matchedSession?.id) return matchedSession.id;
      }
      return null;
    };
    const isWorkbenchPanelActive = () => {
      try {
        const panelInfo = layout?.panelInfo;
        const snap = typeof panelInfo?.getSnapshot === "function" ? panelInfo.getSnapshot() : panelInfo;
        return snap?.activePanelId === workbenchPanelId;
      } catch {
        return false;
      }
    };
    const openWorkspacePreservingPanel = async (workspaceId) => {
      if (typeof workspaceId !== "string" || !workspaceId.trim()) return;
      const fn = uiWorkspace?.openWorkspace;
      if (typeof fn !== "function") return;
      const keepWorkbench = isWorkbenchPanelActive();
      const promise = Promise.resolve(fn.call(uiWorkspace, workspaceId.trim()));
      if (keepWorkbench) {
        try {
          layout?.selectPanel?.(workbenchPanelId);
        } catch {
        }
      }
      await promise;
      if (keepWorkbench && !isWorkbenchPanelActive()) {
        try {
          layout?.selectPanel?.(workbenchPanelId);
        } catch {
        }
      }
    };
    let nativeDefaultWorkspaceId = null;
    let inFlightInitializeDefault = null;
    const localWorkspaceListeners = /* @__PURE__ */ new Set();
    const notifyLocalWorkspaceListeners = () => {
      for (const listener of [...localWorkspaceListeners]) {
        try {
          listener();
        } catch {
        }
      }
    };
    const normalizeWorkspaceSummary = (item) => ({
      workspaceId: item.workspaceId,
      title: item.title,
      ...typeof item.path === "string" ? { path: item.path } : {},
      sessionIds: [...item.sessionIds ?? []]
    });
    const resolveDefaultWorkspaceIdFromSnapshot = (snapshot) => {
      if (!snapshot || snapshot.phase !== "ready" || snapshot.state === "error") return null;
      const items = Array.isArray(snapshot.items) ? snapshot.items : [];
      const hasWorkspace = (id) => typeof id === "string" && id.trim() !== "" && items.some((item) => item?.workspaceId === id.trim());
      if (typeof snapshot.defaultWorkspaceId === "string" && hasWorkspace(snapshot.defaultWorkspaceId)) {
        return snapshot.defaultWorkspaceId.trim();
      }
      if (nativeDefaultWorkspaceId && hasWorkspace(nativeDefaultWorkspaceId)) {
        return nativeDefaultWorkspaceId;
      }
      const byDefaultDir = items.find(isDefaultWorkspaceEntry);
      if (byDefaultDir && typeof byDefaultDir.workspaceId === "string" && byDefaultDir.workspaceId.trim()) {
        return byDefaultDir.workspaceId.trim();
      }
      return null;
    };
    const researchMaterials = {
      listWorkspaces: () => {
        const snapshot = workspaces?.list?.getSnapshot?.();
        if (!snapshot || snapshot.phase !== "ready" || snapshot.state === "error") throw new Error(translate("hbErrWorkspacesUnavailable"));
        return snapshot.items.map(normalizeWorkspaceSummary);
      },
      getWorkspacesState: () => {
        const snapshot = workspaces?.list?.getSnapshot?.();
        if (!snapshot) return { phase: "unavailable", items: [], defaultWorkspaceId: null };
        if (snapshot.state === "error") return { phase: "error", items: [], defaultWorkspaceId: null };
        if (snapshot.phase !== "ready") return { phase: "loading", items: [], defaultWorkspaceId: null };
        return {
          phase: "ready",
          items: (snapshot.items ?? []).map(normalizeWorkspaceSummary),
          defaultWorkspaceId: resolveDefaultWorkspaceIdFromSnapshot(snapshot)
        };
      },
      getDefaultWorkspaceId: () => researchMaterials.getWorkspacesState().defaultWorkspaceId ?? null,
      initializeDefault: async (signal) => {
        if (inFlightInitializeDefault) {
          return inFlightInitializeDefault;
        }
        const invoke = async () => {
          let raw = null;
          if (typeof workspaces?.initializeDefault === "function") {
            raw = await Promise.resolve(workspaces.initializeDefault(signal));
          } else {
            const remoteWorkspace = getRemoteWorkspace();
            if (remoteWorkspace && typeof remoteWorkspace.initializeDefault === "function") {
              const res = await Promise.resolve(remoteWorkspace.initializeDefault(signal));
              if (res && typeof res === "object" && "ok" in res) {
                if (!res.ok) return null;
                raw = res.value ?? null;
              } else {
                raw = res ?? null;
              }
            }
          }
          const ws = raw && typeof raw === "object" && "workspace" in raw ? raw.workspace : raw;
          if (!ws || typeof ws.workspaceId !== "string" || !ws.workspaceId.trim()) {
            return null;
          }
          const normalized = normalizeWorkspaceSummary(ws);
          const changed = nativeDefaultWorkspaceId !== normalized.workspaceId;
          nativeDefaultWorkspaceId = normalized.workspaceId;
          if (changed) notifyLocalWorkspaceListeners();
          return normalized;
        };
        const task = invoke().finally(() => {
          if (inFlightInitializeDefault === task) inFlightInitializeDefault = null;
        });
        inFlightInitializeDefault = task;
        return task;
      },
      subscribeWorkspaces: (listener) => {
        if (typeof listener !== "function") return () => {
        };
        localWorkspaceListeners.add(listener);
        const sub = workspaces?.list?.subscribe;
        const unsubHost = typeof sub === "function" ? sub.call(workspaces.list, listener) : () => {
        };
        return () => {
          localWorkspaceListeners.delete(listener);
          if (typeof unsubHost === "function") unsubHost();
        };
      },
      pickDirectory: async () => {
        const picker = uiWorkspace?.pickDirectory;
        if (typeof picker !== "function") return null;
        const picked = await Promise.resolve(picker.call(uiWorkspace));
        return typeof picked === "string" && picked.trim() ? picked.trim() : null;
      },
      createWorkspace: async (input) => {
        const rawPath = typeof input === "string" ? input.trim() : typeof input?.path === "string" ? input.path.trim() : "";
        const rawTitle = typeof input === "object" && input && typeof input.title === "string" ? input.title.trim() : "";
        if (!rawPath) throw new Error(translate("hbErrWorkspacePathRequired"));
        const snap = workspaces?.list?.getSnapshot?.();
        const existing = (snap?.items ?? []).find((item) => typeof item?.path === "string" && item.path === rawPath);
        if (existing?.workspaceId) {
          await openWorkspacePreservingPanel(existing.workspaceId).catch(() => {
          });
          return { workspaceId: existing.workspaceId, path: existing.path, title: existing.title, existed: true };
        }
        if (typeof workspaces?.create !== "function") throw new Error(translate("hbErrWorkspaceCreateUnsupported"));
        const created = await Promise.resolve(workspaces.create({ path: rawPath }));
        const workspaceId = created?.workspaceId;
        if (typeof workspaceId !== "string" || !workspaceId) {
          throw new Error(translate("hbErrWorkspaceCreateNoId"));
        }
        if (rawTitle && typeof workspaces?.rename === "function" && created?.title !== rawTitle) {
          await Promise.resolve(workspaces.rename(workspaceId, rawTitle)).catch(() => {
          });
        }
        await openWorkspacePreservingPanel(workspaceId).catch(() => {
        });
        return { workspaceId, path: rawPath, title: rawTitle || created?.title, existed: false };
      },
      openWorkspace: async (workspaceId) => {
        await openWorkspacePreservingPanel(workspaceId);
      },
      listFileReferences: async (workspaceId, query = "") => {
        const remoteFileRefs = getRemoteFileRefs();
        if (!remoteFileRefs || typeof remoteFileRefs.list !== "function") {
          return { available: false, reason: "unavailable", items: [] };
        }
        const sessionId = resolveWorkspaceSessionId(workspaceId);
        if (!sessionId) {
          return { available: false, reason: "no-session", items: [] };
        }
        try {
          const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(4e3) : void 0;
          const res = await remoteFileRefs.list(sessionId, String(query ?? ""), signal);
          const raw = res?.ok ? res.value : Array.isArray(res) ? res : [];
          const items = raw.filter((item) => item && typeof item.path === "string").map((item) => ({ path: item.path, kind: item.kind === "directory" ? "directory" : "file" }));
          return { available: true, items };
        } catch {
          return { available: false, reason: "error", items: [] };
        }
      },
      findWorkspaceMatches: async (workspaceId, name, isDirectory = false) => {
        const listed = await researchMaterials.listFileReferences(workspaceId, name);
        if (!listed.available) {
          return { status: "unmatched", candidates: [], ...listed.reason ? { reason: listed.reason } : {} };
        }
        return matchWorkspaceFileReferences(listed.items, name, isDirectory);
      }
    };
    const renameSession = async (sessionId, title) => {
      const sid = typeof sessionId === "string" ? sessionId.trim() : "";
      const nextTitle = typeof title === "string" ? title.trim() : "";
      if (!sid) throw new Error(translate("hbErrMissingSessionId"));
      if (!nextTitle) throw new Error(translate("renameFailed"));
      if (typeof sessions?.using !== "function") {
        const error = new Error(translate("hostMissingSessionRename"));
        error.code = "HOST_SESSION_RENAME_UNSUPPORTED";
        error.unsupported = true;
        throw error;
      }
      const result = await sessions.using(
        sid,
        { source: "workspaceOperation" },
        (reference) => reference.binding.session.rename(nextTitle)
      );
      if (result === null || result === void 0 || result.ok !== true) {
        throw new Error(result?.error?.message ?? translate("renameFailed"));
      }
    };
    const getLocale = () => {
      try {
        const snapshot = typeof locale?.getLocale === "function" ? locale.getLocale() : typeof locale?.getSnapshot === "function" ? locale.getSnapshot() : locale?.snapshot;
        return normalizeHostWorkbenchLocale(snapshot?.active ?? snapshot);
      } catch {
        return null;
      }
    };
    const setLocale = (nextLocale) => {
      const normalized = normalizeHostWorkbenchLocale(nextLocale);
      if (!normalized || typeof locale?.setLocale !== "function") return false;
      try {
        locale.setLocale(normalized);
        return true;
      } catch {
        return false;
      }
    };
    const subscribeLocale = (listener) => {
      if (typeof listener !== "function") return () => {
      };
      let active = true;
      let lastLocale = getLocale();
      const notify = (candidate) => {
        if (!active) return;
        const next = normalizeHostWorkbenchLocale(candidate) ?? getLocale();
        if (!next || next === lastLocale) return;
        lastLocale = next;
        listener(next);
      };
      const disposers = [];
      if (typeof onLocaleChange === "function") {
        try {
          const off = onLocaleChange((snapshot) => notify(snapshot?.active ?? snapshot));
          if (typeof off === "function") disposers.push(off);
        } catch {
        }
      }
      if (typeof locale?.subscribe === "function") {
        try {
          const off = locale.subscribe(() => notify(null));
          if (typeof off === "function") disposers.push(off);
        } catch {
        }
      }
      return () => {
        if (!active) return;
        active = false;
        for (const off of disposers) {
          try {
            off();
          } catch {
          }
        }
      };
    };
    const cuaListeners = /* @__PURE__ */ new Set();
    const cuaSessionWatchers = /* @__PURE__ */ new Map();
    const cuaStreamedAppsBySession = /* @__PURE__ */ new Map();
    const cuaApprovalSeenAt = /* @__PURE__ */ new Map();
    let cuaHostActiveApps = [];
    let cuaAllowedApps = [];
    let cuaBlockedApps = [];
    let cuaPersistentAvailable = false;
    let cuaSystemStatus = null;
    let cuaAvailable = false;
    let cuaLoading = false;
    let cuaError = null;
    let cuaStatusSub = null;
    let cuaStatusBoundSource = null;
    let cuaPendingInteractionsSub = null;
    const unwrapRemoteValue = (res) => {
      if (res && typeof res === "object" && "ok" in res) {
        if (!res.ok) {
          const msg = res.error?.message ?? "CUA remote call failed";
          throw new Error(msg);
        }
        return res.value;
      }
      return res;
    };
    const collectCuaPendingApprovals = () => {
      const byKey = /* @__PURE__ */ new Map();
      const ingestInteraction = (sessionId, interaction) => {
        if (!interaction || typeof interaction !== "object") return;
        const cuaApproval = classifyCuaPendingInteraction(interaction);
        if (!cuaApproval) return;
        const question = readQuestionSnapshot(interaction);
        const answerable = question ? isQuestionChannelAnswerable(question) : interaction.answerable === true;
        if (!answerable) return;
        const sid = typeof interaction.sessionId === "string" && interaction.sessionId.trim() ? interaction.sessionId.trim() : sessionId;
        const key = typeof interaction.key === "string" && interaction.key.trim() ? interaction.key.trim() : `${cuaApproval.approvalType}:${sid}:${interaction.callId ?? ""}`;
        if (!cuaApprovalSeenAt.has(key)) {
          cuaApprovalSeenAt.set(key, Date.now());
        }
        byKey.set(key, {
          key,
          kind: interaction.kind === "question" ? "question" : "approval",
          approvalType: cuaApproval.approvalType,
          sessionId: sid,
          appName: cuaApproval.appName,
          toolName: cuaApproval.toolName,
          callId: typeof interaction.callId === "string" ? interaction.callId : null,
          reason: typeof interaction.reason === "string" && interaction.reason.trim() ? interaction.reason.trim() : interaction.questions?.[0]?.question ?? null,
          createdAt: cuaApprovalSeenAt.get(key) ?? Date.now()
        });
      };
      const statusSrc = resolveSessionStatusSource();
      if (statusSrc) {
        try {
          const map = statusSrc.getSnapshot?.();
          if (map && typeof map.entries === "function") {
            for (const [sid, entry] of map.entries()) {
              ingestInteraction(sid, entry?.pendingInteraction);
            }
          }
        } catch {
        }
      }
      try {
        const pendingMap = uiSession?.pendingInteractions?.getSnapshot?.();
        if (pendingMap && typeof pendingMap.entries === "function") {
          for (const [sid, interaction] of pendingMap.entries()) {
            ingestInteraction(sid, interaction);
          }
        }
      } catch {
      }
      for (const key of [...cuaApprovalSeenAt.keys()]) {
        if (!byKey.has(key)) cuaApprovalSeenAt.delete(key);
      }
      return [...byKey.values()].sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key));
    };
    const mergeActiveCuaApps = () => {
      const byKey = /* @__PURE__ */ new Map();
      for (const app of cuaHostActiveApps) {
        if (!app || typeof app.sessionId !== "string" || typeof app.appId !== "string") continue;
        byKey.set(`${app.sessionId}:${app.appId}`, { ...app });
      }
      for (const [sessionId, apps] of cuaStreamedAppsBySession.entries()) {
        for (const app of apps ?? []) {
          if (!app || typeof app.appId !== "string") continue;
          byKey.set(`${sessionId}:${app.appId}`, {
            sessionId,
            appId: app.appId,
            appName: typeof app.appName === "string" && app.appName.trim() ? app.appName.trim() : app.appId,
            lastUsedAt: Number.isFinite(app.lastUsedAt) ? app.lastUsedAt : 0,
            status: app.status === "running" || app.status === "done" ? app.status : "inactive"
          });
        }
      }
      return [...byKey.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.appName.localeCompare(b.appName));
    };
    const buildCuaSnapshot = () => {
      const remoteCua = getRemoteCuaAccess();
      return Object.freeze({
        available: Boolean(remoteCua) || cuaAvailable,
        // Permanently hard-locked read-only policy (ADR-0040 §1)
        blockSystemInput: true,
        systemInputWritable: false,
        activeApps: Object.freeze(mergeActiveCuaApps()),
        pendingApprovals: Object.freeze(collectCuaPendingApprovals()),
        allowedApps: Object.freeze([...cuaAllowedApps]),
        blockedApps: Object.freeze([...cuaBlockedApps]),
        persistentAvailable: cuaPersistentAvailable,
        systemStatus: cuaSystemStatus,
        loading: cuaLoading,
        error: cuaError
      });
    };
    let cuaCachedSnapshot = buildCuaSnapshot();
    const emitCuaSnapshot = () => {
      cuaCachedSnapshot = buildCuaSnapshot();
      for (const listener of [...cuaListeners]) {
        try {
          listener();
        } catch {
        }
      }
    };
    const rebindCuaStatusWatchers = () => {
      if (cuaListeners.size === 0) {
        if (cuaStatusSub) {
          try {
            cuaStatusSub();
          } catch {
          }
          cuaStatusSub = null;
          cuaStatusBoundSource = null;
        }
        if (cuaPendingInteractionsSub) {
          try {
            cuaPendingInteractionsSub();
          } catch {
          }
          cuaPendingInteractionsSub = null;
        }
        return;
      }
      const nextSrc = resolveSessionStatusSource();
      if (nextSrc !== cuaStatusBoundSource) {
        try {
          cuaStatusSub?.();
        } catch {
        }
        cuaStatusSub = null;
        cuaStatusBoundSource = nextSrc;
        if (cuaStatusBoundSource && typeof cuaStatusBoundSource.subscribe === "function") {
          cuaStatusSub = cuaStatusBoundSource.subscribe(() => {
            emitCuaSnapshot();
          });
        }
      }
      if (!cuaPendingInteractionsSub && typeof uiSession?.pendingInteractions?.subscribe === "function") {
        try {
          cuaPendingInteractionsSub = uiSession.pendingInteractions.subscribe(() => {
            emitCuaSnapshot();
          });
        } catch {
        }
      }
      emitCuaSnapshot();
    };
    activeStatusObservers.add(rebindCuaStatusWatchers);
    const normalizeGrantList = (raw) => Array.isArray(raw) ? raw.filter((item) => item && typeof item.id === "string" && typeof item.name === "string").map((item) => ({
      id: item.id,
      name: item.name,
      ...typeof item.executablePath === "string" ? { executablePath: item.executablePath } : {},
      ...typeof item.iconPath === "string" ? { iconPath: item.iconPath } : {}
    })) : [];
    const cua = {
      getSnapshot: () => cuaCachedSnapshot,
      subscribe: (listener) => {
        if (typeof listener !== "function") return () => {
        };
        const wasEmpty = cuaListeners.size === 0;
        cuaListeners.add(listener);
        if (wasEmpty) {
          rebindCuaStatusWatchers();
        }
        return () => {
          cuaListeners.delete(listener);
          if (cuaListeners.size === 0) {
            rebindCuaStatusWatchers();
          }
        };
      },
      watchSessionApps: (sessionId) => {
        const sid = typeof sessionId === "string" ? sessionId.trim() : "";
        if (!sid) return () => {
        };
        const existing = cuaSessionWatchers.get(sid);
        if (existing) {
          existing.refs += 1;
          return () => {
            existing.refs -= 1;
            if (existing.refs <= 0) {
              existing.stop();
              cuaSessionWatchers.delete(sid);
              cuaStreamedAppsBySession.delete(sid);
              emitCuaSnapshot();
            }
          };
        }
        const ac = typeof AbortController === "function" ? new AbortController() : null;
        let stopped = false;
        const entry = {
          refs: 1,
          stop: () => {
            stopped = true;
            ac?.abort();
          }
        };
        cuaSessionWatchers.set(sid, entry);
        const remoteCua = getRemoteCuaAccess();
        if (remoteCua && typeof remoteCua.sessionApps === "function") {
          void (async () => {
            try {
              const iterable = remoteCua.sessionApps(sid, ac?.signal);
              for await (const apps of iterable) {
                if (stopped || ac?.signal?.aborted) break;
                cuaStreamedAppsBySession.set(sid, Array.isArray(apps) ? apps : []);
                emitCuaSnapshot();
              }
            } catch {
            }
          })();
        }
        return () => {
          entry.refs -= 1;
          if (entry.refs <= 0) {
            entry.stop();
            cuaSessionWatchers.delete(sid);
            cuaStreamedAppsBySession.delete(sid);
            emitCuaSnapshot();
          }
        };
      },
      refresh: async () => {
        cuaLoading = true;
        cuaError = null;
        emitCuaSnapshot();
        try {
          const remoteCua = getRemoteCuaAccess();
          if (remoteCua) {
            cuaAvailable = true;
            const [appsRes, sysRes] = await Promise.allSettled([
              typeof remoteCua.applications === "function" ? remoteCua.applications() : Promise.resolve(null),
              typeof remoteCua.systemStatus === "function" ? remoteCua.systemStatus() : Promise.resolve(null)
            ]);
            if (appsRes.status === "fulfilled" && appsRes.value !== null) {
              const appsState = unwrapRemoteValue(appsRes.value);
              cuaAllowedApps = normalizeGrantList(appsState?.allowedApps);
              cuaBlockedApps = normalizeGrantList(appsState?.blockedApps);
              cuaPersistentAvailable = Boolean(appsState?.persistentAvailable);
            }
            if (sysRes.status === "fulfilled" && sysRes.value !== null) {
              cuaSystemStatus = unwrapRemoteValue(sysRes.value) ?? null;
            }
          }
          if (typeof fetchImpl === "function") {
            try {
              const res = await fetchImpl("/thoughtdag/api/cua/status", { method: "GET" });
              if (res?.ok) {
                const data = await res.json();
                if (data && typeof data === "object") {
                  if (typeof data.available === "boolean" && !remoteCua) {
                    cuaAvailable = data.available;
                  }
                  if (Array.isArray(data.activeApps)) {
                    cuaHostActiveApps = data.activeApps;
                  }
                  if (!remoteCua && data.applications) {
                    cuaAllowedApps = normalizeGrantList(data.applications.allowedApps);
                    cuaBlockedApps = normalizeGrantList(data.applications.blockedApps);
                    cuaPersistentAvailable = Boolean(data.applications.persistentAvailable);
                  }
                  if (!remoteCua && data.systemStatus !== void 0) {
                    cuaSystemStatus = data.systemStatus ?? null;
                  }
                }
              }
            } catch {
            }
          }
        } catch (error) {
          cuaError = error instanceof Error ? error.message : String(error);
        } finally {
          cuaLoading = false;
          emitCuaSnapshot();
        }
        return cuaCachedSnapshot;
      },
      revoke: async (appId) => {
        const id = typeof appId === "string" ? appId.trim() : "";
        if (!id) return { ok: false, revokedIds: [] };
        const remoteCua = getRemoteCuaAccess();
        if (remoteCua && typeof remoteCua.revoke === "function") {
          unwrapRemoteValue(await remoteCua.revoke(id));
        } else if (typeof fetchImpl === "function") {
          const res = await fetchImpl("/thoughtdag/api/cua/revoke", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ appId: id })
          });
          if (!res?.ok) throw new Error(`revoke failed (${res?.status ?? "error"})`);
        }
        cuaAllowedApps = cuaAllowedApps.filter((item) => item.id !== id);
        cuaHostActiveApps = cuaHostActiveApps.map((item) => item.appId === id ? { ...item, status: "inactive" } : item);
        for (const [sid, list] of cuaStreamedAppsBySession.entries()) {
          cuaStreamedAppsBySession.set(
            sid,
            list.map((item) => item.appId === id ? { ...item, status: "inactive" } : item)
          );
        }
        emitCuaSnapshot();
        return { ok: true, revokedIds: [id] };
      },
      revokeAll: async () => {
        const targetIds = /* @__PURE__ */ new Set();
        for (const app of cuaAllowedApps) targetIds.add(app.id);
        for (const app of mergeActiveCuaApps()) {
          if (app.status !== "inactive") targetIds.add(app.appId);
        }
        const remoteCua = getRemoteCuaAccess();
        if (remoteCua && typeof remoteCua.applications === "function") {
          try {
            const appsState = unwrapRemoteValue(await remoteCua.applications());
            for (const app of normalizeGrantList(appsState?.allowedApps)) {
              targetIds.add(app.id);
            }
          } catch {
          }
        }
        const revokedIds = [];
        const failedIds = [];
        if (remoteCua && typeof remoteCua.revoke === "function") {
          for (const id of targetIds) {
            try {
              unwrapRemoteValue(await remoteCua.revoke(id));
              revokedIds.push(id);
            } catch {
              failedIds.push(id);
            }
          }
        }
        if (typeof fetchImpl === "function") {
          try {
            const res = await fetchImpl("/thoughtdag/api/cua/revoke", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ all: true })
            });
            if (res?.ok) {
              const body = await res.json();
              for (const id of Array.isArray(body?.revokedIds) ? body.revokedIds : []) {
                if (!revokedIds.includes(id)) revokedIds.push(id);
              }
            }
          } catch {
          }
        }
        cuaAllowedApps = [];
        cuaHostActiveApps = cuaHostActiveApps.map((item) => ({ ...item, status: "inactive" }));
        for (const [sid, list] of cuaStreamedAppsBySession.entries()) {
          cuaStreamedAppsBySession.set(sid, list.map((item) => ({ ...item, status: "inactive" })));
        }
        emitCuaSnapshot();
        return { ok: failedIds.length === 0, revokedIds, failedIds };
      },
      openSettings: async (permission, localeCode = "zh") => {
        if (!ALLOWED_CUA_PERMISSION_TARGETS.has(permission)) return false;
        const normalizedLocale = localeCode === "en" ? "en" : "zh";
        const remoteCua = getRemoteCuaAccess();
        if (remoteCua && typeof remoteCua.openSettings === "function") {
          unwrapRemoteValue(await remoteCua.openSettings(permission, normalizedLocale));
          return true;
        }
        if (typeof fetchImpl === "function") {
          const res = await fetchImpl("/thoughtdag/api/cua/open-settings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ permission, locale: normalizedLocale })
          });
          return Boolean(res?.ok);
        }
        return false;
      },
      requestPermission: async (permission, localeCode = "zh") => {
        if (!ALLOWED_CUA_PERMISSION_TARGETS.has(permission)) return null;
        const normalizedLocale = localeCode === "en" ? "en" : "zh";
        const remoteCua = getRemoteCuaAccess();
        if (remoteCua && typeof remoteCua.requestPermission === "function") {
          const nextStatus = unwrapRemoteValue(await remoteCua.requestPermission(permission, normalizedLocale));
          cuaSystemStatus = nextStatus ?? null;
          emitCuaSnapshot();
          return cuaSystemStatus;
        }
        if (typeof fetchImpl === "function") {
          const res = await fetchImpl("/thoughtdag/api/cua/request-permission", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ permission, locale: normalizedLocale })
          });
          if (res?.ok) {
            const data = await res.json();
            cuaSystemStatus = data?.systemStatus ?? null;
            emitCuaSnapshot();
            return cuaSystemStatus;
          }
        }
        return null;
      }
    };
    const syncCuaAccess = () => {
      cuaAvailable = Boolean(getRemoteCuaAccess());
      emitCuaSnapshot();
    };
    const hostApi = {
      openSession,
      currentSession,
      renameSession,
      canvasExecution,
      researchMaterials,
      cua,
      getLocale,
      setLocale,
      subscribeLocale,
      openWorkbench: () => layout?.selectPanel?.(workbenchPanelId),
      openModelConnection: (options) => openModelConnectionImpl(options),
      canOpenDshSettings: () => typeof openDshSettingsImpl === "function",
      openDshSettings: (sectionId) => {
        if (typeof openDshSettingsImpl !== "function") return false;
        openDshSettingsImpl(sectionId);
        return true;
      },
      getModelConnectionSummary: () => readModelConnectionSummaryImpl()
    };
    return {
      currentSession,
      openSession,
      renameSession,
      getLocale,
      setLocale,
      subscribeLocale,
      isWorkbenchPanelActive,
      openWorkspacePreservingPanel,
      resolveWorkspaceSessionId,
      canvasExecution,
      researchMaterials,
      cua,
      hostApi,
      bindModelConnection,
      bindHostSettings,
      syncSessionStatus,
      syncCuaAccess
    };
  }

  // dsh/client-src/model-connection.mjs
  var MAGPIE_ROUTE_ID = "magpie";
  var MAGPIE_DEFAULT_KEY_REF = "MAGPIE_API_KEY";
  var MAGPIE_OWNED_KEY_REFS = /* @__PURE__ */ new Set(["MAGPIE_API_KEY", "MAGPIE_GATEWAY_KEY"]);
  var MAGPIE_PROTOCOLS = Object.freeze(["openai-completions", "openai-responses", "anthropic-messages"]);
  var MAGPIE_CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
  var MAGPIE_PRINTABLE_ASCII_RE = /^[\x21-\x7E]+$/;
  var MAGPIE_ENV_LINE_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
  var ACCOUNT_CLIENT_VERSION = "0.3.0-rc.4";
  var WAITING_ACCOUNT_PHASES = /* @__PURE__ */ new Set(["initializing", "waiting-browser", "exchanging", "committing"]);
  function describeError(error) {
    if (error instanceof Error) return error.message;
    if (error !== null && typeof error === "object" && typeof error.message === "string") return error.message;
    return String(error);
  }
  function resolveAccountCallbackOrigin({ streamBaseUrl = null, locationOrigin = null } = {}) {
    if (typeof streamBaseUrl === "string" && streamBaseUrl.trim()) {
      try {
        const parsed = new URL(streamBaseUrl);
        if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")) {
          return parsed.origin;
        }
      } catch {
      }
    }
    return typeof locationOrigin === "string" && locationOrigin ? locationOrigin : "http://127.0.0.1";
  }
  function buildAuthorizeUrlWithTheme(rawUrl, colorScheme = "light") {
    try {
      const parsed = new URL(rawUrl);
      parsed.searchParams.set("theme", colorScheme === "dark" ? "dark" : "light");
      return parsed.href;
    } catch {
      return rawUrl;
    }
  }
  function normalizeMagpieBaseUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      if (!parsed.host) return null;
      return trimmed;
    } catch {
      return null;
    }
  }
  function validateMagpieApiKey(raw) {
    if (typeof raw !== "string") return { ok: false, empty: true };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: false, empty: true };
    if (!MAGPIE_PRINTABLE_ASCII_RE.test(trimmed)) return { ok: false, empty: false };
    if (MAGPIE_ENV_LINE_RE.test(trimmed)) return { ok: false, empty: false };
    if (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return { ok: false, empty: false };
    }
    return { ok: true, value: trimmed };
  }
  function parseManualModelIds(raw) {
    if (typeof raw !== "string" || !raw.trim()) return [];
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const piece of raw.split(/[,\n]+/)) {
      const id = piece.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }
  function mergeMagpieModels({ discovered = [], existingModels = [], manualIds = [] } = {}) {
    const existingById = /* @__PURE__ */ new Map();
    for (const item of Array.isArray(existingModels) ? existingModels : []) {
      if (item && typeof item === "object" && typeof item.id === "string" && item.id.trim()) {
        existingById.set(item.id.trim(), { ...item, id: item.id.trim() });
      }
    }
    if (manualIds.length > 0) {
      return manualIds.map((id) => existingById.get(id) ? { ...existingById.get(id) } : { id });
    }
    const merged = [];
    const seen = /* @__PURE__ */ new Set();
    for (const candidate of Array.isArray(discovered) ? discovered : []) {
      if (!candidate || typeof candidate !== "object" || typeof candidate.id !== "string") continue;
      const id = candidate.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const base = {
        id,
        ...typeof candidate.name === "string" && candidate.name.trim() ? { name: candidate.name.trim() } : {},
        ...typeof candidate.contextWindow === "number" && candidate.contextWindow > 0 ? { contextWindow: candidate.contextWindow } : {},
        ...typeof candidate.maxTokens === "number" && candidate.maxTokens > 0 ? { maxTokens: candidate.maxTokens } : {},
        ...Array.isArray(candidate.inputModalities) && candidate.inputModalities.length > 0 ? { input: [...candidate.inputModalities] } : {}
      };
      const existing = existingById.get(id);
      merged.push(existing ? { ...base, ...existing, id } : base);
    }
    return merged;
  }
  function parseMagpieSettingsDocument(docValue) {
    const writable = docValue?.writable !== false;
    const namespaces = Array.isArray(docValue?.namespaces) ? docValue.namespaces : [];
    const piNs = namespaces.find((ns) => ns?.ns === "llm-pi-ai");
    const defaultNs = namespaces.find((ns) => ns?.ns === "agent-default-model");
    const agentDefaultRevision = defaultNs?.revision;
    const providers = piNs?.value && typeof piNs.value === "object" && piNs.value.providers && typeof piNs.value.providers === "object" ? piNs.value.providers : {};
    const rawMagpie = providers[MAGPIE_ROUTE_ID];
    if (rawMagpie && typeof rawMagpie === "object") {
      const apiKeyEnv = typeof rawMagpie.apiKeyEnv === "string" && MAGPIE_CREDENTIAL_REF_RE.test(rawMagpie.apiKeyEnv.trim()) ? rawMagpie.apiKeyEnv.trim() : MAGPIE_DEFAULT_KEY_REF;
      const models = Array.isArray(rawMagpie.models) ? rawMagpie.models : [];
      const baseURL = typeof rawMagpie.baseURL === "string" ? rawMagpie.baseURL.trim() : "";
      const api = typeof rawMagpie.api === "string" && MAGPIE_PROTOCOLS.includes(rawMagpie.api) ? rawMagpie.api : "openai-completions";
      return {
        writable,
        agentDefaultRevision,
        magpieState: {
          connected: Boolean(baseURL && models.length > 0),
          baseURL,
          api,
          apiKeyEnv,
          keyConfigured: false,
          models,
          rawProfile: rawMagpie,
          revision: piNs?.revision,
          allProviders: providers
        }
      };
    }
    return {
      writable,
      agentDefaultRevision,
      magpieState: {
        connected: false,
        baseURL: "",
        api: "openai-completions",
        apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
        keyConfigured: false,
        models: [],
        rawProfile: null,
        revision: piNs?.revision,
        allProviders: providers
      }
    };
  }
  function isMagpieKeySharedWithSibling(allProviders, keyRef) {
    if (!allProviders || typeof allProviders !== "object" || !keyRef) return false;
    return Object.entries(allProviders).some(
      ([routeId, profile]) => routeId !== MAGPIE_ROUTE_ID && profile && typeof profile === "object" && profile.apiKeyEnv === keyRef
    );
  }
  function createModelConnectionController(adapter = {}) {
    const {
      getRemoteSettings = () => null,
      getRemoteCredentials = () => null,
      getRemoteLlm = () => null,
      getRemoteAccount = () => null,
      getRemoteModels = () => null,
      getRemoteSession = () => null,
      openRemoteStream = null,
      getModelCatalog = async () => ({ models: [] }),
      getActiveLocale = () => "zh-CN",
      getColorScheme = () => "light",
      isDesktop = () => false,
      resolveCallbackOrigin = () => "http://127.0.0.1",
      openExternalWindow = () => null,
      emitChanged = () => {
      }
    } = adapter;
    let state = {
      loaded: false,
      writable: true,
      modalOpen: false,
      modalTab: "magpie",
      onboardingActive: false,
      hasAnyAvailableModel: false,
      magpie: {
        connected: false,
        baseURL: "",
        api: "openai-completions",
        apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
        keyConfigured: false,
        models: [],
        rawProfile: null,
        revision: void 0,
        allProviders: {}
      },
      agentDefaultRevision: void 0,
      deepseek: {
        available: Boolean(getRemoteAccount()),
        view: null,
        signedIn: false,
        profileLabel: null,
        startError: null
      }
    };
    const listeners = /* @__PURE__ */ new Set();
    const publish = (patch) => {
      state = typeof patch === "function" ? patch(state) : { ...state, ...patch };
      for (const listener of listeners) {
        try {
          listener();
        } catch {
        }
      }
    };
    let refreshSeq = 0;
    let pendingPopup = null;
    let trackedAttemptId = null;
    let openedAttemptId = null;
    let accountStreamDispose = null;
    let accountStreamStarted = false;
    let profileSeq = 0;
    const buildClientMeta = () => ({
      version: ACCOUNT_CLIENT_VERSION,
      locale: getActiveLocale() || "zh-CN",
      timezoneOffsetSeconds: -(/* @__PURE__ */ new Date()).getTimezoneOffset() * 60
    });
    const authorizeUrlWithTheme = (rawUrl) => buildAuthorizeUrlWithTheme(rawUrl, getColorScheme());
    const closePendingPopup = () => {
      try {
        pendingPopup?.close?.();
      } catch {
      }
      pendingPopup = null;
    };
    const handleAttemptNavigation = (view) => {
      const attempt = view?.attempt;
      if (!attempt) return;
      if (attempt.id !== trackedAttemptId) return;
      if (attempt.phase === "failed" || attempt.phase === "expired" || attempt.phase === "cancelled") {
        closePendingPopup();
        trackedAttemptId = null;
        openedAttemptId = null;
        return;
      }
      if (attempt.phase === "succeeded") {
        if (openedAttemptId !== attempt.id) closePendingPopup();
        pendingPopup = null;
        trackedAttemptId = null;
        openedAttemptId = null;
        return;
      }
      if (attempt.authorizeUrl && openedAttemptId !== attempt.id) {
        openedAttemptId = attempt.id;
        const targetUrl = authorizeUrlWithTheme(attempt.authorizeUrl);
        if (pendingPopup && !pendingPopup.closed) {
          try {
            pendingPopup.location.replace(targetUrl);
          } catch {
            try {
              openExternalWindow(targetUrl, "_blank", "noopener,noreferrer");
            } catch {
            }
          }
        } else {
          try {
            openExternalWindow(targetUrl, "_blank", "noopener,noreferrer");
          } catch {
          }
        }
      }
    };
    const refreshDeepSeekProfile = async () => {
      const remoteAccount = getRemoteAccount();
      if (!remoteAccount || typeof remoteAccount.getProfile !== "function") return;
      const seq = ++profileSeq;
      try {
        const res = await remoteAccount.getProfile(buildClientMeta());
        if (seq !== profileSeq) return;
        if (res?.ok && res.value?.status === "ready") {
          const label = res.value.value?.name || res.value.value?.contact || null;
          publish((prev) => ({
            ...prev,
            deepseek: { ...prev.deepseek, profileLabel: label }
          }));
        }
      } catch {
      }
    };
    const applyAccountView = (view, { fromStream = false } = {}) => {
      if (!view || typeof view !== "object") return;
      const prevView = state.deepseek.view;
      const wasSignedIn = prevView?.status === "credential-stored";
      const nowSignedIn = view.status === "credential-stored";
      const newlySucceeded = nowSignedIn && view.attempt?.phase === "succeeded" && prevView?.attempt?.phase !== "succeeded";
      handleAttemptNavigation(view);
      publish((prev) => ({
        ...prev,
        hasAnyAvailableModel: prev.hasAnyAvailableModel || nowSignedIn,
        deepseek: {
          ...prev.deepseek,
          available: true,
          view,
          signedIn: nowSignedIn,
          profileLabel: nowSignedIn ? prev.deepseek.profileLabel : null,
          startError: WAITING_ACCOUNT_PHASES.has(view.attempt?.phase) ? null : prev.deepseek.startError
        }
      }));
      if (nowSignedIn && (!wasSignedIn || !state.deepseek.profileLabel)) {
        void refreshDeepSeekProfile();
      }
      if (newlySucceeded) {
        void (async () => {
          try {
            const remoteModels = getRemoteModels();
            if (typeof remoteModels?.initializeDefaultModel === "function") {
              await remoteModels.initializeDefaultModel();
            } else {
              const remoteSession = getRemoteSession();
              if (typeof remoteSession?.initializeDefaultModel === "function") {
                await remoteSession.initializeDefaultModel();
              }
            }
          } catch {
          }
          await refresh();
          emitChanged();
        })();
      } else if (fromStream && wasSignedIn !== nowSignedIn) {
        void refresh();
        emitChanged();
      }
    };
    const startAccountStream = () => {
      const remoteAccount = getRemoteAccount();
      if (accountStreamStarted || !remoteAccount) return;
      accountStreamStarted = true;
      publish((prev) => ({ ...prev, deepseek: { ...prev.deepseek, available: true } }));
      const stream = typeof openRemoteStream === "function" && typeof remoteAccount.watch === "function" ? openRemoteStream({
        name: "phytory-account",
        open: (signal) => remoteAccount.watch(signal),
        ended: () => new Error("account stream ended")
      }) : null;
      if (stream) {
        let stopped = false;
        accountStreamDispose = () => {
          stopped = true;
          try {
            return stream.dispose();
          } catch {
            return void 0;
          }
        };
        void (async () => {
          try {
            for await (const frame of stream) {
              if (stopped) break;
              const rawValue = frame?.value;
              const view = rawValue && typeof rawValue === "object" && "state" in rawValue ? rawValue.state : rawValue;
              if (view) {
                applyAccountView(view, { fromStream: true });
              }
              try {
                frame.accept();
              } catch {
              }
            }
          } catch {
          }
        })();
      } else if (typeof remoteAccount.getState === "function") {
        void remoteAccount.getState().then((res) => {
          if (res?.ok && res.value) applyAccountView(res.value);
        }).catch(() => {
        });
      }
    };
    const refresh = async () => {
      const seq = ++refreshSeq;
      let writable = true;
      let magpieState = {
        connected: false,
        baseURL: "",
        api: "openai-completions",
        apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
        keyConfigured: false,
        models: [],
        rawProfile: null,
        revision: void 0,
        allProviders: {}
      };
      let agentDefaultRevision;
      let hasAnyModel = false;
      const remoteSettings = getRemoteSettings();
      try {
        if (remoteSettings && typeof remoteSettings.describe === "function") {
          const desc = await remoteSettings.describe();
          if (desc?.ok && desc.value) {
            const parsed = parseMagpieSettingsDocument(desc.value);
            writable = parsed.writable;
            magpieState = parsed.magpieState;
            agentDefaultRevision = parsed.agentDefaultRevision;
          }
        }
      } catch {
      }
      const remoteCredentials = getRemoteCredentials();
      try {
        if (remoteCredentials && typeof remoteCredentials.describe === "function") {
          const refToCheck = magpieState.apiKeyEnv || MAGPIE_DEFAULT_KEY_REF;
          const credRes = await remoteCredentials.describe([refToCheck]);
          if (credRes?.ok && credRes.value && credRes.value[refToCheck]) {
            magpieState.keyConfigured = Boolean(credRes.value[refToCheck].configured);
          }
        }
      } catch {
      }
      try {
        const catalog = await getModelCatalog();
        if (Array.isArray(catalog?.models) && catalog.models.length > 0) {
          hasAnyModel = true;
        }
      } catch {
      }
      const remoteAccount = getRemoteAccount();
      if (remoteAccount && !state.deepseek.view && typeof remoteAccount.getState === "function") {
        try {
          const accRes = await remoteAccount.getState();
          if (accRes?.ok && accRes.value) {
            applyAccountView(accRes.value);
          }
        } catch {
        }
      }
      if (seq !== refreshSeq) return;
      const dsSignedIn = Boolean(state.deepseek.signedIn);
      publish((prev) => ({
        ...prev,
        loaded: true,
        writable,
        hasAnyAvailableModel: hasAnyModel || magpieState.connected || dsSignedIn,
        magpie: magpieState,
        agentDefaultRevision,
        deepseek: {
          ...prev.deepseek,
          available: Boolean(remoteAccount)
        }
      }));
    };
    const saveMagpie = async ({ baseURL, apiKeyDraft, api, manualModelsText, forceRefresh = false }) => {
      const normalizedUrl = normalizeMagpieBaseUrl(baseURL);
      if (!normalizedUrl) return { ok: false, errorKey: "mcErrUrlRequired" };
      const remoteSettings = getRemoteSettings();
      if (!remoteSettings || typeof remoteSettings.describe !== "function" || typeof remoteSettings.mutate !== "function") {
        return { ok: false, errorKey: "mcErrSettingsUnavailable" };
      }
      const hasKeyDraft = typeof apiKeyDraft === "string" && apiKeyDraft.trim().length > 0;
      let validatedKey = null;
      if (hasKeyDraft) {
        const check = validateMagpieApiKey(apiKeyDraft);
        if (!check.ok) return { ok: false, errorKey: "mcErrKeyInvalid" };
        validatedKey = check.value;
      } else if (!state.magpie.keyConfigured) {
        return { ok: false, errorKey: "mcErrKeyRequired" };
      }
      await refresh();
      if (!state.writable) return { ok: false, errorKey: "mcErrReadOnly" };
      const catalogBefore = await getModelCatalog().catch(() => ({ models: [] }));
      const hadAnyModelBefore = Array.isArray(catalogBefore?.models) && catalogBefore.models.length > 0;
      const selectedApi = MAGPIE_PROTOCOLS.includes(api) ? api : "openai-completions";
      const manualIds = parseManualModelIds(manualModelsText);
      const existingProfile = state.magpie.rawProfile && typeof state.magpie.rawProfile === "object" ? state.magpie.rawProfile : null;
      const existingModels = Array.isArray(existingProfile?.models) ? existingProfile.models : [];
      const keyRef = typeof existingProfile?.apiKeyEnv === "string" && MAGPIE_CREDENTIAL_REF_RE.test(existingProfile.apiKeyEnv.trim()) ? existingProfile.apiKeyEnv.trim() : MAGPIE_DEFAULT_KEY_REF;
      let finalModels = [];
      if (manualIds.length > 0 && !forceRefresh) {
        finalModels = mergeMagpieModels({ existingModels, manualIds });
      } else {
        const remoteLlm = getRemoteLlm();
        if (!remoteLlm || typeof remoteLlm.discoverModels !== "function") {
          if (existingModels.length > 0 && !forceRefresh) {
            finalModels = existingModels;
          } else {
            return { ok: false, discoverFailed: true, errorKey: "mcErrDiscoverEmpty" };
          }
        } else {
          const probeRequest = {
            ...existingProfile ? { provider: MAGPIE_ROUTE_ID } : {},
            baseURL: normalizedUrl,
            api: selectedApi,
            ...validatedKey ? { apiKey: validatedKey } : {}
          };
          let discoveredRes;
          try {
            discoveredRes = await remoteLlm.discoverModels("llm-pi-ai", probeRequest);
          } catch (error) {
            return { ok: false, discoverFailed: true, errorDetail: describeError(error) };
          }
          if (!discoveredRes?.ok) {
            return {
              ok: false,
              discoverFailed: true,
              errorDetail: discoveredRes?.error?.message || describeError(discoveredRes?.error || "discovery failed")
            };
          }
          const discovered = Array.isArray(discoveredRes.value) ? discoveredRes.value : [];
          if (discovered.length === 0) {
            return { ok: false, discoverFailed: true, errorKey: "mcErrDiscoverEmpty" };
          }
          finalModels = mergeMagpieModels({ discovered, existingModels });
        }
      }
      if (finalModels.length === 0) {
        return { ok: false, discoverFailed: true, errorKey: "mcErrDiscoverEmpty" };
      }
      const nextProfile = {
        ...existingProfile ? { ...existingProfile } : {},
        displayName: typeof existingProfile?.displayName === "string" && existingProfile.displayName.trim() ? existingProfile.displayName.trim() : "Magpie",
        apiKeyEnv: keyRef,
        api: selectedApi,
        baseURL: normalizedUrl,
        models: finalModels
      };
      const mutateRes = await remoteSettings.mutate(
        "llm-pi-ai",
        [{ op: "set", path: ["providers", MAGPIE_ROUTE_ID], value: nextProfile }],
        state.magpie.revision
      );
      if (!mutateRes?.ok) {
        return {
          ok: false,
          errorDetail: mutateRes?.error?.message || describeError(mutateRes?.error || "settings mutate failed")
        };
      }
      if (validatedKey) {
        const remoteCredentials = getRemoteCredentials();
        if (!remoteCredentials || typeof remoteCredentials.set !== "function") {
          return { ok: false, errorKey: "mcErrSettingsUnavailable" };
        }
        const credRes = await remoteCredentials.set(keyRef, validatedKey);
        if (!credRes?.ok) {
          return {
            ok: false,
            errorDetail: credRes?.error?.message || describeError(credRes?.error || "credentials set failed")
          };
        }
      }
      if (!hadAnyModelBefore && finalModels[0]?.id && state.agentDefaultRevision !== void 0) {
        try {
          await remoteSettings.mutate(
            "agent-default-model",
            [
              { op: "set", path: ["provider"], value: MAGPIE_ROUTE_ID },
              { op: "set", path: ["model"], value: finalModels[0].id },
              { op: "unset", path: ["reasoningEffort"] }
            ],
            state.agentDefaultRevision
          );
        } catch {
        }
      }
      await refresh();
      emitChanged();
      return { ok: true, modelCount: finalModels.length };
    };
    const disconnectMagpie = async () => {
      const remoteSettings = getRemoteSettings();
      if (!remoteSettings || typeof remoteSettings.mutate !== "function") {
        return { ok: false, errorKey: "mcErrSettingsUnavailable" };
      }
      await refresh();
      const keyRef = state.magpie.apiKeyEnv || MAGPIE_DEFAULT_KEY_REF;
      const sharedWithSibling = isMagpieKeySharedWithSibling(state.magpie.allProviders, keyRef);
      const res = await remoteSettings.mutate(
        "llm-pi-ai",
        [{ op: "unset", path: ["providers", MAGPIE_ROUTE_ID] }],
        state.magpie.revision
      );
      if (!res?.ok) {
        return { ok: false, errorDetail: res?.error?.message || describeError(res?.error || "disconnect failed") };
      }
      const remoteCredentials = getRemoteCredentials();
      if (MAGPIE_OWNED_KEY_REFS.has(keyRef) && !sharedWithSibling && typeof remoteCredentials?.unset === "function") {
        try {
          await remoteCredentials.unset(keyRef);
        } catch {
        }
      }
      await refresh();
      emitChanged();
      return { ok: true };
    };
    const startDeepSeekSignIn = async () => {
      const remoteAccount = getRemoteAccount();
      if (!remoteAccount || typeof remoteAccount.startSignIn !== "function") {
        publish((prev) => ({
          ...prev,
          deepseek: { ...prev.deepseek, available: false, startError: "unavailable" }
        }));
        return { ok: false };
      }
      publish((prev) => ({
        ...prev,
        deepseek: { ...prev.deepseek, startError: null }
      }));
      closePendingPopup();
      trackedAttemptId = null;
      openedAttemptId = null;
      if (!isDesktop()) {
        try {
          pendingPopup = openExternalWindow("about:blank", "_blank");
          if (pendingPopup) pendingPopup.opener = null;
        } catch {
          pendingPopup = null;
        }
      }
      try {
        const res = await remoteAccount.startSignIn(
          buildClientMeta(),
          resolveCallbackOrigin(),
          "web"
        );
        if (!res?.ok || !res.value) {
          closePendingPopup();
          publish((prev) => ({
            ...prev,
            deepseek: { ...prev.deepseek, startError: res?.error?.message || "failed" }
          }));
          return { ok: false };
        }
        trackedAttemptId = res.value.attempt?.id ?? null;
        applyAccountView(res.value);
        return { ok: true, view: res.value };
      } catch (error) {
        closePendingPopup();
        publish((prev) => ({
          ...prev,
          deepseek: { ...prev.deepseek, startError: describeError(error) }
        }));
        return { ok: false };
      }
    };
    const cancelDeepSeekSignIn = async (attemptId) => {
      closePendingPopup();
      trackedAttemptId = null;
      openedAttemptId = null;
      const targetId = attemptId || state.deepseek.view?.attempt?.id;
      const remoteAccount = getRemoteAccount();
      if (!targetId || !remoteAccount || typeof remoteAccount.cancelSignIn !== "function") return;
      try {
        const res = await remoteAccount.cancelSignIn(targetId);
        if (res?.ok && res.value) applyAccountView(res.value);
      } catch {
      }
    };
    const checkRunningAccountTasks = async () => {
      const remoteAccount = getRemoteAccount();
      if (!remoteAccount || typeof remoteAccount.hasRunningAccountTasks !== "function") return false;
      try {
        const res = await remoteAccount.hasRunningAccountTasks();
        return Boolean(res?.ok && res.value);
      } catch {
        return false;
      }
    };
    const signOutDeepSeek = async () => {
      const remoteAccount = getRemoteAccount();
      if (!remoteAccount || typeof remoteAccount.signOut !== "function") return { ok: false };
      try {
        const res = await remoteAccount.signOut(buildClientMeta());
        if (!res?.ok) return { ok: false, errorDetail: res?.error?.message };
        if (res.value) applyAccountView(res.value);
        await refresh();
        emitChanged();
        return { ok: true };
      } catch (error) {
        return { ok: false, errorDetail: describeError(error) };
      }
    };
    const openModal = (options = {}) => {
      const tab = options?.tab === "deepseek" ? "deepseek" : "magpie";
      publish((prev) => ({
        ...prev,
        modalOpen: true,
        modalTab: tab
      }));
      void refresh();
      return true;
    };
    const closeModal = () => {
      const attempt = state.deepseek.view?.attempt;
      if (attempt?.id && WAITING_ACCOUNT_PHASES.has(attempt.phase)) {
        void cancelDeepSeekSignIn(attempt.id);
      }
      publish((prev) => ({ ...prev, modalOpen: false }));
    };
    const setModalTab = (tab) => {
      publish((prev) => ({ ...prev, modalTab: tab === "deepseek" ? "deepseek" : "magpie" }));
    };
    const setOnboardingActive = (active) => {
      if (state.onboardingActive !== active) {
        publish((prev) => ({ ...prev, onboardingActive: active }));
      }
    };
    const getSummary = () => ({
      loaded: state.loaded,
      hasAnyAvailableModel: state.hasAnyAvailableModel,
      magpie: {
        connected: state.magpie.connected,
        baseURL: state.magpie.baseURL,
        api: state.magpie.api,
        modelCount: state.magpie.models.length,
        keyConfigured: state.magpie.keyConfigured
      },
      deepseek: {
        available: state.deepseek.available,
        signedIn: state.deepseek.signedIn,
        label: state.deepseek.profileLabel
      }
    });
    return {
      getSnapshot: () => state,
      getSummary,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      refresh,
      startAccountStream,
      saveMagpie,
      disconnectMagpie,
      startDeepSeekSignIn,
      cancelDeepSeekSignIn,
      checkRunningAccountTasks,
      signOutDeepSeek,
      openModal,
      closeModal,
      setModalTab,
      setOnboardingActive,
      dispose: () => {
        closePendingPopup();
        accountStreamDispose?.();
        accountStreamDispose = null;
      }
    };
  }
  function createModelConnectionComponents({
    React,
    controller,
    BrandMark,
    FloatingPopover: ProvidedFloatingPopover = null,
    tWorkbench: tWorkbench2 = (k) => k,
    env = {}
  }) {
    const h = React.createElement;
    const {
      win = null,
      doc = null,
      navigatorObj = null,
      ReactDOM = null,
      requestAnimationFrameFn = null,
      getColorScheme = () => "light",
      openExternalWindow = (url, target, features) => win?.open?.(url, target, features) ?? null,
      bindHostSettings = null
    } = env;
    const FloatingPopover = ProvidedFloatingPopover ?? createFloatingPopover({ React, ReactDOM, doc, win, requestAnimationFrameFn }).FloatingPopover;
    const authorizeUrlWithTheme = (rawUrl) => buildAuthorizeUrlWithTheme(rawUrl, getColorScheme());
    const McIcon = ({ name, size = 15 }) => {
      const paths = {
        key: "M3.5 16a4 4 0 1 0 8 0a4 4 0 1 0-8 0M10.33 13.17L19 4.5l2 2M16 7.5l2 2",
        user: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 20a7 7 0 0 1 14 0",
        sliders: "M4 7h16M4 17h16M8 4v6M16 14v6",
        close: "M6 18L18 6M6 6l12 12",
        eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z",
        lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z",
        chevronRight: "M9 5l7 7-7 7",
        chevronUp: "M7 14l5-5 5 5",
        info: "M12 10v6m0-9h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
        external: "M14 5h5v5m0-5L10 14M19 14v5H5V5h5"
      };
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.7,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          "data-mc-icon": name
        },
        h("path", { d: paths[name] ?? paths.key }),
        name === "eye" ? h("circle", { cx: 12, cy: 12, r: 3 }) : null
      );
    };
    const useModelConnection = () => {
      const [snap, setSnap] = React.useState(() => controller.getSnapshot());
      React.useEffect(() => {
        setSnap(controller.getSnapshot());
        return controller.subscribe(() => setSnap(controller.getSnapshot()));
      }, []);
      return snap;
    };
    const PhytoryModelConnectionDialog = ({
      visible,
      onboarding = false,
      initialTab = "magpie",
      onClose,
      onConnected,
      t
    }) => {
      const translate = typeof t === "function" ? t : tWorkbench2;
      const mc = useModelConnection();
      const dialogRef = React.useRef(null);
      const titleRef = React.useRef(null);
      const [activeTab, setActiveTab] = React.useState(initialTab);
      const [baseURL, setBaseURL] = React.useState(() => mc.magpie.baseURL || "http://127.0.0.1:3425/v1");
      const [keyDraft, setKeyDraft] = React.useState("");
      const [showSecret, setShowSecret] = React.useState(false);
      const [protocol, setProtocol] = React.useState(() => mc.magpie.api || "openai-completions");
      const [manualModelsText, setManualModelsText] = React.useState("");
      const [advancedOpen, setAdvancedOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [refreshingModels, setRefreshingModels] = React.useState(false);
      const [errorMsg, setErrorMsg] = React.useState(null);
      const [confirmDisconnect, setConfirmDisconnect] = React.useState(false);
      const [copiedLink, setCopiedLink] = React.useState(false);
      const [signOutPrompt, setSignOutPrompt] = React.useState(null);
      const prevVisibleRef = React.useRef(false);
      const prevSignedInRef = React.useRef(mc.deepseek.signedIn);
      React.useEffect(() => {
        if (visible && !prevVisibleRef.current) {
          setActiveTab(onboarding ? "magpie" : mc.modalTab || initialTab || "magpie");
          setBaseURL(mc.magpie.baseURL || "http://127.0.0.1:3425/v1");
          setKeyDraft("");
          setShowSecret(false);
          setProtocol(mc.magpie.api || "openai-completions");
          setManualModelsText("");
          setAdvancedOpen(false);
          setErrorMsg(null);
          setConfirmDisconnect(false);
          setSignOutPrompt(null);
        }
        prevVisibleRef.current = visible;
      }, [visible, onboarding, initialTab, mc.modalTab, mc.magpie.baseURL, mc.magpie.api]);
      React.useEffect(() => {
        if (!onboarding && visible && mc.modalTab && mc.modalTab !== activeTab) {
          setActiveTab(mc.modalTab);
        }
      }, [mc.modalTab, onboarding, visible]);
      React.useEffect(() => {
        const wasSignedIn = prevSignedInRef.current;
        prevSignedInRef.current = mc.deepseek.signedIn;
        if (visible && !wasSignedIn && mc.deepseek.signedIn) {
          onConnected?.("deepseek");
        }
      }, [visible, mc.deepseek.signedIn, onConnected]);
      React.useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return void 0;
        if (visible) {
          if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
          titleRef.current?.focus?.();
        } else if (dialog.open && typeof dialog.close === "function") {
          dialog.close();
        }
        return () => {
          if (dialog.open && typeof dialog.close === "function") dialog.close();
        };
      }, [visible]);
      if (!visible) return null;
      const switchTab = (next) => {
        setActiveTab(next);
        setErrorMsg(null);
        setConfirmDisconnect(false);
        setSignOutPrompt(null);
        if (!onboarding) controller.setModalTab(next);
      };
      const handleClose = () => {
        const attempt2 = mc.deepseek.view?.attempt;
        if (attempt2?.id && WAITING_ACCOUNT_PHASES.has(attempt2.phase)) {
          void controller.cancelDeepSeekSignIn(attempt2.id);
        }
        onClose?.();
      };
      const formatMagpieError = (result) => {
        if (result.discoverFailed) {
          const detail = result.errorKey ? translate(result.errorKey) : `${translate("mcErrDiscoverPrefix")}${result.errorDetail || ""} ${translate("mcErrDiscoverFallback")}`.trim();
          return detail;
        }
        if (result.errorKey) return translate(result.errorKey);
        return result.errorDetail || translate("mcErrSettingsUnavailable");
      };
      const submitMagpie = async ({ forceRefresh = false } = {}) => {
        if (busy || refreshingModels) return;
        if (forceRefresh) setRefreshingModels(true);
        else setBusy(true);
        setErrorMsg(null);
        try {
          const res = await controller.saveMagpie({
            baseURL,
            apiKeyDraft: keyDraft,
            api: protocol,
            manualModelsText,
            forceRefresh
          });
          if (!res.ok) {
            if (res.discoverFailed) setAdvancedOpen(true);
            setErrorMsg(formatMagpieError(res));
            return;
          }
          setKeyDraft("");
          setShowSecret(false);
          if (!forceRefresh) {
            onConnected?.("magpie");
          }
        } finally {
          setBusy(false);
          setRefreshingModels(false);
        }
      };
      const handleDisconnectMagpie = async () => {
        if (busy) return;
        setBusy(true);
        setErrorMsg(null);
        try {
          const res = await controller.disconnectMagpie();
          if (!res.ok) {
            setErrorMsg(res.errorKey ? translate(res.errorKey) : res.errorDetail || translate("mcErrSettingsUnavailable"));
            return;
          }
          setConfirmDisconnect(false);
          setKeyDraft("");
          onClose?.();
        } finally {
          setBusy(false);
        }
      };
      const handleCopyAuthorizeUrl = async (url) => {
        if (!url) return;
        const themed = authorizeUrlWithTheme(url);
        try {
          await navigatorObj?.clipboard?.writeText?.(themed);
          setCopiedLink(true);
          const timerFn = typeof win?.setTimeout === "function" ? win.setTimeout.bind(win) : setTimeout;
          timerFn(() => setCopiedLink(false), 2e3);
        } catch {
        }
      };
      const requestDeepSeekSignOut = async () => {
        setBusy(true);
        try {
          const running = await controller.checkRunningAccountTasks();
          setSignOutPrompt(running ? "running" : "idle");
        } finally {
          setBusy(false);
        }
      };
      const confirmDeepSeekSignOut = async () => {
        setBusy(true);
        try {
          await controller.signOutDeepSeek();
          setSignOutPrompt(null);
          onClose?.();
        } finally {
          setBusy(false);
        }
      };
      const protoShortLabel = protocol === "openai-responses" ? translate("mcProtoShortOpenAIResponses") : protocol === "anthropic-messages" ? translate("mcProtoShortAnthropic") : translate("mcProtoShortOpenAICompletions");
      const attempt = mc.deepseek.view?.attempt ?? null;
      const dsWaiting = Boolean(attempt && WAITING_ACCOUNT_PHASES.has(attempt.phase));
      const dsFailed = Boolean(
        mc.deepseek.startError || attempt && (attempt.phase === "failed" || attempt.phase === "expired")
      );
      const dsErrorMessage = attempt?.phase === "expired" || attempt?.errorCode === "expired" ? translate("mcDsErrExpired") : attempt?.errorCode === "no-response" ? translate("mcDsErrNoResponse") : translate("mcDsErrGeneric");
      const isManaging = !onboarding && (mc.magpie.connected || mc.deepseek.signedIn);
      return h(
        "dialog",
        {
          ref: dialogRef,
          className: "dsh-td-mc-dialog",
          "data-phytory-model-connection-dialog": "",
          "data-phytory-mc-tab": activeTab,
          "aria-labelledby": "phytory-mc-dialog-title",
          onCancel: (event) => {
            event.preventDefault();
            handleClose();
          },
          onClick: (event) => {
            if (event.target === dialogRef.current) handleClose();
          }
        },
        h(
          "div",
          { className: "dsh-td-mc-head" },
          h(
            "div",
            null,
            h(
              "div",
              { className: "dsh-td-mc-head-brand" },
              h(BrandMark, { size: 26, omitTitle: true }),
              h(
                "h2",
                {
                  id: "phytory-mc-dialog-title",
                  ref: titleRef,
                  className: "dsh-td-mc-title",
                  tabIndex: -1
                },
                translate(isManaging ? "mcTitleManage" : "mcTitle")
              )
            ),
            h("p", { className: "dsh-td-mc-sub" }, translate("mcSubtitle"))
          ),
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-mc-close",
              "aria-label": translate("mcClose"),
              "data-phytory-mc-close": "",
              onClick: handleClose
            },
            h(McIcon, { name: "close", size: 16 })
          )
        ),
        h(
          "div",
          { className: "dsh-td-mc-tabs", role: "tablist" },
          h(
            "button",
            {
              type: "button",
              role: "tab",
              className: "dsh-td-mc-tab",
              "aria-selected": activeTab === "magpie",
              "data-phytory-mc-tab-btn": "magpie",
              onClick: () => switchTab("magpie")
            },
            h("span", null, translate("mcTabMagpie")),
            mc.magpie.connected ? h("span", { className: "dsh-td-mc-dot", "aria-hidden": "true" }) : h("span", { className: "dsh-td-mc-tab-badge" }, translate("mcBadgeDefault"))
          ),
          h(
            "button",
            {
              type: "button",
              role: "tab",
              className: "dsh-td-mc-tab",
              "aria-selected": activeTab === "deepseek",
              "data-phytory-mc-tab-btn": "deepseek",
              onClick: () => switchTab("deepseek")
            },
            h("span", null, translate("mcTabDeepSeek")),
            mc.deepseek.signedIn ? h("span", { className: "dsh-td-mc-dot", "aria-hidden": "true" }) : null
          )
        ),
        activeTab === "magpie" ? h(
          "form",
          {
            onSubmit: (event) => {
              event.preventDefault();
              void submitMagpie();
            }
          },
          errorMsg ? h("div", { className: "dsh-td-mc-alert", role: "alert", "data-phytory-mc-error": "" }, errorMsg) : null,
          h(
            "div",
            { className: "dsh-td-mc-field" },
            h(
              "div",
              { className: "dsh-td-mc-field-head" },
              h("label", { className: "dsh-td-mc-label", htmlFor: "phytory-mc-url" }, translate("mcApiUrlLabel"))
            ),
            h("input", {
              id: "phytory-mc-url",
              type: "url",
              className: "dsh-td-mc-input",
              value: baseURL,
              disabled: busy || refreshingModels,
              placeholder: translate("mcApiUrlPlaceholder"),
              "data-phytory-mc-url": "",
              onChange: (event) => setBaseURL(event.target.value)
            }),
            h("p", { className: "dsh-td-mc-help" }, translate("mcApiUrlHint"))
          ),
          h(
            "div",
            { className: "dsh-td-mc-field" },
            h(
              "div",
              { className: "dsh-td-mc-field-head" },
              h("label", { className: "dsh-td-mc-label", htmlFor: "phytory-mc-key" }, translate("mcApiKeyLabel")),
              mc.magpie.keyConfigured ? h(
                "span",
                { className: "dsh-td-mc-stored", "data-phytory-mc-key-stored": "" },
                h("span", { className: "dsh-td-mc-dot", "aria-hidden": "true" }),
                translate("mcApiKeyStoredBadge")
              ) : null
            ),
            h(
              "div",
              { className: "dsh-td-mc-input-wrap" },
              h("input", {
                id: "phytory-mc-key",
                type: showSecret ? "text" : "password",
                autoComplete: "new-password",
                className: "dsh-td-mc-input has-eye",
                value: keyDraft,
                disabled: busy || refreshingModels,
                placeholder: translate(mc.magpie.keyConfigured ? "mcApiKeyStoredPlaceholder" : "mcApiKeyPlaceholder"),
                "data-phytory-mc-key": "",
                onChange: (event) => {
                  const val = event.target.value;
                  setKeyDraft(val);
                  if (!val) setShowSecret(false);
                }
              }),
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-eye",
                  disabled: !keyDraft,
                  "aria-label": translate(showSecret ? "mcHideSecret" : "mcShowSecret"),
                  onClick: () => setShowSecret((v) => !v)
                },
                h(McIcon, { name: "eye", size: 15 })
              )
            ),
            h(
              "p",
              { className: "dsh-td-mc-help" },
              h(McIcon, { name: "lock", size: 13 }),
              h("span", null, translate("mcApiKeyHint"))
            )
          ),
          h(
            "div",
            { className: "dsh-td-mc-adv" },
            h(
              "button",
              {
                type: "button",
                className: "dsh-td-mc-adv-toggle",
                "aria-expanded": advancedOpen,
                "data-phytory-mc-adv-toggle": "",
                onClick: () => setAdvancedOpen((v) => !v)
              },
              h(
                "span",
                { className: "dsh-td-mc-adv-left" },
                h(
                  "span",
                  { className: "dsh-td-mc-adv-chevron" + (advancedOpen ? " is-open" : "") },
                  h(McIcon, { name: "chevronRight", size: 14 })
                ),
                translate("mcAdvancedTitle")
              ),
              h("span", { className: "dsh-td-mc-adv-summary" }, `${protoShortLabel} · ${translate("mcAutoDiscoverShort")}`)
            ),
            advancedOpen ? h(
              "div",
              { className: "dsh-td-mc-adv-body", "data-phytory-mc-adv-body": "" },
              h(
                "div",
                null,
                h("label", { className: "dsh-td-mc-adv-label", htmlFor: "phytory-mc-protocol" }, translate("mcProtocolLabel")),
                h(
                  "select",
                  {
                    id: "phytory-mc-protocol",
                    className: "dsh-td-mc-select",
                    value: protocol,
                    disabled: busy || refreshingModels,
                    "data-phytory-mc-protocol": "",
                    onChange: (event) => setProtocol(event.target.value)
                  },
                  h("option", { value: "openai-completions" }, translate("mcProtoOpenAICompletions")),
                  h("option", { value: "openai-responses" }, translate("mcProtoOpenAIResponses")),
                  h("option", { value: "anthropic-messages" }, translate("mcProtoAnthropic"))
                )
              ),
              h(
                "div",
                null,
                h("label", { className: "dsh-td-mc-adv-label", htmlFor: "phytory-mc-manual-models" }, translate("mcManualModelsLabel")),
                h("input", {
                  id: "phytory-mc-manual-models",
                  type: "text",
                  className: "dsh-td-mc-input",
                  value: manualModelsText,
                  disabled: busy || refreshingModels,
                  placeholder: translate("mcManualModelsPlaceholder"),
                  "data-phytory-mc-manual-models": "",
                  onChange: (event) => setManualModelsText(event.target.value)
                })
              )
            ) : null
          ),
          mc.magpie.connected ? h(
            "div",
            { className: "dsh-td-mc-note is-ok" },
            h(
              "div",
              { className: "dsh-td-mc-note-left" },
              h("span", null, `${translate("mcConnectedNote")} (${mc.magpie.models.length})`)
            ),
            h(
              "button",
              {
                type: "button",
                className: "dsh-td-mc-btn is-sm",
                disabled: busy || refreshingModels,
                "data-phytory-mc-refresh-models": "",
                onClick: () => {
                  void submitMagpie({ forceRefresh: true });
                }
              },
              translate(refreshingModels ? "mcRefreshingModels" : "mcRefreshModels")
            )
          ) : h(
            "div",
            { className: "dsh-td-mc-note" },
            h(
              "div",
              { className: "dsh-td-mc-note-left" },
              h(McIcon, { name: "info", size: 15 }),
              h("span", null, translate("mcInfoNote"))
            )
          ),
          busy || refreshingModels ? h(
            "div",
            { className: "dsh-td-mc-progress" },
            h("div", { className: "dsh-td-mc-progress-text" }, translate("mcConnectingNote")),
            h("div", { className: "dsh-td-mc-progress-track" }, h("div", { className: "dsh-td-mc-progress-bar" }))
          ) : null,
          confirmDisconnect ? h(
            "div",
            { className: "dsh-td-mc-confirm", "data-phytory-mc-disconnect-confirm": "" },
            h("span", null, translate("mcDisconnectConfirm")),
            h(
              "div",
              { className: "dsh-td-mc-foot-right" },
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-btn is-sm",
                  onClick: () => setConfirmDisconnect(false)
                },
                translate("mcCancel")
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-btn is-sm is-danger",
                  disabled: busy,
                  "data-phytory-mc-disconnect-proceed": "",
                  onClick: () => {
                    void handleDisconnectMagpie();
                  }
                },
                translate("mcDisconnectProceed")
              )
            )
          ) : null,
          h(
            "div",
            { className: "dsh-td-mc-foot" },
            h(
              "div",
              { className: "dsh-td-mc-foot-left" },
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-ghost",
                  "data-phytory-mc-later": "",
                  onClick: handleClose
                },
                translate(onboarding ? "mcLater" : "mcCancel")
              ),
              mc.magpie.connected && !confirmDisconnect ? h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-ghost is-danger",
                  "data-phytory-mc-disconnect": "",
                  onClick: () => setConfirmDisconnect(true)
                },
                translate("mcDisconnect")
              ) : null
            ),
            h(
              "div",
              { className: "dsh-td-mc-foot-right" },
              h(
                "button",
                {
                  type: "submit",
                  className: "dsh-td-mc-btn is-primary",
                  disabled: busy || refreshingModels,
                  "data-phytory-mc-submit": ""
                },
                translate(busy ? "mcSavingCta" : mc.magpie.connected ? "mcSaveCta" : "mcConnectCta")
              )
            )
          )
        ) : h(
          "div",
          { "data-phytory-mc-deepseek-panel": "" },
          h(
            "div",
            { className: "dsh-td-mc-card" },
            h("div", { className: "dsh-td-mc-card-title" }, translate("mcDsLoopbackTitle")),
            h("p", { className: "dsh-td-mc-card-copy" }, translate("mcDsLoopbackBody"))
          ),
          !mc.deepseek.available ? h("div", { className: "dsh-td-mc-alert", role: "alert" }, translate("mcDsUnavailable")) : null,
          dsFailed && !dsWaiting ? h("div", { className: "dsh-td-mc-alert", role: "alert", "data-phytory-mc-ds-error": "" }, dsErrorMessage) : null,
          dsWaiting ? h(
            "div",
            { className: "dsh-td-mc-card", "data-phytory-mc-ds-waiting": "" },
            h("div", { className: "dsh-td-mc-card-title" }, translate("mcDsWaitingTitle")),
            h("p", { className: "dsh-td-mc-card-copy" }, translate("mcDsWaitingBody")),
            h(
              "div",
              { className: "dsh-td-mc-progress", style: { marginTop: "10px", marginBottom: "4px" } },
              h("div", { className: "dsh-td-mc-progress-track" }, h("div", { className: "dsh-td-mc-progress-bar" }))
            ),
            attempt?.authorizeUrl ? h(
              "div",
              { className: "dsh-td-mc-link-row" },
              h("input", {
                type: "text",
                readOnly: true,
                className: "dsh-td-mc-input",
                value: authorizeUrlWithTheme(attempt.authorizeUrl),
                "data-phytory-mc-ds-url": ""
              }),
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-btn is-sm",
                  "data-phytory-mc-ds-copy": "",
                  onClick: () => {
                    void handleCopyAuthorizeUrl(attempt.authorizeUrl);
                  }
                },
                translate(copiedLink ? "mcDsCopiedLink" : "mcDsCopyLink")
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-btn is-sm",
                  onClick: () => {
                    try {
                      openExternalWindow(authorizeUrlWithTheme(attempt.authorizeUrl), "_blank", "noopener,noreferrer");
                    } catch {
                    }
                  }
                },
                translate("mcDsOpenLink")
              )
            ) : null,
            h(
              "div",
              { className: "dsh-td-mc-foot" },
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-btn is-sm",
                  "data-phytory-mc-ds-cancel": "",
                  onClick: () => {
                    void controller.cancelDeepSeekSignIn(attempt?.id);
                  }
                },
                translate("mcDsCancelWait")
              )
            )
          ) : h(
            React.Fragment,
            null,
            h(
              "div",
              { className: "dsh-td-mc-row" },
              h(
                "div",
                null,
                h("div", { className: "dsh-td-mc-label" }, translate("mcDsStatusLabel")),
                h(
                  "div",
                  { className: "dsh-td-mc-card-copy" },
                  mc.deepseek.signedIn ? `${translate("mcDsSignedInAs")}${mc.deepseek.profileLabel || translate("mcBadgeSignedIn")}` : translate("mcDsSignedOutText")
                )
              ),
              h(
                "span",
                { className: "dsh-td-mc-pill" + (mc.deepseek.signedIn ? " is-ok" : "") },
                translate(mc.deepseek.signedIn ? "mcBadgeSignedIn" : "mcBadgeSignedOut")
              )
            ),
            signOutPrompt ? h(
              "div",
              { className: "dsh-td-mc-confirm", "data-phytory-mc-ds-signout-confirm": "" },
              h("span", null, translate(signOutPrompt === "running" ? "mcDsSignOutRunning" : "mcDsSignOutConfirm")),
              h(
                "div",
                { className: "dsh-td-mc-foot-right" },
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-mc-btn is-sm",
                    onClick: () => setSignOutPrompt(null)
                  },
                  translate("mcCancel")
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-mc-btn is-sm is-danger",
                    disabled: busy,
                    "data-phytory-mc-ds-signout-proceed": "",
                    onClick: () => {
                      void confirmDeepSeekSignOut();
                    }
                  },
                  translate("mcDsSignOutConfirmCta")
                )
              )
            ) : null,
            h(
              "div",
              { className: "dsh-td-mc-foot" },
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-mc-ghost",
                  "data-phytory-mc-later": "",
                  onClick: handleClose
                },
                translate(onboarding ? "mcLater" : "mcCancel")
              ),
              h(
                "div",
                { className: "dsh-td-mc-foot-right" },
                mc.deepseek.signedIn && !signOutPrompt ? h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-mc-btn is-danger-outline",
                    disabled: busy,
                    "data-phytory-mc-ds-signout": "",
                    onClick: () => {
                      void requestDeepSeekSignOut();
                    }
                  },
                  translate("mcDsSignOutCta")
                ) : null,
                mc.deepseek.available ? h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-mc-btn is-primary",
                    disabled: busy,
                    "data-phytory-mc-ds-start": "",
                    onClick: () => {
                      void controller.startDeepSeekSignIn();
                    }
                  },
                  h(McIcon, { name: "external", size: 14 }),
                  translate(dsFailed ? "mcDsRetryCta" : "mcDsStartCta")
                ) : null
              )
            )
          )
        )
      );
    };
    const PhytoryModelConnectionLauncher = ({ wide, settingsShortcut, openSettings, t }) => {
      const translate = typeof t === "function" ? t : tWorkbench2;
      const mc = useModelConnection();
      const [menuOpen, setMenuOpen] = React.useState(false);
      const rootRef = React.useRef(null);
      const triggerRef = React.useRef(null);
      React.useEffect(() => {
        if (typeof bindHostSettings !== "function") return void 0;
        bindHostSettings(typeof openSettings === "function" ? openSettings : null);
        return () => {
          bindHostSettings(null);
        };
      }, [openSettings]);
      const anyConnected = mc.magpie.connected || mc.deepseek.signedIn;
      const primaryLabel = mc.magpie.connected ? translate("mcTriggerMagpie") : mc.deepseek.profileLabel || translate("mcTriggerDeepSeek");
      const secondaryMicro = mc.magpie.connected && mc.deepseek.signedIn ? "+DS" : null;
      const shortcutText = Array.isArray(settingsShortcut?.keys) && settingsShortcut.keys.length > 0 ? settingsShortcut.keys.join("") : null;
      return h(
        "div",
        { ref: rootRef, className: "dsh-td-mc-launcher", "data-phytory-mc-launcher": "" },
        anyConnected ? h(
          FloatingPopover,
          {
            open: menuOpen,
            anchorRef: triggerRef,
            onClose: () => setMenuOpen(false),
            placement: wide ? "top-start" : "right-end",
            offset: wide ? 6 : 12,
            minWidth: 224,
            matchAnchorWidth: Boolean(wide),
            estimatedWidth: 224,
            estimatedHeight: 176,
            role: "menu",
            className: "dsh-td-mc-menu",
            ariaLabel: translate("mcTriggerStatusLabel"),
            "data-phytory-mc-menu": ""
          },
          h("div", { className: "dsh-td-mc-menu-head" }, translate("mcTriggerStatusLabel")),
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "dsh-td-mc-menu-item",
              "data-phytory-mc-menu-magpie": "",
              onClick: () => {
                setMenuOpen(false);
                controller.openModal({ tab: "magpie" });
              }
            },
            h(
              "span",
              { className: "dsh-td-mc-menu-left" },
              h(McIcon, { name: "key", size: 14 }),
              h("span", null, translate("mcMenuMagpie"))
            ),
            h(
              "span",
              { className: "dsh-td-mc-pill" + (mc.magpie.connected ? " is-ok" : "") },
              translate(mc.magpie.connected ? "mcBadgeConnected" : "mcBadgeNotConnected")
            )
          ),
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "dsh-td-mc-menu-item",
              "data-phytory-mc-menu-deepseek": "",
              onClick: () => {
                setMenuOpen(false);
                controller.openModal({ tab: "deepseek" });
              }
            },
            h(
              "span",
              { className: "dsh-td-mc-menu-left" },
              h(McIcon, { name: "user", size: 14 }),
              h("span", null, translate(mc.deepseek.signedIn ? "mcMenuDeepSeek" : "mcMenuDeepSeekLogin"))
            ),
            h(
              "span",
              { className: "dsh-td-mc-pill" + (mc.deepseek.signedIn ? " is-ok" : "") },
              translate(mc.deepseek.signedIn ? "mcBadgeSignedIn" : "mcBadgeSignedOut")
            )
          ),
          h("div", { className: "dsh-td-mc-menu-sep", role: "separator" }),
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "dsh-td-mc-menu-item",
              "data-phytory-mc-menu-settings": "",
              onClick: () => {
                setMenuOpen(false);
                openSettings?.();
              }
            },
            h(
              "span",
              { className: "dsh-td-mc-menu-left" },
              h(McIcon, { name: "sliders", size: 14 }),
              h("span", null, translate("mcMenuHostSettings"))
            ),
            shortcutText ? h("span", { className: "dsh-td-mc-shortcut" }, shortcutText) : null
          )
        ) : null,
        !anyConnected ? h(
          "button",
          {
            type: "button",
            className: "dsh-td-mc-cta" + (!wide ? " is-rail" : ""),
            "aria-label": translate("mcTriggerConnect"),
            title: translate("mcTriggerConnect"),
            "data-phytory-mc-trigger": "unconfigured",
            onClick: () => controller.openModal({ tab: "magpie" })
          },
          h(McIcon, { name: "key", size: 15 }),
          wide ? h("span", null, translate("mcTriggerConnect")) : null
        ) : h(
          "button",
          {
            ref: triggerRef,
            type: "button",
            className: "dsh-td-mc-status-btn" + (!wide ? " is-rail" : ""),
            "aria-label": primaryLabel,
            "aria-haspopup": "menu",
            "aria-expanded": menuOpen,
            title: primaryLabel,
            "data-phytory-mc-trigger": "connected",
            onClick: () => setMenuOpen((v) => !v)
          },
          wide ? h(
            React.Fragment,
            null,
            h(
              "span",
              { className: "dsh-td-mc-status-main" },
              h("span", { className: "dsh-td-mc-dot", "aria-hidden": "true" }),
              h("span", { className: "dsh-td-mc-status-label" }, primaryLabel),
              secondaryMicro ? h("span", { className: "dsh-td-mc-micro" }, secondaryMicro) : null
            ),
            h(McIcon, { name: "chevronUp", size: 14 })
          ) : h(
            React.Fragment,
            null,
            h(McIcon, { name: "key", size: 15 }),
            h("span", { className: "dsh-td-mc-dot", "aria-hidden": "true" })
          )
        ),
        !mc.onboardingActive ? h(PhytoryModelConnectionDialog, {
          visible: mc.modalOpen,
          onboarding: false,
          initialTab: mc.modalTab,
          onClose: () => controller.closeModal(),
          onConnected: () => controller.closeModal(),
          t: translate
        }) : null
      );
    };
    const PhytoryModelConnectionOnboarding = ({ explicit, complete, t }) => {
      const mc = useModelConnection();
      const finishedRef = React.useRef(false);
      const finish = React.useCallback(() => {
        if (finishedRef.current) return;
        finishedRef.current = true;
        controller.setOnboardingActive(false);
        complete?.();
      }, [complete]);
      React.useEffect(() => {
        if (!mc.loaded) return;
        if (!explicit && mc.hasAnyAvailableModel) {
          finish();
        }
      }, [mc.loaded, mc.hasAnyAvailableModel, explicit, finish]);
      const shouldShow = mc.loaded && (Boolean(explicit) || !mc.hasAnyAvailableModel);
      React.useEffect(() => {
        controller.setOnboardingActive(shouldShow);
        return () => controller.setOnboardingActive(false);
      }, [shouldShow]);
      if (!shouldShow) return null;
      return h(PhytoryModelConnectionDialog, {
        visible: true,
        onboarding: true,
        initialTab: "magpie",
        onClose: finish,
        onConnected: finish,
        t
      });
    };
    return {
      McIcon,
      PhytoryModelConnectionDialog,
      PhytoryModelConnectionLauncher,
      PhytoryModelConnectionOnboarding
    };
  }

  // dsh/client-src/sidebar-pure.mjs
  function normalizePhytoryTheme(raw) {
    return raw === "precision-dark" || raw === "command-dark" || raw === "archival-light" ? raw : "archival-light";
  }
  function readSidebarGroupExpansion(storage) {
    try {
      const raw = storage?.getItem?.(SIDEBAR_GROUP_EXPANSION_KEY);
      if (typeof raw !== "string" || raw.trim() === "") return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "boolean") out[key] = value;
      }
      return out;
    } catch {
      return {};
    }
  }
  function writeSidebarGroupExpansion(storage, state) {
    try {
      if (!state || typeof state !== "object") return;
      const clean = {};
      for (const [key, value] of Object.entries(state)) {
        if (typeof value === "boolean") clean[key] = value;
      }
      storage?.setItem?.(SIDEBAR_GROUP_EXPANSION_KEY, JSON.stringify(clean));
    } catch {
    }
  }
  function applyHostPhytoryTheme(rawTheme, { doc = null, getThemeService = () => null } = {}) {
    const nextTheme = normalizePhytoryTheme(rawTheme);
    const wantDark = nextTheme !== "archival-light";
    try {
      doc?.documentElement?.setAttribute?.("data-phytory-theme", nextTheme);
      doc?.body?.setAttribute?.("data-phytory-theme", nextTheme);
    } catch {
    }
    try {
      const themeSvc = getThemeService?.();
      if (typeof themeSvc?.setTheme === "function") {
        const currentScheme = typeof themeSvc.getTheme === "function" ? themeSvc.getTheme()?.active?.colorScheme : null;
        const targetScheme = wantDark ? "dark" : "light";
        if (currentScheme !== targetScheme) {
          themeSvc.setTheme(targetScheme);
        }
      } else if (doc?.body) {
        if (wantDark) doc.body.setAttribute?.("data-ds-dark-theme", "");
        else doc.body.removeAttribute?.("data-ds-dark-theme");
      }
    } catch {
    }
    return nextTheme;
  }
  var NARROW_DESKTOP_MAX_WIDTH = 1200;
  var NARROW_DESKTOP_MEDIA_QUERY = `(max-width: ${NARROW_DESKTOP_MAX_WIDTH}px)`;
  function isNarrowDesktopViewport(win) {
    if (!win || typeof win !== "object") return false;
    try {
      if (typeof win.matchMedia === "function") {
        const mql = win.matchMedia(NARROW_DESKTOP_MEDIA_QUERY);
        if (mql && typeof mql.matches === "boolean") return mql.matches;
      }
    } catch {
    }
    const width = win.innerWidth;
    return typeof width === "number" && Number.isFinite(width) && width > 0 && width <= NARROW_DESKTOP_MAX_WIDTH;
  }
  function computeResponsiveSidebarTransition({
    wasNarrow = null,
    nextNarrow = false,
    currentCollapsed = false,
    autoCollapsedByNarrow = false,
    userOverrodeNarrow = false,
    stageFullscreen = false
  }) {
    const narrow = Boolean(nextNarrow);
    if (stageFullscreen) {
      if (narrow && wasNarrow !== true) {
        return {
          isNarrow: true,
          autoCollapsedByNarrow: Boolean(autoCollapsedByNarrow),
          userOverrodeNarrow: false,
          action: "none",
          suppressFocus: false
        };
      }
      if (!narrow && wasNarrow === true) {
        return {
          isNarrow: false,
          autoCollapsedByNarrow: false,
          userOverrodeNarrow: false,
          action: "none",
          suppressFocus: false
        };
      }
      return {
        isNarrow: narrow,
        autoCollapsedByNarrow: Boolean(autoCollapsedByNarrow),
        userOverrodeNarrow: Boolean(userOverrodeNarrow),
        action: "none",
        suppressFocus: false
      };
    }
    if (narrow) {
      if (wasNarrow !== true) {
        if (!currentCollapsed) {
          return {
            isNarrow: true,
            autoCollapsedByNarrow: true,
            userOverrodeNarrow: false,
            action: "collapse",
            suppressFocus: true
          };
        }
        return {
          isNarrow: true,
          autoCollapsedByNarrow: false,
          userOverrodeNarrow: false,
          action: "none",
          suppressFocus: false
        };
      }
      return {
        isNarrow: true,
        autoCollapsedByNarrow: Boolean(autoCollapsedByNarrow),
        userOverrodeNarrow: Boolean(userOverrodeNarrow),
        action: "none",
        suppressFocus: false
      };
    }
    if (wasNarrow === true && autoCollapsedByNarrow && currentCollapsed) {
      return {
        isNarrow: false,
        autoCollapsedByNarrow: false,
        userOverrodeNarrow: false,
        action: "restore",
        suppressFocus: false
      };
    }
    return {
      isNarrow: false,
      autoCollapsedByNarrow: false,
      userOverrodeNarrow: false,
      action: "none",
      suppressFocus: false
    };
  }
  function shouldHideForStageFullscreen(mode) {
    return Boolean(mode && mode.stageFullscreen === true && mode.route === "session");
  }
  function isSessionContentSearchDisabledError(error) {
    if (error === null || error === void 0) return false;
    const codes = [error?.code, error?.rpcError?.code].filter((value) => typeof value === "string");
    if (codes.includes("SESSION_QUERY_SEARCH_DISABLED")) return true;
    const rawMessage = [
      error?.message,
      error?.rpcError?.message,
      typeof error === "string" ? error : ""
    ].filter((value) => typeof value === "string" && value !== "").join(" ");
    if (/SESSION_QUERY_SEARCH_DISABLED|session search is disabled|openAt\s*["']?never["']?|search[_-]?(?:is[_-]?)?disabled/i.test(rawMessage)) {
      return true;
    }
    if (error?.name === "SessionQueryError" && /disabled|openAt/i.test(rawMessage)) {
      return true;
    }
    return false;
  }
  function extractArchiveActivity(error) {
    if (error === null || typeof error !== "object") return void 0;
    if (error.name !== "WorkspaceArchiveError") return void 0;
    const rpc = error.rpcError;
    if (rpc === null || rpc === void 0 || rpc.code !== "workspace/session-active") return void 0;
    const activity = rpc.details?.activity;
    return Array.isArray(activity) ? activity : [];
  }
  function formatActivityLabel(entry, { fallback = WORKBENCH_LOCALE_DICTS.zh.activityFallback } = {}) {
    if (typeof entry === "string") return entry;
    if (entry !== null && typeof entry === "object") {
      return String(entry.title ?? entry.label ?? entry.kind ?? entry.name ?? fallback);
    }
    return fallback;
  }
  function resolveActiveSessionModeId({
    isWorkbenchActive = false,
    route = null,
    workbenchSessionId = null
  } = {}) {
    if (!isWorkbenchActive || route !== "session") return null;
    if (typeof workbenchSessionId !== "string") return null;
    const trimmed = workbenchSessionId.trim();
    return trimmed === "" ? null : trimmed;
  }
  function sessionRowActive({
    isWorkbenchActive = false,
    route = null,
    activeSessionModeId = null,
    sessionId = null
  }) {
    return Boolean(
      isWorkbenchActive && route === "session" && activeSessionModeId !== null && sessionId === activeSessionModeId
    );
  }
  var UNBOUND_WORKSPACE_SENTINEL = "__unbound__";
  function normalizeCanvasWorkspaceId(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed === UNBOUND_WORKSPACE_SENTINEL) return null;
    return trimmed;
  }
  function requiredCanvasWatermark(canvases, activeProjectId, needle) {
    if (needle !== "") return canvases.length;
    if (!activeProjectId) return TREE_WATERMARK_BASE;
    const idx = canvases.findIndex((project) => project.id === activeProjectId);
    if (idx < 0) return TREE_WATERMARK_BASE;
    return Math.max(TREE_WATERMARK_BASE, idx + 1);
  }
  function requiredSessionWatermark(sessions, { activeSessionModeId = null, sessionActivities = null, needle = "" } = {}) {
    if (needle !== "") return sessions.length;
    let index = 0;
    let required = TREE_WATERMARK_BASE;
    const activities = sessionActivities && typeof sessionActivities === "object" ? sessionActivities : {};
    for (const session of sessions) {
      if (session.blank === true) continue;
      index += 1;
      const activity = activities[session.id];
      const attention = index <= TREE_WATERMARK_AUTO_MAX && (session.running === true || activity === "running" || activity === "approval" || activeSessionModeId !== null && session.id === activeSessionModeId);
      if (attention || activeSessionModeId !== null && session.id === activeSessionModeId) {
        required = Math.max(required, index);
      }
    }
    return required;
  }
  function watermarkSessionRows(sessions, watermark) {
    let count = 0;
    const visible = sessions.filter((session) => {
      if (session.blank === true) return true;
      count += 1;
      return count <= watermark;
    });
    return {
      visible,
      hiddenCount: Math.max(0, sessions.length - visible.length)
    };
  }
  function matchWorkspaceByLongestCwd(cwd, workspaceItems) {
    let best = null;
    let bestLen = -1;
    for (const ws of workspaceItems) {
      const normWs = normalizeFsPath(ws?.path);
      if (!normWs || !cwdMatchesWorkspace(cwd, normWs)) continue;
      if (normWs.length > bestLen) {
        best = ws.workspaceId;
        bestLen = normWs.length;
      }
    }
    return best;
  }
  function deriveWorkspaceTreeGroups({
    workspaces = [],
    projects = [],
    sessions = { ids: [], byId: {} },
    searchQuery = "",
    sessionFilter = "",
    associations = { status: "loading", items: [] },
    pinnedSessionIds = [],
    archivedSessionIds = [],
    currentSessionId = null,
    activeProjectId = null,
    activeSessionModeId = null,
    isWorkbenchActive = true,
    route = "canvas",
    sessionActivities = {},
    groupExpansion = {},
    canvasWatermarks = {},
    sessionWatermarks = {},
    sessionLabel = (session) => session.title || session.id,
    localizedDefaultWorkspaceTitle = WORKBENCH_LOCALE_DICTS.zh.defaultWorkspaceName,
    ungroupedTitle = WORKBENCH_LOCALE_DICTS.zh.ungroupedWorkspace
  } = {}) {
    const workspaceItems = (Array.isArray(workspaces) ? workspaces : []).filter(
      (ws) => ws && typeof ws.workspaceId === "string" && ws.workspaceId.trim() !== ""
    );
    const registeredIds = new Set(workspaceItems.map((ws) => ws.workspaceId));
    const needle = String(searchQuery ?? "").trim().toLowerCase();
    const projectList = Array.isArray(projects) ? projects : [];
    const archivedSessionSet = new Set(Array.isArray(archivedSessionIds) ? archivedSessionIds : []);
    const pinnedOrder = (Array.isArray(pinnedSessionIds) ? pinnedSessionIds : []).filter((id) => typeof id === "string");
    const pinned = new Set(pinnedOrder);
    const assocItems = Array.isArray(associations?.items) ? associations.items : [];
    const assocReady = associations?.status === "ready";
    const allAssociatedIds = new Set(assocReady ? assocItems.map((item) => item.sessionId) : []);
    const scopedAssociations = assocReady ? assocItems.filter((item) => sessionFilter === "" || item.projectId === sessionFilter) : [];
    const associatedIds = new Set(scopedAssociations.map((item) => item.sessionId));
    const canvasesByGroup = /* @__PURE__ */ new Map();
    const archivedCanvasesByGroup = /* @__PURE__ */ new Map();
    const canvasWorkspaceById = /* @__PURE__ */ new Map();
    for (const ws of workspaceItems) {
      canvasesByGroup.set(ws.workspaceId, []);
      archivedCanvasesByGroup.set(ws.workspaceId, []);
    }
    canvasesByGroup.set(UNGROUPED_WORKSPACE_KEY, []);
    archivedCanvasesByGroup.set(UNGROUPED_WORKSPACE_KEY, []);
    const matchesCanvasNeedle = (project) => needle === "" || String(project?.name ?? "").toLowerCase().includes(needle);
    for (const project of projectList) {
      if (!project || typeof project.id !== "string") continue;
      const rawWsId = normalizeCanvasWorkspaceId(project.workspaceId);
      const ownerKey = rawWsId && registeredIds.has(rawWsId) ? rawWsId : UNGROUPED_WORKSPACE_KEY;
      canvasWorkspaceById.set(project.id, ownerKey);
      if (!matchesCanvasNeedle(project)) continue;
      if (project.archived === true) {
        archivedCanvasesByGroup.get(ownerKey).push(project);
      } else {
        canvasesByGroup.get(ownerKey).push(project);
      }
    }
    const sessionOwnerById = /* @__PURE__ */ new Map();
    for (const ws of workspaceItems) {
      for (const sid of ws.sessionIds ?? []) {
        if (typeof sid === "string" && !sessionOwnerById.has(sid)) {
          sessionOwnerById.set(sid, ws.workspaceId);
        }
      }
    }
    const sessionsByGroup = /* @__PURE__ */ new Map();
    const archivedSessionsByGroup = /* @__PURE__ */ new Map();
    for (const ws of workspaceItems) {
      sessionsByGroup.set(ws.workspaceId, []);
      archivedSessionsByGroup.set(ws.workspaceId, []);
    }
    sessionsByGroup.set(UNGROUPED_WORKSPACE_KEY, []);
    archivedSessionsByGroup.set(UNGROUPED_WORKSPACE_KEY, []);
    const inScope = (id) => sessionFilter === "" || assocReady && associatedIds.has(id);
    const matchesSessionNeedle = (row) => needle === "" || String(sessionLabel(row) ?? "").toLowerCase().includes(needle) || !row.title?.trim() && formatSidebarUntitledSessionMeta(row, { workspaces: workspaceItems }).toLowerCase().includes(needle);
    const seenSessions = /* @__PURE__ */ new Set();
    const orderedSessionIds = [];
    for (const ws of workspaceItems) {
      for (const id of ws.sessionIds ?? []) {
        if (typeof id === "string" && !seenSessions.has(id)) {
          seenSessions.add(id);
          orderedSessionIds.push(id);
        }
      }
    }
    for (const id of sessions?.ids ?? []) {
      if (typeof id === "string" && !seenSessions.has(id)) {
        seenSessions.add(id);
        orderedSessionIds.push(id);
      }
    }
    for (const id of orderedSessionIds) {
      const row = sessions?.byId?.[id];
      if (!row || row.origin === "subagent" || row.origin === "side") continue;
      if (!inScope(id)) continue;
      if (row.blank === true && row.id !== currentSessionId && row.id !== activeSessionModeId && !associatedIds.has(id)) {
        continue;
      }
      if (!matchesSessionNeedle(row)) continue;
      let ownerKey = sessionOwnerById.get(id);
      if (ownerKey === void 0) {
        ownerKey = matchWorkspaceByLongestCwd(row.cwd, workspaceItems) ?? UNGROUPED_WORKSPACE_KEY;
        sessionOwnerById.set(id, ownerKey);
      }
      if (archivedSessionSet.has(id)) {
        archivedSessionsByGroup.get(ownerKey).push(row);
      } else {
        sessionsByGroup.get(ownerKey).push(row);
      }
    }
    const orderActiveSessions = (list) => {
      const sorted = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      const blanks = sorted.filter((row) => row.blank === true);
      const pinnedRows = pinnedOrder.map((id) => sorted.find((row) => row.id === id && row.blank !== true)).filter((row) => row !== void 0);
      const pinnedIds = new Set(pinnedRows.map((row) => row.id));
      const rest = sorted.filter((row) => row.blank !== true && !pinnedIds.has(row.id));
      return [...blanks, ...pinnedRows, ...rest];
    };
    const buildGroup = ({ key, workspace, title, isUngrouped }) => {
      const canvases = canvasesByGroup.get(key) ?? [];
      const archivedCanvases = archivedCanvasesByGroup.get(key) ?? [];
      const activeSessions = orderActiveSessions(sessionsByGroup.get(key) ?? []);
      const archivedSessions = [...archivedSessionsByGroup.get(key) ?? []].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      const containsActiveCanvas = Boolean(
        isWorkbenchActive && route === "canvas" && activeProjectId && canvases.some((project) => project.id === activeProjectId)
      );
      const containsActiveSession = Boolean(
        isWorkbenchActive && route === "session" && activeSessionModeId && activeSessions.some((session) => session.id === activeSessionModeId)
      );
      const containsCurrent = containsActiveCanvas || containsActiveSession;
      const canvasBaseline = requiredCanvasWatermark(canvases, activeProjectId, needle);
      const storedCanvasMark = canvasWatermarks[key];
      const effectiveCanvasMark = Math.max(
        typeof storedCanvasMark === "number" && storedCanvasMark > 0 ? storedCanvasMark : TREE_WATERMARK_BASE,
        canvasBaseline
      );
      const visibleCanvases = canvases.slice(0, effectiveCanvasMark);
      const hiddenCanvasCount = Math.max(0, canvases.length - visibleCanvases.length);
      const canvasesCanCollapse = needle === "" && hiddenCanvasCount === 0 && canvases.length > canvasBaseline;
      const sessionBaseline = requiredSessionWatermark(activeSessions, {
        activeSessionModeId,
        sessionActivities,
        needle
      });
      const storedSessionMark = sessionWatermarks[key];
      const effectiveSessionMark = Math.max(
        typeof storedSessionMark === "number" && storedSessionMark > 0 ? storedSessionMark : TREE_WATERMARK_BASE,
        sessionBaseline
      );
      const sessionSlice = watermarkSessionRows(activeSessions, effectiveSessionMark);
      const sessionsCanCollapse = needle === "" && sessionSlice.hiddenCount === 0 && watermarkSessionRows(activeSessions, sessionBaseline).hiddenCount > 0;
      const hasOwnItems = canvases.length > 0 || activeSessions.length > 0 || archivedCanvases.length > 0 || archivedSessions.length > 0;
      const explicitExpanded = Object.prototype.hasOwnProperty.call(groupExpansion, key) ? Boolean(groupExpansion[key]) : void 0;
      const expanded = needle !== "" ? true : sessionFilter !== "" && activeSessions.length > 0 ? true : explicitExpanded !== void 0 ? explicitExpanded : true;
      return {
        key,
        workspaceId: workspace?.workspaceId ?? null,
        workspace: workspace ?? null,
        path: workspace?.path ?? null,
        title,
        isUngrouped,
        expanded,
        containsCurrent,
        hasOwnItems,
        canvases,
        visibleCanvases,
        hiddenCanvasCount,
        canvasWatermark: effectiveCanvasMark,
        canvasBaseline,
        canvasesCanCollapse,
        archivedCanvases,
        sessions: activeSessions,
        visibleSessions: sessionSlice.visible,
        hiddenSessionCount: sessionSlice.hiddenCount,
        sessionWatermark: effectiveSessionMark,
        sessionBaseline,
        sessionsCanCollapse,
        archivedSessions
      };
    };
    const groups = [];
    for (const ws of workspaceItems) {
      const title = workspaceDisplayTitle(ws.title || ws.workspaceId, localizedDefaultWorkspaceTitle);
      const group = buildGroup({
        key: ws.workspaceId,
        workspace: ws,
        title,
        isUngrouped: false
      });
      if (needle !== "" && !group.hasOwnItems) continue;
      if (sessionFilter !== "" && group.sessions.length === 0 && group.archivedSessions.length === 0) continue;
      groups.push(group);
    }
    const ungrouped = buildGroup({
      key: UNGROUPED_WORKSPACE_KEY,
      workspace: null,
      title: ungroupedTitle,
      isUngrouped: true
    });
    if (ungrouped.hasOwnItems) {
      if (sessionFilter === "" || ungrouped.sessions.length > 0 || ungrouped.archivedSessions.length > 0) {
        groups.push(ungrouped);
      }
    }
    const unavailableAssociations = sessionFilter === "" ? [] : scopedAssociations.filter((item) => !sessions?.byId?.[item.sessionId]).filter((item, index, items) => items.findIndex((other) => other.sessionId === item.sessionId) === index);
    const totalVisibleCanvases = groups.reduce((acc, g) => acc + g.canvases.length, 0);
    const totalVisibleSessions = groups.reduce((acc, g) => acc + g.sessions.length, 0);
    const totalArchivedSessions = groups.reduce((acc, g) => acc + g.archivedSessions.length, 0);
    return {
      workspaceItems,
      needle,
      groups,
      pinned,
      allAssociatedIds,
      scopedAssociations,
      unavailableAssociations,
      inScope,
      totalVisibleCanvases,
      totalVisibleSessions,
      totalArchivedSessions
    };
  }

  // dsh/client-src/sidebar-primitives.mjs
  function createSidebarPrimitives({
    React,
    win = null,
    tWorkbench: tWorkbench2 = tWorkbench
  }) {
    const h = React.createElement;
    const SidebarIcon = ({ name = "canvas", size = 18 }) => {
      const paths = {
        canvas: "M5 4h4v4H5zM15 15h4v4h-4zM5 15h4v4H5zM7 8v7m2-9h8v9",
        session: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3H3V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5",
        search: "M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
        plus: "M12 5v14M5 12h14",
        collapse: "M9 4v16M4 4h16v16H4zM16 9l-3 3 3 3",
        expand: "M9 4v16M4 4h16v16H4zM13 9l3 3-3 3",
        folder: "M3 6h7l2 3h9v11H3z",
        tools: "M4 7h16M4 17h16M8 4v6M16 14v6",
        packs: "M12 3L4 7.5v9L12 21l8-4.5v-9L12 3ZM4 7.5L12 12l8-4.5M12 12v9",
        chevron: "M9 5l7 7-7 7",
        arrowLeft: "M19 12H5m6-6l-6 6 6 6",
        lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z",
        close: "M6 6l12 12M18 6L6 18"
      };
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          "data-td-icon": name
        },
        h("path", { d: paths[name] ?? paths.canvas })
      );
    };
    const WorkbenchIcon = ({ size }) => h(
      "svg",
      {
        width: size ?? 16,
        height: size ?? 16,
        viewBox: "0 0 16 16",
        "aria-hidden": "true",
        "data-dsh-workbench-icon": ""
      },
      h("path", {
        d: "M3 2h4v4H3zM3 10h4v4H3zM11 10h4v4h-4zM5 6v4m2-6h6v6",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.2,
        strokeLinejoin: "round"
      })
    );
    const renderBrandVectorSvg = ({ size, omitTitle, label }) => h(
      "svg",
      {
        className: "dsh-td-brand-mark-dark",
        width: size,
        height: size,
        viewBox: "0 0 32 32",
        fill: "none",
        role: "img",
        "aria-label": label,
        "data-phytory-mark-dark": ""
      },
      !omitTitle ? h("title", null, label) : null,
      h("rect", {
        x: 1,
        y: 1,
        width: 30,
        height: 30,
        rx: 7.5,
        className: "dsh-td-brand-mark-frame"
      }),
      h("path", {
        d: "M10.5 24.5V7.5H17a5.5 5.5 0 0 1 0 11H10.5",
        className: "dsh-td-brand-mark-glyph"
      }),
      h("path", {
        d: "M11.6 17.4L17.6 11.4",
        className: "dsh-td-brand-mark-twig"
      }),
      h("path", {
        d: "M14.2 14.8C12.7 13.5 12.8 11.2 14.3 10.1C15.7 11.3 15.6 13.5 14.2 14.8ZM15.8 13.2C16 11.3 17.5 10 19.3 10.1C19.2 11.9 17.7 13.2 15.8 13.2ZM14.8 15.4C16.3 14.3 18.4 14.4 19.5 15.8C18.1 17 16.1 16.8 14.8 15.4Z",
        className: "dsh-td-brand-mark-leaf"
      })
    );
    const BoundaryConfirmDialog = ({
      open,
      titleId,
      bodyId,
      title,
      body,
      items = [],
      confirmLabel,
      cancelLabel = tWorkbench2("confirmCancel"),
      confirmTone = "danger",
      confirmAttr,
      cancelAttr,
      dialogAttr,
      dialogAttrValue = "",
      onConfirm,
      onCancel,
      returnFocusRef = null
    }) => {
      const dialogRef = React.useRef(null);
      const cancelBtnRef = React.useRef(null);
      const pressedOutsideRef = React.useRef(false);
      const dismissedRef = React.useRef(false);
      const onCancelRef = React.useRef(onCancel);
      onCancelRef.current = onCancel;
      const restoreFocus = () => {
        const target = returnFocusRef?.current ?? null;
        if (target && typeof target.focus === "function") {
          target.focus();
        }
      };
      const dismiss = () => {
        if (dismissedRef.current) return;
        dismissedRef.current = true;
        const dialog = dialogRef.current;
        if (dialog?.open && typeof dialog.close === "function") {
          try {
            dialog.close();
          } catch {
          }
        }
        onCancelRef.current?.();
        restoreFocus();
      };
      const isPointerOutside = (event, dialog) => {
        if (!dialog || typeof dialog.getBoundingClientRect !== "function") return false;
        if (typeof event?.clientX !== "number" || typeof event?.clientY !== "number") return false;
        const rect = dialog.getBoundingClientRect();
        if (!rect || rect.width === 0 && rect.height === 0) return false;
        return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      };
      const hasNativeClosedBy = () => {
        try {
          const ctor = (win ?? globalThis)?.HTMLDialogElement;
          return typeof ctor === "function" && "closedBy" in ctor.prototype;
        } catch {
          return false;
        }
      };
      React.useEffect(() => {
        if (!open) return void 0;
        dismissedRef.current = false;
        pressedOutsideRef.current = false;
        const dialog = dialogRef.current;
        if (!dialog) return void 0;
        if (!dialog.open && typeof dialog.showModal === "function") {
          try {
            dialog.showModal();
          } catch {
          }
        }
        cancelBtnRef.current?.focus?.();
        return () => {
          if (dialog.open && typeof dialog.close === "function") {
            try {
              dialog.close();
            } catch {
            }
          }
        };
      }, [open]);
      if (!open) return null;
      const activityFallback = tWorkbench2("activityFallback");
      return h(
        "dialog",
        {
          ref: dialogRef,
          className: "dsh-td-confirm-dialog",
          closedby: "any",
          "aria-labelledby": titleId,
          "aria-describedby": bodyId,
          ...dialogAttr ? { [dialogAttr]: dialogAttrValue } : {},
          onCancel: (event) => {
            event.preventDefault?.();
            dismiss();
          },
          onClose: () => {
            if (!dismissedRef.current) dismiss();
          },
          onPointerDown: (event) => {
            if (hasNativeClosedBy()) return;
            const dialog = dialogRef.current;
            pressedOutsideRef.current = event.target === dialog && isPointerOutside(event, dialog);
          },
          onPointerUp: (event) => {
            if (hasNativeClosedBy()) return;
            const dialog = dialogRef.current;
            const wasOutside = pressedOutsideRef.current;
            pressedOutsideRef.current = false;
            if (wasOutside && event.target === dialog && isPointerOutside(event, dialog)) {
              dismiss();
            }
          }
        },
        h("h2", { id: titleId, className: "dsh-td-confirm-title" }, title),
        h("p", { id: bodyId, className: "dsh-td-confirm-body" }, body),
        items.length > 0 ? h(
          "ul",
          { className: "dsh-td-confirm-list" },
          items.map((entry, index) => h("li", { key: index }, formatActivityLabel(entry, { fallback: activityFallback })))
        ) : null,
        h(
          "div",
          { className: "dsh-td-confirm-actions" },
          h(
            "button",
            {
              ref: cancelBtnRef,
              type: "button",
              autoFocus: true,
              className: "dsh-td-confirm-btn",
              ...cancelAttr ? { [cancelAttr]: "" } : {},
              onClick: dismiss
            },
            cancelLabel
          ),
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-confirm-btn" + (confirmTone === "danger" ? " is-danger" : " is-primary"),
              ...confirmAttr ? { [confirmAttr]: "" } : {},
              onClick: () => {
                dismissedRef.current = true;
                const dialog = dialogRef.current;
                if (dialog?.open && typeof dialog.close === "function") {
                  try {
                    dialog.close();
                  } catch {
                  }
                }
                onConfirm?.();
              }
            },
            confirmLabel
          )
        )
      );
    };
    return {
      SidebarIcon,
      WorkbenchIcon,
      renderBrandVectorSvg,
      BoundaryConfirmDialog
    };
  }

  // dsh/client-src/sidebar-shell.mjs
  function createSidebarShellComponents({
    React,
    ctx,
    hostBridge,
    loadWorkbench,
    bridgeReady,
    tWorkbench: tWorkbench2 = tWorkbench,
    FloatingPopover: ProvidedFloatingPopover = null,
    workbenchPanelId = WORKBENCH_PANEL_ID,
    workbenchDevOrigin = null,
    env = {}
  }) {
    const h = React.createElement;
    const {
      win = null,
      doc = null,
      storage = null,
      ReactDOM = null,
      CustomEventCtor = typeof CustomEvent === "function" ? CustomEvent : null,
      AbortControllerCtor = typeof AbortController === "function" ? AbortController : null,
      requestAnimationFrameFn = typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null,
      cssEscape = typeof globalThis.CSS?.escape === "function" ? globalThis.CSS.escape.bind(globalThis.CSS) : null
    } = env;
    const FloatingPopover = ProvidedFloatingPopover ?? createFloatingPopover({ React, ReactDOM, doc, win, requestAnimationFrameFn }).FloatingPopover;
    const {
      SidebarIcon,
      WorkbenchIcon,
      renderBrandVectorSvg,
      BoundaryConfirmDialog
    } = createSidebarPrimitives({ React, win, tWorkbench: tWorkbench2 });
    const setTimer = (fn, ms) => typeof win?.setTimeout === "function" ? win.setTimeout(fn, ms) : setTimeout(fn, ms);
    const clearTimer = (id) => typeof win?.clearTimeout === "function" ? win.clearTimeout(id) : clearTimeout(id);
    const formatText = (key, params = {}) => formatWorkbenchText(tWorkbench2, key, params);
    const useBrand = () => {
      const [brand, setBrand] = React.useState(null);
      React.useEffect(() => {
        let active = true;
        loadWorkbench().then((module) => {
          if (active) setBrand(module.BRAND);
        }).catch(() => {
        });
        return () => {
          active = false;
        };
      }, []);
      return brand;
    };
    const BrandMark = ({ size = 28, omitTitle = false }) => {
      const brand = useBrand();
      const [lightImgLoaded, setLightImgLoaded] = React.useState(false);
      const imgRef = React.useRef(null);
      React.useEffect(() => {
        const node = imgRef.current;
        if (node && node.complete && node.naturalWidth > 0) setLightImgLoaded(true);
      }, [brand?.assets?.mark]);
      const label = brand?.displayName || "Phytory";
      if (!brand) {
        return h(
          "span",
          { className: "dsh-td-brand-mark", style: { width: `${size}px`, height: `${size}px` } },
          renderBrandVectorSvg({ size, omitTitle, label })
        );
      }
      const imgProps = {
        ref: imgRef,
        className: "dsh-td-brand-mark-light",
        src: brand.assets.mark,
        alt: brand.displayName,
        width: size,
        height: size,
        draggable: false,
        "data-phytory-mark": "",
        onLoad: () => setLightImgLoaded(true),
        onError: () => setLightImgLoaded(false)
      };
      if (!omitTitle) imgProps.title = brand.displayName;
      return h(
        "span",
        {
          className: "dsh-td-brand-mark" + (lightImgLoaded ? " is-light-img-loaded" : ""),
          style: { width: `${size}px`, height: `${size}px` }
        },
        h("img", imgProps),
        renderBrandVectorSvg({ size, omitTitle, label })
      );
    };
    const BrandName = () => {
      const brand = useBrand();
      return brand ? h(React.Fragment, null, brand.name, h("small", { lang: "zh-CN" }, brand.chineseName)) : "…";
    };
    const NativeWorkbenchPage = () => {
      const ref = React.useRef(null);
      React.useEffect(() => {
        let cancelled = false;
        let handle = null;
        loadWorkbench().then((module) => {
          if (cancelled || !ref.current || typeof module.mountWorkbench !== "function") return;
          handle = module.mountWorkbench(ref.current);
        }).catch((error) => {
          console.error("[dsh-thoughtdag] native workbench failed to load:", error);
          if (cancelled || !ref.current || !doc) return;
          const failure = doc.createElement("div");
          failure.className = "dsh-td-native-workbench-error";
          failure.setAttribute("data-native-workbench-error", "");
          failure.textContent = formatText("nativeWorkbenchLoadFailed", {
            error: error instanceof Error ? error.message : String(error)
          });
          ref.current.append(failure);
        });
        return () => {
          cancelled = true;
          try {
            handle?.unmount?.();
          } catch {
          }
        };
      }, []);
      return h("div", {
        ref,
        className: "dsh-td-native-workbench",
        "data-native-workbench": "",
        ...workbenchDevOrigin ? { "data-workbench-dev": workbenchDevOrigin } : {}
      });
    };
    const selectWorkbenchPanel = () => {
      try {
        ctx.layout?.selectPanel?.(workbenchPanelId);
      } catch {
      }
    };
    const openCanvasWorkbench = ({ bridge = null, selectBeforeLoad = false, onSuccess, onError } = {}) => {
      if (selectBeforeLoad) selectWorkbenchPanel();
      if (typeof bridge?.openCanvas === "function") {
        try {
          bridge.openCanvas();
          if (!selectBeforeLoad) selectWorkbenchPanel();
          onSuccess?.();
        } catch (error) {
          onError?.(describeError(error));
        }
        return;
      }
      void loadWorkbench().then(({ sidebarBridge }) => {
        if (typeof sidebarBridge?.openCanvas !== "function") {
          throw new Error("Workbench canvas bridge unavailable");
        }
        sidebarBridge.openCanvas();
        if (!selectBeforeLoad) selectWorkbenchPanel();
        onSuccess?.();
      }).catch((error) => {
        onError?.(describeError(error));
      });
    };
    const openSessionWorkbench = (sessionId, options = {}, { bridge = null, onSuccess, onError } = {}) => {
      selectWorkbenchPanel();
      if (typeof bridge?.openSessionMode === "function") {
        try {
          bridge.openSessionMode(sessionId, options);
          onSuccess?.();
        } catch (error) {
          onError?.(describeError(error));
        }
        return;
      }
      void loadWorkbench().then(({ sidebarBridge }) => {
        if (typeof sidebarBridge?.openSessionMode !== "function") {
          throw new Error("Workbench session mode bridge unavailable");
        }
        sidebarBridge.openSessionMode(sessionId, options);
        onSuccess?.();
      }).catch((error) => {
        onError?.(describeError(error));
      });
    };
    const createNewSessionInScope = async ({
      workspace = null,
      workspaceId = null,
      bridge = null,
      onError = null
    } = {}) => {
      const explicitWsId = typeof workspace?.workspaceId === "string" && workspace.workspaceId.trim() ? workspace.workspaceId.trim() : typeof workspaceId === "string" && workspaceId.trim() ? workspaceId.trim() : null;
      const wsSnapshot = ctx.workspaces?.list?.getSnapshot?.();
      const wsItems = Array.isArray(wsSnapshot?.items) ? wsSnapshot.items : [];
      const fallbackDefaultId = typeof hostBridge?.researchMaterials?.getDefaultWorkspaceId === "function" ? hostBridge.researchMaterials.getDefaultWorkspaceId() : null;
      let resolvedWorkspace = workspace ?? (explicitWsId ? wsItems.find((ws) => ws?.workspaceId === explicitWsId) ?? null : fallbackDefaultId ? wsItems.find((ws) => ws?.workspaceId === fallbackDefaultId) ?? null : wsItems[0] ?? null);
      if (!resolvedWorkspace && !explicitWsId && wsSnapshot?.phase === "ready" && wsItems.length === 0 && typeof hostBridge?.researchMaterials?.initializeDefault === "function") {
        resolvedWorkspace = await hostBridge.researchMaterials.initializeDefault().catch(() => null);
      }
      const resolvedWsId = typeof resolvedWorkspace?.workspaceId === "string" && resolvedWorkspace.workspaceId.trim() ? resolvedWorkspace.workspaceId.trim() : explicitWsId ?? fallbackDefaultId;
      const resolvedCwd = typeof resolvedWorkspace?.path === "string" && resolvedWorkspace.path.trim() ? resolvedWorkspace.path : null;
      let newSessionId = null;
      if (typeof ctx.sessions?.create === "function") {
        const created = await Promise.resolve(ctx.sessions.create({
          ...resolvedWsId ? { workspaceId: resolvedWsId } : {},
          ...resolvedCwd ? { cwd: resolvedCwd } : {}
        }));
        newSessionId = typeof created === "string" ? created : typeof created?.sessionId === "string" ? created.sessionId : typeof created?.id === "string" ? created.id : null;
      }
      openSessionWorkbench(
        newSessionId,
        {
          workspaceId: resolvedWsId,
          createNew: !newSessionId
        },
        { bridge, onError }
      );
      return newSessionId;
    };
    const CanvasSidebar = ({ collapsed, usePanelInfo, renderSlot }) => {
      const activePanel = usePanelInfo((info) => info.activePanelId);
      const toggleRef = React.useRef(null);
      const collapsedRef = React.useRef(collapsed);
      collapsedRef.current = collapsed;
      const sidebarBridgeRef = React.useRef(null);
      const stageFullscreenRef = React.useRef(false);
      const narrowViewportRef = React.useRef(null);
      const autoCollapsedByNarrowRef = React.useRef(false);
      const userOverrodeNarrowRef = React.useRef(false);
      const suppressCollapsedFocusRef = React.useRef(false);
      const pendingSearchFocusRef = React.useRef(false);
      const quickNewBusyRef = React.useRef(false);
      const [toolsOpen, setToolsOpen] = React.useState(false);
      const [homeError, setHomeError] = React.useState(null);
      const [railMode, setRailMode] = React.useState({
        route: "canvas",
        workspaceId: null,
        settingsCategory: null,
        settingsSection: null
      });
      const readPanels = () => ctx.slots.entriesOfSlot("sidebar.panellist").map(({ options }) => ({
        id: options.id,
        order: options.order ?? 0,
        label: typeof options.label === "function" ? options.label() : options.label ?? options.id
      })).filter((panel) => panel.id !== workbenchPanelId).sort((a, b) => a.order - b.order);
      const [panels, setPanels] = React.useState(readPanels);
      const focusSearchInput = () => {
        const input = doc?.getElementById?.("td-sidebar-search") ?? doc?.querySelector?.("[data-td-workspaces-search]");
        if (input && typeof input.focus === "function") {
          input.focus();
          if (typeof input.select === "function") input.select();
        }
      };
      const focusSidebarSearchInput = React.useCallback(() => {
        if (collapsedRef.current) {
          if (narrowViewportRef.current === true) {
            userOverrodeNarrowRef.current = true;
            autoCollapsedByNarrowRef.current = false;
          }
          pendingSearchFocusRef.current = true;
          suppressCollapsedFocusRef.current = false;
          ctx.layout.toggleSidebar();
          return;
        }
        focusSearchInput();
      }, []);
      React.useEffect(() => {
        if (!collapsed) {
          if (pendingSearchFocusRef.current) {
            pendingSearchFocusRef.current = false;
            focusSearchInput();
          }
          return;
        }
        if (suppressCollapsedFocusRef.current) {
          suppressCollapsedFocusRef.current = false;
          return;
        }
        toggleRef.current?.focus();
      }, [collapsed]);
      React.useEffect(() => {
        let alive = true;
        bridgeReady.then((bridge) => {
          if (!alive || !bridge) return;
          sidebarBridgeRef.current = bridge;
          if (typeof bridge.setSidebarCollapsed === "function") {
            bridge.setSidebarCollapsed(Boolean(collapsedRef.current));
          }
        }).catch(() => {
        });
        return () => {
          alive = false;
          sidebarBridgeRef.current = null;
        };
      }, []);
      React.useEffect(() => {
        const bridge = sidebarBridgeRef.current;
        if (bridge && typeof bridge.setSidebarCollapsed === "function") {
          bridge.setSidebarCollapsed(Boolean(collapsed));
        }
      }, [collapsed]);
      React.useEffect(() => {
        let alive = true;
        let offSearchFocus = () => {
        };
        const onWindowSearchFocus = () => {
          if (alive) focusSidebarSearchInput();
        };
        if (typeof win?.addEventListener === "function") {
          win.addEventListener("wb-focus-sidebar-search", onWindowSearchFocus);
        }
        bridgeReady.then((bridge) => {
          if (!alive || !bridge || typeof bridge.subscribeSidebarSearchFocus !== "function") return;
          offSearchFocus = bridge.subscribeSidebarSearchFocus(() => {
            if (alive) focusSidebarSearchInput();
          }) || (() => {
          });
        }).catch(() => {
        });
        return () => {
          alive = false;
          offSearchFocus();
          if (typeof win?.removeEventListener === "function") {
            win.removeEventListener("wb-focus-sidebar-search", onWindowSearchFocus);
          }
        };
      }, [focusSidebarSearchInput]);
      React.useEffect(() => {
        let alive = true;
        let offMode = () => {
        };
        const applyFullscreenAttr = (active) => {
          const rootEl = doc?.documentElement;
          if (!rootEl) return;
          if (active) {
            if (typeof rootEl.setAttribute === "function") {
              rootEl.setAttribute("data-phytory-stage-fullscreen", "on");
            } else if (rootEl.dataset) {
              rootEl.dataset.phytoryStageFullscreen = "on";
            }
          } else if (typeof rootEl.removeAttribute === "function") {
            rootEl.removeAttribute("data-phytory-stage-fullscreen");
          } else if (rootEl.dataset) {
            delete rootEl.dataset.phytoryStageFullscreen;
          }
        };
        bridgeReady.then((bridge) => {
          if (!alive || !bridge) return;
          const syncStageFullscreen = () => {
            if (!alive) return;
            try {
              const mode = typeof bridge.readWorkbenchMode === "function" ? bridge.readWorkbenchMode() : null;
              if (mode && typeof mode === "object") {
                setRailMode({
                  route: typeof mode.route === "string" && mode.route ? mode.route : "canvas",
                  workspaceId: typeof mode.workspaceId === "string" ? mode.workspaceId : null,
                  settingsCategory: typeof mode.settingsCategory === "string" ? mode.settingsCategory : null,
                  settingsSection: typeof mode.settingsSection === "string" ? mode.settingsSection : null
                });
              }
              const nextFullscreen = shouldHideForStageFullscreen(mode);
              stageFullscreenRef.current = nextFullscreen;
              applyFullscreenAttr(nextFullscreen);
            } catch {
            }
          };
          syncStageFullscreen();
          if (typeof bridge.subscribeWorkbenchMode === "function") {
            offMode = bridge.subscribeWorkbenchMode(syncStageFullscreen) || (() => {
            });
          }
        }).catch(() => {
        });
        return () => {
          alive = false;
          offMode();
          if (stageFullscreenRef.current) {
            stageFullscreenRef.current = false;
            applyFullscreenAttr(false);
          }
        };
      }, []);
      React.useEffect(() => {
        if (!win) return void 0;
        const syncNarrowViewport = (explicitMatches) => {
          const nextNarrow = typeof explicitMatches === "boolean" ? explicitMatches : isNarrowDesktopViewport(win);
          const transition = computeResponsiveSidebarTransition({
            wasNarrow: narrowViewportRef.current,
            nextNarrow,
            currentCollapsed: collapsedRef.current,
            autoCollapsedByNarrow: autoCollapsedByNarrowRef.current,
            userOverrodeNarrow: userOverrodeNarrowRef.current,
            stageFullscreen: stageFullscreenRef.current
          });
          narrowViewportRef.current = transition.isNarrow;
          autoCollapsedByNarrowRef.current = transition.autoCollapsedByNarrow;
          userOverrodeNarrowRef.current = transition.userOverrodeNarrow;
          if (transition.action === "collapse") {
            suppressCollapsedFocusRef.current = transition.suppressFocus;
            ctx.layout.toggleSidebar();
          } else if (transition.action === "restore") {
            ctx.layout.toggleSidebar();
          }
        };
        let mql = null;
        const onMediaChange = (event) => syncNarrowViewport(typeof event?.matches === "boolean" ? event.matches : void 0);
        const onResize = () => syncNarrowViewport();
        try {
          if (typeof win.matchMedia === "function") {
            mql = win.matchMedia(NARROW_DESKTOP_MEDIA_QUERY);
            if (typeof mql?.addEventListener === "function") {
              mql.addEventListener("change", onMediaChange);
            } else if (typeof mql?.addListener === "function") {
              mql.addListener(onMediaChange);
            }
          }
        } catch {
        }
        if (typeof win.addEventListener === "function") {
          win.addEventListener("resize", onResize);
        }
        syncNarrowViewport(typeof mql?.matches === "boolean" ? mql.matches : void 0);
        return () => {
          try {
            if (typeof mql?.removeEventListener === "function") {
              mql.removeEventListener("change", onMediaChange);
            } else if (typeof mql?.removeListener === "function") {
              mql.removeListener(onMediaChange);
            }
          } catch {
          }
          if (typeof win.removeEventListener === "function") {
            win.removeEventListener("resize", onResize);
          }
        };
      }, []);
      React.useEffect(() => {
        const getThemeService = () => (typeof ctx.get === "function" ? ctx.get("theme") : null) ?? ctx.theme;
        const applyTheme = (rawTheme) => applyHostPhytoryTheme(rawTheme, { doc, getThemeService });
        try {
          applyTheme(storage?.getItem?.(PHYTORY_THEME_KEY));
        } catch {
          applyTheme("archival-light");
        }
        let alive = true;
        let offTheme = () => {
        };
        bridgeReady.then((bridge) => {
          if (!alive || !bridge) return;
          if (typeof bridge.readTheme === "function") {
            applyTheme(bridge.readTheme());
          }
          if (typeof bridge.subscribeTheme === "function") {
            offTheme = bridge.subscribeTheme((nextTheme) => {
              if (alive) applyTheme(nextTheme);
            }) || (() => {
            });
          }
        }).catch(() => {
        });
        const onStorage = (event) => {
          if (event.key === PHYTORY_THEME_KEY) {
            applyTheme(event.newValue);
          }
        };
        win?.addEventListener?.("storage", onStorage);
        return () => {
          alive = false;
          offTheme();
          win?.removeEventListener?.("storage", onStorage);
        };
      }, []);
      React.useEffect(() => {
        const sync = () => setPanels(readPanels());
        const offPanels = ctx.slots.subscribe("sidebar.panellist", sync);
        const offLocale = ctx.locale.subscribe(sync);
        sync();
        return () => {
          offPanels();
          offLocale();
        };
      }, []);
      const toggle = () => {
        if (narrowViewportRef.current === true) {
          userOverrodeNarrowRef.current = true;
          autoCollapsedByNarrowRef.current = false;
        }
        suppressCollapsedFocusRef.current = false;
        toggleRef.current?.focus();
        ctx.layout.toggleSidebar();
      };
      const returnToCanvas = () => {
        setHomeError(null);
        openCanvasWorkbench({ onError: setHomeError });
      };
      const returnToWorkbench = () => {
        setHomeError(null);
        selectWorkbenchPanel();
      };
      const isWorkbenchActive = activePanel === workbenchPanelId;
      const showReturnBar = !isWorkbenchActive && !collapsed;
      const quickNewMode = railMode.route === "session" ? "session" : "canvas";
      const quickNewLabel = tWorkbench2(quickNewMode === "session" ? "newSession" : "newCanvas");
      const handleRailQuickNew = async () => {
        if (quickNewBusyRef.current) return;
        quickNewBusyRef.current = true;
        setHomeError(null);
        try {
          const bridge = await bridgeReady;
          const liveMode = typeof bridge?.readWorkbenchMode === "function" ? bridge.readWorkbenchMode() : railMode;
          const wsSnapshot = ctx.workspaces?.list?.getSnapshot?.();
          const wsItems = Array.isArray(wsSnapshot?.items) ? wsSnapshot.items : [];
          const fallbackWsId = (typeof hostBridge?.researchMaterials?.getDefaultWorkspaceId === "function" ? hostBridge.researchMaterials.getDefaultWorkspaceId() : null) ?? wsItems[0]?.workspaceId ?? null;
          const activeWsId = typeof liveMode?.workspaceId === "string" && liveMode.workspaceId.trim() || fallbackWsId || null;
          if (liveMode?.route === "session") {
            await createNewSessionInScope({
              workspaceId: activeWsId,
              bridge,
              onError: setHomeError
            });
          } else {
            if (typeof bridge?.createProject !== "function") {
              throw new Error("Workbench canvas bridge unavailable");
            }
            const createdId = await Promise.resolve(
              activeWsId ? bridge.createProject(void 0, { workspaceId: activeWsId }) : bridge.createProject()
            );
            if (typeof createdId === "string" && createdId !== "") {
              selectWorkbenchPanel();
            }
          }
        } catch (error) {
          setHomeError(describeError(error));
        } finally {
          quickNewBusyRef.current = false;
        }
      };
      const brandContent = [
        h(
          "span",
          { key: "mark", className: "dsh-td-sidebar-mark" },
          renderSlot("sidebar.brand.mark", { size: 28, omitTitle: true }, { fallback: h(BrandMark, { size: 28, omitTitle: true }) })
        ),
        h(
          "span",
          { key: "wordmark", className: "dsh-td-sidebar-wordmark", hidden: collapsed },
          renderSlot("sidebar.brand.name", {}, { fallback: h(BrandName) })
        )
      ];
      return h(
        "aside",
        {
          className: "dsh-td-sidebar" + (collapsed ? " is-collapsed" : ""),
          "aria-label": tWorkbench2("navigation"),
          "data-td-sidebar": "",
          "data-td-sidebar-collapsed": String(collapsed)
        },
        h(
          "div",
          { className: "dsh-td-sidebar-brand" },
          showReturnBar ? h(
            "div",
            {
              className: "dsh-td-sidebar-brand-identity",
              "data-td-sidebar-brand-identity": ""
            },
            ...brandContent
          ) : h(
            "button",
            {
              type: "button",
              className: "dsh-td-sidebar-brand-btn",
              "data-td-sidebar-brand-home": "",
              "aria-label": tWorkbench2("home"),
              title: tWorkbench2("home"),
              onClick: isWorkbenchActive ? returnToCanvas : returnToWorkbench
            },
            ...brandContent
          ),
          h(
            "button",
            {
              ref: toggleRef,
              type: "button",
              className: "dsh-td-sidebar-icon",
              "aria-label": tWorkbench2(collapsed ? "expand" : "collapse"),
              title: tWorkbench2(collapsed ? "expand" : "collapse"),
              "aria-expanded": !collapsed,
              "data-td-sidebar-toggle": "",
              onClick: toggle
            },
            h(SidebarIcon, { name: collapsed ? "expand" : "collapse" }),
            renderSlot("sidebar.toggle.badge", {})
          )
        ),
        showReturnBar ? h(
          "button",
          {
            type: "button",
            className: "dsh-td-sidebar-return",
            "data-td-sidebar-return": "",
            title: tWorkbench2("home"),
            onClick: returnToWorkbench
          },
          h(SidebarIcon, { name: "arrowLeft", size: 15 }),
          h("span", {}, tWorkbench2("home"))
        ) : null,
        h(
          "div",
          { className: "dsh-td-sidebar-rail-actions", hidden: !collapsed },
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-sidebar-icon",
              "aria-label": `${tWorkbench2("search")} (⌘K)`,
              title: `${tWorkbench2("search")} (⌘K)`,
              "data-td-sidebar-rail-search": "",
              onClick: focusSidebarSearchInput
            },
            h(SidebarIcon, { name: "search", size: 17 })
          ),
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-sidebar-icon",
              "aria-label": quickNewLabel,
              title: quickNewLabel,
              "data-td-sidebar-quick-new": "",
              "data-td-quick-new-mode": quickNewMode,
              onClick: () => {
                void handleRailQuickNew();
              }
            },
            h(SidebarIcon, { name: "plus", size: 18 })
          )
        ),
        homeError ? h("p", { role: "alert", className: "dsh-td-ws-note is-error" }, homeError) : null,
        h(
          "div",
          { className: "dsh-td-sidebar-browser", hidden: collapsed },
          renderSlot("sidebar.workspaces", {
            wide: true,
            expandSidebar: toggle,
            isWorkbenchActive
          }, {
            hookContext: {
              useSectionScroller: () => ({ ref: () => {
              }, scrollToTop: () => {
              } })
            }
          })
        ),
        h(
          "div",
          { className: "dsh-td-sidebar-foot" },
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-sidebar-icon",
              hidden: !collapsed,
              "aria-label": tWorkbench2("tools"),
              title: tWorkbench2("tools"),
              "data-td-sidebar-rail-tools": "",
              onClick: () => {
                setToolsOpen(true);
                toggle();
              }
            },
            h(SidebarIcon, { name: "tools" })
          ),
          h(
            "details",
            {
              className: "dsh-td-sidebar-disclosure",
              hidden: collapsed,
              open: toolsOpen,
              "data-td-tools": "",
              onToggle: (event) => setToolsOpen(event.currentTarget.open)
            },
            h(
              "summary",
              {},
              h(SidebarIcon, { name: "tools", size: 16 }),
              tWorkbench2("tools"),
              h("span", { className: "dsh-td-chevron" }, h(SidebarIcon, { name: "chevron", size: 14 }))
            ),
            panels.map((panel) => h(
              "button",
              {
                key: panel.id,
                type: "button",
                className: "dsh-td-sidebar-panel",
                "aria-label": panel.label,
                "data-td-host-panel": panel.id,
                "aria-current": activePanel === panel.id ? "page" : void 0,
                onClick: () => ctx.layout.selectPanel(panel.id)
              },
              renderSlot("sidebar.panellist", { size: 16, active: activePanel === panel.id }, { only: panel.id }),
              panel.label
            ))
          ),
          h(
            "div",
            { className: "dsh-td-sidebar-account" },
            renderSlot("sidebar.settings", { wide: !collapsed }),
            renderSlot("sidebar.footer.action", { wide: !collapsed })
          )
        )
      );
    };
    const handleMenuKeyDown = (event) => {
      const key = event?.key;
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
      const container = event?.currentTarget;
      if (!container || typeof container.querySelectorAll !== "function") return;
      const items = [...container.querySelectorAll('button[role^="menuitem"]')].filter((item) => !item.disabled && item.getAttribute?.("aria-disabled") !== "true");
      if (items.length === 0) return;
      const active = doc?.activeElement;
      const current = items.indexOf(active);
      const nextIndex = key === "Home" ? 0 : key === "End" ? items.length - 1 : current < 0 ? key === "ArrowUp" ? items.length - 1 : 0 : (current + (key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      event.preventDefault?.();
      items[nextIndex]?.focus?.();
    };
    const WorkbenchWorkspaces = (props) => {
      const {
        wide,
        expandSidebar,
        useSessions,
        useWorkspaces,
        renderSlot,
        renderFactorySlot,
        projects: projectBridge,
        openSession: openHostSession,
        currentSession: readCurrentSession,
        isWorkbenchActive = true
      } = props;
      const sessionState = useSessions((state) => state);
      const workspaceState = useWorkspaces((state) => state);
      const [searchQuery, setSearchQuery] = React.useState("");
      const initialExpansionRef = React.useRef(null);
      if (initialExpansionRef.current === null) {
        initialExpansionRef.current = readSidebarGroupExpansion(storage);
      }
      const [groupExpansion, setGroupExpansion] = React.useState(initialExpansionRef.current);
      const groupExpansionRef = React.useRef(groupExpansion);
      groupExpansionRef.current = groupExpansion;
      const setGroupExpanded = (key, expanded) => {
        setGroupExpansion((prev) => {
          const next = { ...prev, [key]: Boolean(expanded) };
          groupExpansionRef.current = next;
          writeSidebarGroupExpansion(storage, next);
          return next;
        });
      };
      const [canvasWatermarks, setCanvasWatermarks] = React.useState({});
      const [sessionWatermarks, setSessionWatermarks] = React.useState({});
      const [showArchivedCanvasesByGroup, setShowArchivedCanvasesByGroup] = React.useState({});
      const [showArchivedSessionsByGroup, setShowArchivedSessionsByGroup] = React.useState({});
      const [workbenchMode, setWorkbenchMode] = React.useState({
        route: "canvas",
        sessionId: null,
        workspaceId: null
      });
      const [sessionActivities, setSessionActivities] = React.useState({});
      const [sessionError, setSessionError] = React.useState(null);
      const [sessionFilter, setSessionFilter] = React.useState("");
      const [associations, setAssociations] = React.useState({ status: "loading", items: [], error: null });
      const [associationReload, setAssociationReload] = React.useState(0);
      const [projectState, setProjectState] = React.useState({ activeId: null, projects: [] });
      const [bridgeApi, setBridgeApi] = React.useState(null);
      const bridgeApiRef = React.useRef(null);
      bridgeApiRef.current = bridgeApi;
      const [bridgeError, setBridgeError] = React.useState(null);
      const [canvasRenaming, setCanvasRenaming] = React.useState(null);
      const [canvasRenameBusy, setCanvasRenameBusy] = React.useState(false);
      const canvasRenameLock = React.useRef(false);
      const [canvasAskDelete, setCanvasAskDelete] = React.useState(null);
      const [canvasNote, setCanvasNote] = React.useState(null);
      const [menuId, setMenuId] = React.useState(null);
      const [moveCanvasMenuId, setMoveCanvasMenuId] = React.useState(null);
      const [renaming, setRenaming] = React.useState(null);
      const [busyId, setBusyId] = React.useState(null);
      const [rowNote, setRowNote] = React.useState(null);
      const [archiveAsk, setArchiveAsk] = React.useState(null);
      const [content, setContent] = React.useState({ status: "idle", items: [], hasMore: false, error: null });
      const [wsRenaming, setWsRenaming] = React.useState(null);
      const [wsAskDelete, setWsAskDelete] = React.useState(null);
      const [wsNote, setWsNote] = React.useState(null);
      const [dirFlowOpen, setDirFlowOpen] = React.useState(false);
      const [dirFlowBusy, setDirFlowBusy] = React.useState(false);
      const searchInputRef = React.useRef(null);
      const menuAnchorRefs = React.useRef(/* @__PURE__ */ new Map());
      const getMenuAnchorRef = (key) => {
        let refObj = menuAnchorRefs.current.get(key);
        if (!refObj) {
          refObj = { current: null };
          menuAnchorRefs.current.set(key, refObj);
        }
        return refObj;
      };
      const closeAllMenus = () => {
        setMenuId(null);
        setMoveCanvasMenuId(null);
      };
      React.useEffect(() => {
        if (canvasNote?.kind !== "ok") return void 0;
        const timer = setTimer(() => setCanvasNote(null), SIDEBAR_NOTE_DISMISS_MS);
        return () => clearTimer(timer);
      }, [canvasNote]);
      React.useEffect(() => {
        if (rowNote?.kind !== "ok") return void 0;
        const timer = setTimer(() => setRowNote(null), SIDEBAR_NOTE_DISMISS_MS);
        return () => clearTimer(timer);
      }, [rowNote]);
      React.useEffect(() => {
        if (wsNote?.kind !== "ok") return void 0;
        const timer = setTimer(() => setWsNote(null), SIDEBAR_NOTE_DISMISS_MS);
        return () => clearTimer(timer);
      }, [wsNote]);
      React.useEffect(() => {
        let alive = true;
        let unsubscribe = () => {
        };
        const ready = projectBridge?.ready;
        if (typeof ready !== "function") return () => {
        };
        Promise.resolve(ready()).then((bridge) => {
          if (!alive || bridge === null || bridge === void 0) return;
          setBridgeApi(bridge);
          const load = () => {
            bridge.snapshot().then((snapshot) => {
              if (alive) {
                setProjectState(snapshot);
                setBridgeError(null);
              }
            }).catch((error) => {
              if (alive) setBridgeError(error instanceof Error ? error.message : String(error));
            });
          };
          load();
          unsubscribe = bridge.subscribe(load);
        }).catch((error) => {
          if (alive) setBridgeError(error instanceof Error ? error.message : String(error));
        });
        return () => {
          alive = false;
          unsubscribe();
        };
      }, [projectBridge]);
      React.useEffect(() => {
        if (!bridgeApi) return void 0;
        const syncMode = () => {
          if (typeof bridgeApi.readWorkbenchMode !== "function") return;
          try {
            const next = bridgeApi.readWorkbenchMode();
            if (!next || typeof next !== "object") return;
            setWorkbenchMode(next);
          } catch {
          }
        };
        syncMode();
        const offMode = typeof bridgeApi.subscribeWorkbenchMode === "function" ? bridgeApi.subscribeWorkbenchMode(syncMode) : () => {
        };
        const syncSessionActivities = () => {
          if (typeof bridgeApi.readSessionActivities !== "function") return;
          try {
            const next = bridgeApi.readSessionActivities();
            if (next && typeof next === "object") setSessionActivities(next);
          } catch {
          }
        };
        syncSessionActivities();
        const offSessionActivities = typeof bridgeApi.subscribeSessionActivities === "function" ? bridgeApi.subscribeSessionActivities(syncSessionActivities) : () => {
        };
        return () => {
          offMode?.();
          offSessionActivities?.();
        };
      }, [bridgeApi]);
      React.useEffect(() => {
        if (!bridgeApi) return void 0;
        let alive = true;
        let generation = 0;
        const load = () => {
          const current = ++generation;
          setAssociations((previous) => ({ ...previous, status: "loading", error: null }));
          Promise.resolve().then(() => bridgeApi.sessionAssociations()).then((items) => {
            if (alive && current === generation) setAssociations({ status: "ready", items, error: null });
          }).catch((error) => {
            if (alive && current === generation) setAssociations((previous) => ({ ...previous, status: "error", error: describeError(error) }));
          });
        };
        load();
        const offProjects = bridgeApi.subscribe(load);
        const offAssociations = bridgeApi.subscribeSessionAssociations(load);
        return () => {
          alive = false;
          offProjects();
          offAssociations();
        };
      }, [bridgeApi, associationReload]);
      const prevCanvasRenameNavRef = React.useRef({
        activeId: projectState.activeId,
        route: workbenchMode.route
      });
      React.useEffect(() => {
        const prev = prevCanvasRenameNavRef.current;
        if (prev.activeId !== projectState.activeId || prev.route !== workbenchMode.route) {
          prevCanvasRenameNavRef.current = {
            activeId: projectState.activeId,
            route: workbenchMode.route
          };
          setCanvasRenaming(null);
        }
      }, [projectState.activeId, workbenchMode.route]);
      React.useEffect(() => {
        if (canvasRenaming === null || !doc) return void 0;
        const targetId = canvasRenaming.id;
        const onPointerDown = (event) => {
          if (canvasRenameLock.current) return;
          const target = event?.target;
          if (target && typeof target.closest === "function" && target.closest("[data-td-canvas-rename-form]") !== null) return;
          setCanvasRenaming(null);
        };
        const onKeyDown = (event) => {
          if (event?.key !== "Escape" || event?.isComposing || canvasRenameLock.current) return;
          event.preventDefault?.();
          setCanvasRenaming((current) => current?.id === targetId ? null : current);
          if (typeof requestAnimationFrameFn === "function") {
            requestAnimationFrameFn(() => {
              const escaped = typeof cssEscape === "function" ? cssEscape(targetId) : targetId;
              const row = doc.querySelector?.(`[data-td-project="${escaped}"]`);
              (row ?? doc.querySelector?.("[data-td-workspaces-search]"))?.focus?.();
            });
          }
        };
        doc.addEventListener?.("pointerdown", onPointerDown, true);
        doc.addEventListener?.("keydown", onKeyDown);
        return () => {
          doc.removeEventListener?.("pointerdown", onPointerDown, true);
          doc.removeEventListener?.("keydown", onKeyDown);
        };
      }, [canvasRenaming?.id]);
      React.useEffect(() => {
        const trimmed = searchQuery.trim();
        if (trimmed === "") {
          setContent({ status: "idle", items: [], hasMore: false, error: null });
          return void 0;
        }
        const controller = AbortControllerCtor ? new AbortControllerCtor() : { signal: { aborted: false }, abort() {
          this.signal.aborted = true;
        } };
        setContent({ status: "loading", items: [], hasMore: false, error: null });
        const timer = setTimer(() => {
          const sessions = ctx.sessions;
          if (sessions === null || sessions === void 0 || typeof sessions.search !== "function") {
            setContent({ status: "error", items: [], hasMore: false, error: tWorkbench2("contentSearchUnavailable") });
            return;
          }
          Promise.resolve(sessions.search(trimmed, controller.signal)).then((result) => {
            if (controller.signal.aborted) return;
            if (result !== null && result !== void 0 && result.ok === false) {
              if (isSessionContentSearchDisabledError(result.error)) {
                setContent({ status: "disabled", items: [], hasMore: false, error: null });
                return;
              }
              throw result.error instanceof Error ? result.error : new Error(result.error?.message ?? tWorkbench2("contentSearchFailed"));
            }
            const value = result !== null && result !== void 0 && result.ok === true ? result.value : result;
            setContent({
              status: "ready",
              items: Array.isArray(value?.items) ? value.items : [],
              hasMore: value?.hasMore === true,
              error: null
            });
          }).catch((error) => {
            if (controller.signal.aborted) return;
            if (isSessionContentSearchDisabledError(error)) {
              setContent({ status: "disabled", items: [], hasMore: false, error: null });
              return;
            }
            setContent({ status: "error", items: [], hasMore: false, error: describeError(error) });
          });
        }, 250);
        return () => {
          clearTimer(timer);
          controller.abort();
        };
      }, [searchQuery]);
      if (wide === false) {
        return h(
          "button",
          {
            type: "button",
            className: "dsh-td-ws-rail",
            title: tWorkbench2("workspaces"),
            "aria-label": tWorkbench2("workspaces"),
            "data-td-workspaces-rail": "",
            onClick: () => {
              try {
                expandSidebar?.();
              } catch {
              }
            }
          },
          h(WorkbenchIcon, { size: 18 })
        );
      }
      const sessionLabel = (session) => bridgeApi?.sessionLabel?.(session) ?? (session.title || session.id);
      let currentId = null;
      try {
        currentId = readCurrentSession?.()?.id ?? null;
      } catch {
        currentId = null;
      }
      const activeSessionModeId = resolveActiveSessionModeId({
        isWorkbenchActive,
        route: workbenchMode.route,
        workbenchSessionId: workbenchMode.sessionId
      });
      const activeStatusMap = workbenchMode.sessionActivities && typeof workbenchMode.sessionActivities === "object" ? workbenchMode.sessionActivities : sessionActivities;
      const defaultWorkspaceTitle = tWorkbench2("defaultWorkspaceName");
      const ungroupedTitle = tWorkbench2("ungroupedWorkspace");
      const tree = deriveWorkspaceTreeGroups({
        workspaces: workspaceState?.items ?? [],
        projects: projectState.projects ?? [],
        sessions: sessionState,
        searchQuery,
        sessionFilter,
        associations,
        pinnedSessionIds: workspaceState?.pinnedSessionIds ?? [],
        archivedSessionIds: workspaceState?.archivedSessionIds ?? [],
        currentSessionId: currentId,
        activeProjectId: projectState.activeId,
        activeSessionModeId,
        isWorkbenchActive,
        route: workbenchMode.route,
        sessionActivities: activeStatusMap,
        groupExpansion,
        canvasWatermarks,
        sessionWatermarks,
        sessionLabel,
        localizedDefaultWorkspaceTitle: defaultWorkspaceTitle,
        ungroupedTitle
      });
      const {
        workspaceItems,
        needle,
        groups,
        pinned,
        allAssociatedIds,
        scopedAssociations,
        unavailableAssociations,
        inScope
      } = tree;
      const filterProjects = new Map((projectState.projects ?? []).map((project) => [project.id, { ...project, lifecycle: project.archived ? "archived" : "active" }]));
      for (const association of associations.items) {
        if (!filterProjects.has(association.projectId)) {
          filterProjects.set(association.projectId, {
            id: association.projectId,
            name: association.projectName,
            lifecycle: association.lifecycle
          });
        }
      }
      const lifecycleLabel = (lifecycle) => lifecycle === "archived" ? tWorkbench2("lifecycleArchivedCanvas") : lifecycle === "deleted" ? tWorkbench2("lifecycleDeletedCanvas") : lifecycle === "unknown" ? tWorkbench2("lifecycleUnknownCanvas") : "";
      const filterProject = filterProjects.get(sessionFilter);
      const contentItems = content.items.filter((item) => inScope(item?.sessionId));
      const canReference = bridgeError === null && projectState.source === "project" && projectState.readOnly === false && !projectState.switchingProject && projectState.projects?.some((project) => project.id === projectState.activeId && !project.archived);
      const resolveWorkspaceForSession = (sessionId) => {
        const row = sessionState?.byId?.[sessionId];
        const matched = workspaceItems.find((ws) => (ws.sessionIds ?? []).includes(sessionId) || row && cwdMatchesWorkspace(row.cwd, ws.path));
        return matched ? matched.workspaceId : void 0;
      };
      const openSessionInMode = (sessionId) => {
        setSessionError(null);
        setCanvasRenaming(null);
        const wsId = resolveWorkspaceForSession(sessionId);
        openSessionWorkbench(
          sessionId,
          wsId !== void 0 ? { workspaceId: wsId } : {},
          { bridge: bridgeApi, onError: setSessionError }
        );
      };
      const createSessionInWorkspace = async (workspace) => {
        setSessionError(null);
        setSessionFilter("");
        if (workspace?.workspaceId) setGroupExpanded(workspace.workspaceId, true);
        try {
          await createNewSessionInScope({
            workspace,
            bridge: bridgeApi,
            onError: setSessionError
          });
        } catch (error) {
          setSessionError(describeError(error));
        }
      };
      const callWorkspace = (name, ...args) => {
        const service = ctx.uiWorkspace;
        const fn = service?.[name];
        if (typeof fn !== "function") return Promise.reject(new Error(formatText("hostMissingMethod", { name })));
        return Promise.resolve(fn.apply(service, args));
      };
      const renameHostSession = async (sessionId, title) => {
        const sessions = ctx.sessions;
        if (typeof sessions?.using !== "function") throw new Error(tWorkbench2("hostMissingSessionRename"));
        const result = await sessions.using(
          sessionId,
          { source: "workspaceOperation" },
          (reference) => reference.binding.session.rename(title)
        );
        if (result === null || result === void 0 || result.ok !== true) {
          throw new Error(result?.error?.message ?? tWorkbench2("renameFailed"));
        }
      };
      const noteFor = (id, kind, text) => setRowNote({ id, kind, text });
      const withBusy = async (id, task) => {
        setBusyId(id);
        setRowNote(null);
        try {
          await task();
        } catch (error) {
          noteFor(id, "error", describeError(error));
        } finally {
          setBusyId(null);
        }
      };
      const togglePin = (session) => withBusy(session.id, async () => {
        const isPinned = pinned.has(session.id);
        await callWorkspace(isPinned ? "unpinSession" : "pinSession", session.id);
        noteFor(session.id, "ok", tWorkbench2(isPinned ? "sessionUnpinnedOk" : "sessionPinnedOk"));
      });
      const archiveSession = (session) => withBusy(session.id, async () => {
        try {
          await callWorkspace("archiveSession", session.id);
          noteFor(session.id, "ok", tWorkbench2("sessionArchivedOk"));
        } catch (error) {
          const activity = extractArchiveActivity(error);
          if (activity === void 0) throw error;
          setArchiveAsk({ id: session.id, title: session.displayTitle || session.id, activity });
        }
      });
      const stopAndArchive = async () => {
        const ask = archiveAsk;
        if (ask === null) return;
        setArchiveAsk(null);
        await withBusy(ask.id, async () => {
          await callWorkspace("archiveSession", ask.id, { stopActivity: true });
          noteFor(ask.id, "ok", formatText("sessionStoppedAndArchivedOk", { count: ask.activity.length }));
        });
      };
      const unarchiveSession = (session) => withBusy(session.id, async () => {
        await callWorkspace("unarchiveSession", session.id);
        noteFor(session.id, "ok", tWorkbench2("sessionUnarchivedOk"));
      });
      const forkSession = (session) => withBusy(session.id, async () => {
        await callWorkspace("forkSession", session.id, (childId) => {
          openSessionInMode(childId);
        });
        noteFor(session.id, "ok", tWorkbench2("sessionForkedOk"));
      });
      const copySessionId = (session) => withBusy(session.id, async () => {
        try {
          const { writeClipboardText } = await loadWorkbench();
          await writeClipboardText(session.id);
          noteFor(session.id, "ok", formatText("sessionIdCopiedOk", { prefix: session.id.slice(0, 8) }));
        } catch {
          noteFor(session.id, "error", formatText("sessionIdCopyFailed", { id: session.id }));
        }
      });
      const callBridge = (name, ...args) => {
        const fn = bridgeApi?.[name];
        if (typeof fn !== "function") return Promise.reject(new Error(tWorkbench2("canvasBridgeUnavailable")));
        return Promise.resolve(fn.apply(bridgeApi, args)).then((result) => {
          if (result === false || result === null) throw new Error(tWorkbench2("operationIncomplete"));
          return result;
        });
      };
      const referenceSession = (session, projectId) => withBusy(session.id, async () => {
        await callBridge("referenceSession", session.id, projectId);
        noteFor(session.id, "ok", tWorkbench2("sessionLinkedOk"));
      });
      const retryAssociation = async (item) => {
        setBusyId(item.sessionId);
        setSessionError(null);
        try {
          await callBridge("retrySessionAssociation", item.repairIdentity);
          setAssociationReload((value) => value + 1);
        } catch (error) {
          setSessionError(describeError(error));
        } finally {
          setBusyId(null);
        }
      };
      const renderAssociationSource = (item) => h(
        "div",
        {
          key: item.projectId,
          className: "dsh-td-association-source",
          "data-td-association-source": "",
          "data-project-id": item.projectId,
          "data-session-id": item.sessionId,
          "data-lifecycle": item.lifecycle,
          "data-association-state": item.associationState
        },
        item.projectName,
        lifecycleLabel(item.lifecycle) ? ` · ${lifecycleLabel(item.lifecycle)}` : "",
        item.source === "reference" ? tWorkbench2("associationSourceReference") : "",
        item.associationState === "pending" ? h("span", { role: "status" }, tWorkbench2("associationPendingStatus")) : null,
        item.associationState === "pending" && item.repairIdentity ? h(
          "button",
          {
            type: "button",
            "data-td-association-retry": item.sessionId,
            disabled: !canReference || busyId === item.sessionId,
            onClick: () => {
              void retryAssociation(item);
            }
          },
          tWorkbench2(busyId === item.sessionId ? "associationRepairing" : "associationRepair")
        ) : null
      );
      const commitRename = async (session) => {
        const draft = (renaming?.draft ?? "").trim();
        setRenaming(null);
        if (draft === "" || draft === (session.title ?? "")) return;
        await withBusy(session.id, async () => {
          await renameHostSession(session.id, draft);
          if (typeof bridgeApiRef.current?.notifySessionRenamed === "function") {
            try {
              await bridgeApiRef.current.notifySessionRenamed(session.id, draft);
            } catch {
            }
          } else if (typeof win?.dispatchEvent === "function" && typeof CustomEventCtor === "function") {
            win.dispatchEvent(new CustomEventCtor("wb-session-renamed", { detail: { sessionId: session.id, title: draft } }));
          }
          noteFor(session.id, "ok", formatText("sessionRenamedOk", { title: draft }));
        });
      };
      const callWorkspaces = (name, ...args) => {
        const service = ctx.workspaces;
        const fn = service?.[name];
        if (typeof fn !== "function") return Promise.reject(new Error(formatText("hostMissingMethod", { name })));
        return Promise.resolve(fn.apply(service, args));
      };
      const openWorkspaceCreateDialogFallback = async () => {
        setWsNote(null);
        closeAllMenus();
        selectWorkbenchPanel();
        try {
          const bridge = typeof bridgeApi?.openWorkspaceInitDialog === "function" ? bridgeApi : (await loadWorkbench())?.sidebarBridge ?? null;
          if (typeof bridge?.openWorkspaceInitDialog !== "function") {
            setWsNote({ kind: "error", text: tWorkbench2("workspaceCreateNotReady") });
            return;
          }
          const opened = await Promise.resolve(bridge.openWorkspaceInitDialog({
            mode: "onboarding",
            preserveActiveCanvasBinding: true
          }));
          if (opened === false) {
            setWsNote({ kind: "error", text: tWorkbench2("workspaceCreateReadOnly") });
          }
        } catch (error) {
          setWsNote({ kind: "error", text: formatText("workspaceCreateFailed", { error: describeError(error) }) });
        }
      };
      const adoptWorkspacePath = async (rawPath) => {
        const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
        if (!trimmed) return null;
        setDirFlowBusy(true);
        setWsNote(null);
        try {
          let adopted = null;
          if (typeof hostBridge?.researchMaterials?.createWorkspace === "function") {
            adopted = await hostBridge.researchMaterials.createWorkspace({ path: trimmed });
          } else {
            adopted = await callWorkspaces("create", { path: trimmed });
          }
          setDirFlowOpen(false);
          if (adopted?.workspaceId) {
            setGroupExpanded(adopted.workspaceId, true);
          }
          const displayTitle = workspaceDisplayTitle(
            adopted?.title || trimmed.replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop() || trimmed,
            defaultWorkspaceTitle
          );
          setWsNote({ kind: "ok", text: formatText("workspaceAddedOk", { title: displayTitle }) });
          return adopted;
        } catch (error) {
          setDirFlowOpen(false);
          setWsNote({ kind: "error", text: formatText("workspaceAddFailed", { error: describeError(error) }) });
          return null;
        } finally {
          setDirFlowBusy(false);
        }
      };
      const hasDirectoryFlowSlot = () => {
        if (typeof renderFactorySlot !== "function" && typeof renderSlot !== "function") return false;
        const entries = typeof ctx.slots?.entries === "function" ? ctx.slots.entries("sidebar.workspaces.directoryFlow") : typeof ctx.slots?.entriesOfSlot === "function" ? ctx.slots.entriesOfSlot("sidebar.workspaces.directoryFlow") : [];
        return Array.isArray(entries) && entries.length > 0;
      };
      const handleAddWorkspace = async () => {
        if (dirFlowBusy) return;
        setWsNote(null);
        closeAllMenus();
        if (hasDirectoryFlowSlot()) {
          setDirFlowOpen(true);
          return;
        }
        if (typeof ctx.uiWorkspace?.pickDirectory === "function") {
          try {
            const picked = typeof hostBridge?.researchMaterials?.pickDirectory === "function" ? await hostBridge.researchMaterials.pickDirectory() : await ctx.uiWorkspace.pickDirectory();
            if (typeof picked === "string" && picked.trim() !== "") {
              await adoptWorkspacePath(picked);
            }
            return;
          } catch {
          }
        }
        await openWorkspaceCreateDialogFallback();
      };
      const commitWorkspaceRename = async () => {
        const draft = wsRenaming;
        setWsRenaming(null);
        const title = (draft?.draft ?? "").trim();
        if (draft === null || title === "" || title === draft.title) return;
        try {
          await callWorkspaces("rename", draft.workspaceId, title);
          setWsNote({ kind: "ok", text: formatText("workspaceRenamedOk", { title }) });
        } catch (error) {
          setWsNote({ kind: "error", text: formatText("workspaceRenameFailed", { error: describeError(error) }) });
        }
      };
      const deleteWorkspace = async () => {
        const target = wsAskDelete;
        setWsAskDelete(null);
        if (target === null) return;
        try {
          await callWorkspaces("delete", target.workspaceId);
          setGroupExpanded(UNGROUPED_WORKSPACE_KEY, true);
          setWsNote({ kind: "ok", text: tWorkbench2("workspaceRemovedOk") });
        } catch (error) {
          setWsNote({ kind: "error", text: formatText("workspaceRemoveFailed", { error: describeError(error) }) });
        }
      };
      const menuItem = (key, label, onClick, disabled, options = {}) => h(
        "button",
        {
          key,
          type: "button",
          role: options.role ?? "menuitem",
          ...options.checked !== void 0 ? { "aria-checked": options.checked ? "true" : "false" } : {},
          className: options.danger ? "is-danger" : options.className || void 0,
          "data-td-action": options.dataAction !== void 0 ? options.dataAction : key,
          ...options.extraProps ?? {},
          disabled: disabled === true,
          onClick
        },
        label
      );
      const renderSessionMenu = (session, isArchived, menuKey, anchorRef) => h(
        FloatingPopover,
        {
          open: true,
          anchorRef,
          onClose: () => setMenuId((cur) => cur === menuKey ? null : cur),
          placement: "bottom-end",
          offset: 4,
          minWidth: 196,
          estimatedWidth: 210,
          estimatedHeight: 248,
          scrollBehavior: "close",
          role: "menu",
          className: "dsh-td-ws-menu",
          ariaLabel: formatText("sessionActionsAria", { label: sessionLabel(session) }),
          onKeyDown: handleMenuKeyDown,
          "data-td-menu-root": "",
          "data-td-session-menu": session.id
        },
        isArchived ? menuItem("unarchive", tWorkbench2("actionUnarchive"), () => {
          closeAllMenus();
          void unarchiveSession(session);
        }, busyId === session.id) : menuItem(
          pinned.has(session.id) ? "unpin" : "pin",
          tWorkbench2(pinned.has(session.id) ? "actionUnpin" : "actionPin"),
          () => {
            closeAllMenus();
            void togglePin(session);
          },
          busyId === session.id
        ),
        isArchived ? null : menuItem("rename", tWorkbench2("actionRename"), () => {
          closeAllMenus();
          setRenaming({ id: session.id, draft: session.title ?? "" });
        }, busyId === session.id),
        menuItem("fork", tWorkbench2("actionFork"), () => {
          closeAllMenus();
          void forkSession(session);
        }, busyId === session.id),
        menuItem(
          "session-associate",
          canReference ? formatText("actionLinkToCanvas", { name: projectState.activeName ?? tWorkbench2("currentCanvasFallback") }) : tWorkbench2("actionOpenEditableCanvasToLink"),
          () => {
            const projectId = projectState.activeId;
            closeAllMenus();
            void referenceSession(session, projectId);
          },
          !canReference || associations.status !== "ready" || busyId === session.id
        ),
        menuItem("open-in-host", tWorkbench2("openInHostSession"), () => {
          closeAllMenus();
          try {
            openHostSession?.(session.id);
          } catch (error) {
            setSessionError(describeError(error));
          }
        }, busyId === session.id),
        isArchived ? null : h("hr", { key: "sep", className: "dsh-td-ws-sep", "aria-hidden": "true" }),
        isArchived ? null : menuItem("archive", tWorkbench2("actionArchive"), () => {
          closeAllMenus();
          void archiveSession(session);
        }, busyId === session.id),
        menuItem("copy", tWorkbench2("actionCopySessionId"), () => {
          closeAllMenus();
          void copySessionId(session);
        }, false)
      );
      const addCanvas = async (targetWorkspaceId = null) => {
        setCanvasNote(null);
        setCanvasRenaming(null);
        const explicitWsId = typeof targetWorkspaceId === "string" && targetWorkspaceId.trim() ? targetWorkspaceId.trim() : null;
        if (explicitWsId) setGroupExpanded(explicitWsId, true);
        try {
          const createArgs = explicitWsId ? [void 0, { workspaceId: explicitWsId }] : [];
          const id = await callBridge("createProject", ...createArgs);
          if (typeof id === "string" && id !== "") {
            selectWorkbenchPanel();
            closeAllMenus();
          }
        } catch (error) {
          setCanvasNote({ kind: "error", text: formatText("canvasCreateFailed", { error: describeError(error) }) });
        }
      };
      const moveCanvasToWorkspace = async (canvas, targetWorkspace) => {
        if (!canvas?.id || !targetWorkspace?.workspaceId) return;
        closeAllMenus();
        setCanvasNote(null);
        try {
          const result = await callBridge("moveCanvasToWorkspace", canvas.id, targetWorkspace.workspaceId);
          if (result && typeof result === "object" && result.ok === false) {
            throw new Error(result.error || result.reason || tWorkbench2("operationIncomplete"));
          }
          setGroupExpanded(targetWorkspace.workspaceId, true);
          const targetLabel = workspaceDisplayTitle(targetWorkspace.title || targetWorkspace.workspaceId, defaultWorkspaceTitle);
          setCanvasNote({ kind: "ok", text: formatText("canvasMovedOk", { title: targetLabel }) });
        } catch (error) {
          setCanvasNote({ kind: "error", text: formatText("canvasMoveFailed", { error: describeError(error) }) });
        }
      };
      const closeCanvasRename = (id) => {
        setCanvasRenaming((current) => current?.id === id ? null : current);
        if (typeof requestAnimationFrameFn === "function" && doc) {
          requestAnimationFrameFn(() => {
            const escaped = typeof cssEscape === "function" ? cssEscape(id) : id;
            const row = doc.querySelector?.(`[data-td-project="${escaped}"]`);
            (row ?? doc.querySelector?.("[data-td-workspaces-search]"))?.focus?.();
          });
        }
      };
      const commitCanvasRename = async (canvas) => {
        if (canvasRenameLock.current || canvasRenaming?.id !== canvas.id) return;
        const draft = (canvasRenaming?.draft ?? "").trim();
        const created = canvasRenaming?.created === true;
        if (draft === "") {
          setCanvasRenaming((current) => ({ ...current, error: tWorkbench2("canvasNameEmptyError") }));
          return;
        }
        if (draft === (canvas.name ?? "")) {
          closeCanvasRename(canvas.id);
          return;
        }
        canvasRenameLock.current = true;
        setCanvasRenameBusy(true);
        setCanvasNote(null);
        try {
          await callBridge("renameProject", canvas.id, draft);
          closeCanvasRename(canvas.id);
          setCanvasNote({ kind: "ok", text: tWorkbench2(created ? "canvasCreatedOk" : "canvasRenamedOk") });
        } catch (error) {
          setCanvasRenaming((current) => current?.id === canvas.id ? { ...current, error: formatText("canvasRenameSaveFailed", { error: describeError(error) }) } : current);
        } finally {
          canvasRenameLock.current = false;
          setCanvasRenameBusy(false);
        }
      };
      const unlockCanvasTitle = async (canvas) => {
        try {
          await callBridge("unlockProjectTitle", canvas.id);
          setCanvasNote({ kind: "ok", text: tWorkbench2("canvasTitleUnlockedOk") });
        } catch (error) {
          setCanvasNote({ kind: "error", text: formatText("canvasTitleUnlockFailed", { error: describeError(error) }) });
        }
      };
      const regenerateCanvasTitle = async (canvas) => {
        try {
          const fn = bridgeApi?.regenerateProjectTitle;
          if (typeof fn !== "function") throw new Error(tWorkbench2("canvasBridgeUnavailable"));
          const updated = await Promise.resolve(fn.call(bridgeApi, canvas.id));
          setCanvasNote({
            kind: "ok",
            text: tWorkbench2(updated === true ? "canvasTitleRegeneratedOk" : "canvasTitleRegenerateNoContent")
          });
        } catch (error) {
          setCanvasNote({ kind: "error", text: formatText("canvasTitleRegenerateFailed", { error: describeError(error) }) });
        }
      };
      const archiveCanvas = async (canvas, archived) => {
        try {
          await callBridge("archiveProject", canvas.id, archived);
          setCanvasNote({
            kind: "ok",
            text: tWorkbench2(archived ? "canvasArchivedOk" : "canvasUnarchivedOk")
          });
        } catch (error) {
          setCanvasNote({
            kind: "error",
            text: formatText(archived ? "canvasArchiveFailed" : "canvasUnarchiveFailed", { error: describeError(error) })
          });
        }
      };
      const deleteCanvas = async () => {
        const target = canvasAskDelete;
        setCanvasAskDelete(null);
        if (target === null) return;
        try {
          await callBridge("deleteProject", target.id);
          setCanvasNote({ kind: "ok", text: formatText("canvasDeletedOk", { name: target.name }) });
        } catch (error) {
          setCanvasNote({ kind: "error", text: formatText("canvasDeleteFailed", { error: describeError(error) }) });
        }
      };
      const renderCanvas = (canvas, isArchived) => {
        const menuKey = `cv:${canvas.id}`;
        const canvasAnchorRef = getMenuAnchorRef(menuKey);
        const isRenaming = canvasRenaming !== null && canvasRenaming.id === canvas.id;
        const open = () => {
          setCanvasRenaming(null);
          selectWorkbenchPanel();
          void callBridge("switchProject", canvas.id).catch((error) => {
            setCanvasNote({ kind: "error", text: formatText("canvasSwitchFailed", { error: describeError(error) }) });
          });
        };
        const isTitleLocked = canvas.titleLocked === true;
        const isCanvasActive = isWorkbenchActive && workbenchMode.route === "canvas" && !isArchived && canvas.id === projectState.activeId;
        const isMoveView = moveCanvasMenuId === canvas.id;
        return h(
          "div",
          {
            key: menuKey,
            className: "dsh-td-ws-item",
            "data-td-canvas-item": canvas.id,
            "data-td-canvas-locked": isTitleLocked ? "true" : "false",
            "data-td-canvas-title-source": canvas.titleSource ?? "",
            "data-td-canvas-workspace": canvas.workspaceId ?? ""
          },
          isRenaming ? h(
            "div",
            { className: "dsh-td-canvas-rename-form", "data-td-canvas-rename-form": canvas.id },
            h("input", {
              className: "dsh-td-ws-rename",
              value: canvasRenaming.draft,
              autoFocus: true,
              "aria-label": tWorkbench2("renameCanvasAria"),
              "data-td-canvas-rename": canvas.id,
              disabled: canvasRenameBusy,
              "aria-invalid": !!canvasRenaming.error,
              "aria-describedby": canvasRenaming.error ? `td-canvas-rename-error-${canvas.id}` : void 0,
              onChange: (event) => setCanvasRenaming((current) => ({
                id: canvas.id,
                draft: event.target.value,
                created: current?.id === canvas.id && current.created === true
              })),
              onKeyDown: (event) => {
                const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229);
                if (isIme || canvasRenameBusy) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitCanvasRename(canvas);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  closeCanvasRename(canvas.id);
                }
              }
            }),
            canvasRenaming.error ? h("small", { id: `td-canvas-rename-error-${canvas.id}`, role: "alert", "data-td-canvas-rename-error": "" }, canvasRenaming.error) : null,
            h(
              "div",
              { className: "dsh-td-canvas-rename-actions" },
              h("button", { type: "button", disabled: canvasRenameBusy, "data-td-canvas-rename-save": "", onClick: () => {
                void commitCanvasRename(canvas);
              } }, tWorkbench2(canvasRenameBusy ? "savingName" : "saveName")),
              h("button", { type: "button", disabled: canvasRenameBusy, "data-td-canvas-rename-cancel": "", onClick: () => closeCanvasRename(canvas.id) }, tWorkbench2("cancelRename"))
            ),
            canvasRenaming.created ? h("small", {}, tWorkbench2("canvasCreatedKeepDefaultHint")) : null
          ) : h(
            "button",
            {
              type: "button",
              className: "dsh-td-ws-row" + (isCanvasActive ? " is-active" : ""),
              title: isTitleLocked ? formatText("canvasTitleLockedTooltip", { name: canvas.name }) : canvas.name,
              "aria-current": isCanvasActive ? "true" : void 0,
              "data-td-project": isArchived ? void 0 : canvas.id,
              "data-td-canvas-archived": isArchived ? canvas.id : void 0,
              onClick: open,
              onDoubleClick: isArchived ? void 0 : (event) => {
                event.stopPropagation();
                closeAllMenus();
                setCanvasNote(null);
                setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? "", created: false });
              }
            },
            h(SidebarIcon, { name: "canvas", size: 15 }),
            h("span", { className: "dsh-td-ws-label" }, canvas.name),
            isArchived ? h("span", { className: "dsh-td-ws-badge", "data-td-canvas-archived-badge": "" }, tWorkbench2("archivedBadge")) : null
          ),
          h(
            "button",
            {
              ref: canvasAnchorRef,
              type: "button",
              className: "dsh-td-ws-more",
              hidden: isRenaming,
              disabled: canvasRenameBusy,
              "aria-haspopup": "menu",
              "aria-expanded": menuId === menuKey ? "true" : "false",
              "aria-label": formatText("canvasMoreActionsAria", { name: canvas.name }),
              "data-td-canvas-more": canvas.id,
              onClick: () => {
                setMoveCanvasMenuId(null);
                setMenuId(menuId === menuKey ? null : menuKey);
              }
            },
            "⋯"
          ),
          menuId === menuKey ? h(
            FloatingPopover,
            {
              open: true,
              anchorRef: canvasAnchorRef,
              onClose: () => {
                setMoveCanvasMenuId((cur) => cur === canvas.id ? null : cur);
                setMenuId((cur) => cur === menuKey ? null : cur);
              },
              placement: "bottom-end",
              offset: 4,
              minWidth: 196,
              estimatedWidth: 210,
              estimatedHeight: 248,
              scrollBehavior: "close",
              role: "menu",
              className: "dsh-td-ws-menu",
              ariaLabel: formatText("canvasActionsAria", { name: canvas.name }),
              onKeyDown: handleMenuKeyDown,
              "data-td-menu-root": "",
              "data-td-canvas-menu": canvas.id
            },
            isMoveView ? [
              h(
                "div",
                { key: "move-head", className: "dsh-td-ws-menu-header" },
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-ws-menu-back",
                    "data-td-move-canvas-back": "",
                    "aria-label": tWorkbench2("moveCanvasBack"),
                    onClick: () => setMoveCanvasMenuId(null)
                  },
                  h(SidebarIcon, { name: "arrowLeft", size: 13 })
                ),
                h("span", { className: "dsh-td-ws-menu-title" }, tWorkbench2("moveCanvasMenuHeading"))
              ),
              h("hr", { key: "move-sep", className: "dsh-td-ws-sep", "aria-hidden": "true" }),
              workspaceItems.length === 0 ? h("div", { key: "move-empty", className: "dsh-td-ws-menu-status" }, tWorkbench2("moveCanvasNoOtherWorkspaces")) : workspaceItems.map((ws) => {
                const isCurrent = canvas.workspaceId === ws.workspaceId;
                const wsLabel = workspaceDisplayTitle(ws.title || ws.workspaceId, defaultWorkspaceTitle);
                return h(
                  "button",
                  {
                    key: `move-ws:${ws.workspaceId}`,
                    type: "button",
                    role: "menuitemradio",
                    "aria-checked": isCurrent ? "true" : "false",
                    disabled: isCurrent,
                    className: "dsh-td-ws-move-option" + (isCurrent ? " is-current" : ""),
                    "data-td-move-canvas-target": ws.workspaceId,
                    onClick: () => {
                      void moveCanvasToWorkspace(canvas, ws);
                    }
                  },
                  h(SidebarIcon, { name: "folder", size: 14 }),
                  h("span", { className: "dsh-td-ws-move-label" }, wsLabel),
                  isCurrent ? h("span", { className: "dsh-td-ws-badge" }, tWorkbench2("moveCanvasCurrentBadge")) : null
                );
              })
            ] : [
              !isArchived && isTitleLocked ? h(
                "div",
                { key: "lock-status", className: "dsh-td-ws-menu-status", "data-td-canvas-lock-status": canvas.id },
                h(SidebarIcon, { name: "lock", size: 12 }),
                tWorkbench2("canvasTitleLockedStatus")
              ) : null,
              menuItem("canvas-sessions", tWorkbench2("actionCanvasSessions"), () => {
                closeAllMenus();
                setSessionFilter(canvas.id);
              }),
              isArchived ? null : menuItem("canvas-rename", tWorkbench2("actionRenameCanvas"), () => {
                closeAllMenus();
                setCanvasNote(null);
                setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? "", created: false });
              }),
              isArchived ? null : menuItem(
                "canvas-move-workspace",
                tWorkbench2("actionMoveCanvasToWorkspace"),
                () => setMoveCanvasMenuId(canvas.id),
                workspaceItems.length === 0
              ),
              isArchived ? null : menuItem("canvas-regenerate-title", tWorkbench2("actionRegenerateTitle"), () => {
                closeAllMenus();
                void regenerateCanvasTitle(canvas);
              }),
              !isArchived && isTitleLocked ? menuItem("canvas-unlock-title", tWorkbench2("actionUnlockTitle"), () => {
                closeAllMenus();
                void unlockCanvasTitle(canvas);
              }) : null,
              isArchived ? menuItem("canvas-unarchive", tWorkbench2("actionUnarchive"), () => {
                closeAllMenus();
                void archiveCanvas(canvas, false);
              }) : menuItem("canvas-archive", tWorkbench2("actionArchive"), () => {
                closeAllMenus();
                void archiveCanvas(canvas, true);
              }),
              h("hr", { key: "canvas-sep", className: "dsh-td-ws-sep", "aria-hidden": "true" }),
              menuItem("canvas-delete", tWorkbench2("actionDeleteEllipsis"), () => {
                closeAllMenus();
                setCanvasAskDelete({ id: canvas.id, name: canvas.name ?? canvas.id });
              }, false, { danger: true })
            ]
          ) : null
        );
      };
      const renderContentHits = () => {
        if (searchQuery.trim() === "" || sessionFilter !== "" && associations.status !== "ready") return null;
        if (content.status === "disabled") {
          return h(
            "div",
            { className: "dsh-td-ws-note dsh-td-ws-search-degraded", "data-td-content-disabled": "" },
            tWorkbench2("titleSearchOnly")
          );
        }
        const settled = content.status === "ready" || content.status === "error";
        return h(
          "div",
          { "data-td-content-section": "" },
          h(
            "div",
            { className: "dsh-td-ws-section", "data-td-content-heading": "" },
            content.status === "ready" ? formatText(
              content.hasMore ? "contentSearchHeadingCountMore" : "contentSearchHeadingCount",
              { count: contentItems.length }
            ) : tWorkbench2("contentSearchHeading")
          ),
          content.status === "error" ? h("div", { className: "dsh-td-ws-note is-error", role: "alert", "data-td-content-error": "" }, formatText("contentSearchErrorBanner", { error: content.error ?? "" })) : content.status === "loading" ? h("div", { className: "dsh-td-ws-note", "data-td-content-loading": "" }, tWorkbench2("contentSearchLoading")) : contentItems.length === 0 ? settled ? h(
            "div",
            { className: "dsh-td-ws-note", "data-td-content-empty": "" },
            tWorkbench2(content.hasMore && sessionFilter !== "" ? "contentSearchEmptyFilteredMore" : "contentSearchEmpty")
          ) : null : contentItems.slice(0, 20).map((item, index) => {
            const sessionId = typeof item?.sessionId === "string" ? item.sessionId : "";
            const session = sessionState?.byId?.[sessionId];
            const title = session ? sessionLabel(session) : sessionId;
            return h(
              "button",
              {
                key: `${sessionId}-${index}`,
                type: "button",
                className: "dsh-td-ws-hit",
                "data-td-content-hit": sessionId,
                onClick: () => openSessionInMode(sessionId)
              },
              h("span", { className: "dsh-td-ws-hit-title" }, title),
              typeof item?.snippet === "string" && item.snippet !== "" ? h("span", { className: "dsh-td-ws-hit-snippet" }, item.snippet) : null
            );
          })
        );
      };
      const renderSession = (session, isArchived) => {
        const menuKey = `sn:${session.id}`;
        const sessionAnchorRef = getMenuAnchorRef(menuKey);
        const label = sessionLabel(session);
        const isUntitled = !session.title?.trim();
        const untitledMeta = isUntitled ? formatSidebarUntitledSessionMeta(session, { workspaces: workspaceItems }) : "";
        const isRenaming = renaming !== null && renaming.id === session.id;
        const note = rowNote !== null && rowNote.id === session.id ? rowNote : null;
        const isSessionActive = sessionRowActive({
          isWorkbenchActive,
          route: workbenchMode.route,
          activeSessionModeId,
          sessionId: session.id
        });
        const isCanvasLinked = allAssociatedIds.has(session.id);
        const rawActivity = !isArchived && activeStatusMap && typeof activeStatusMap === "object" ? activeStatusMap[session.id] : null;
        const activityStatus = rawActivity === "approval" || rawActivity === "running" ? rawActivity : null;
        return h(
          "div",
          { key: session.id, className: "dsh-td-ws-item", "data-td-session-item": session.id },
          isRenaming ? h("input", {
            className: "dsh-td-ws-rename",
            value: renaming.draft,
            autoFocus: true,
            "aria-label": tWorkbench2("renameSessionAria"),
            "data-td-rename-input": "",
            onChange: (event) => setRenaming({ id: session.id, draft: event.target.value }),
            onKeyDown: (event) => {
              const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229);
              if (isIme) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void commitRename(session);
              } else if (event.key === "Escape") {
                event.preventDefault();
                setRenaming(null);
                event.currentTarget.closest?.("[data-td-session-item]")?.querySelector?.("[data-td-session-more]")?.focus?.();
              }
            }
          }) : h(
            "button",
            {
              type: "button",
              className: "dsh-td-ws-row" + (isSessionActive ? " is-active" : ""),
              title: label,
              "aria-current": isSessionActive ? "true" : void 0,
              "data-td-session": session.id,
              "data-td-session-untitled": isUntitled ? "true" : "false",
              "data-td-session-archived": isArchived ? "true" : "false",
              "data-td-session-pinned": pinned.has(session.id) ? "true" : "false",
              "data-td-session-linked": isCanvasLinked ? "true" : "false",
              "data-td-session-activity": activityStatus || void 0,
              onClick: () => openSessionInMode(session.id)
            },
            h(SidebarIcon, { name: "session", size: 15 }),
            h(
              "span",
              { className: "dsh-td-ws-label" },
              isUntitled ? [
                h("span", { key: "title", className: "dsh-td-ws-session-title" }, tWorkbench2("untitledSession")),
                untitledMeta ? h("span", { key: "meta", className: "dsh-td-ws-session-meta" }, untitledMeta) : null
              ] : label
            ),
            activityStatus !== null ? h(
              "span",
              {
                className: `dsh-td-ws-activity-badge is-${activityStatus}`,
                "data-td-session-activity-badge": activityStatus,
                "aria-label": tWorkbench2(activityStatus === "approval" ? "sessionActivityApprovalAria" : "sessionActivityRunningAria")
              },
              h("span", { className: "dsh-td-ws-activity-dot", "aria-hidden": "true" }),
              h("span", null, tWorkbench2(activityStatus === "approval" ? "sessionActivityApproval" : "sessionActivityRunning"))
            ) : null,
            !isArchived && isCanvasLinked ? h("span", { className: "dsh-td-ws-linked-tag", "data-td-session-canvas-linked": session.id }, tWorkbench2("canvasLinkedBadge")) : null,
            isArchived ? h("span", { className: "dsh-td-ws-badge", "data-td-archived-badge": "" }, tWorkbench2("archivedBadge")) : null
          ),
          h(
            "button",
            {
              ref: sessionAnchorRef,
              type: "button",
              className: "dsh-td-ws-more",
              "aria-haspopup": "menu",
              "aria-expanded": menuId === menuKey ? "true" : "false",
              "aria-label": formatText("sessionMoreActionsAria", { label }),
              disabled: busyId === session.id,
              "data-td-session-more": session.id,
              onClick: () => {
                setMoveCanvasMenuId(null);
                setMenuId(menuId === menuKey ? null : menuKey);
              }
            },
            "⋯"
          ),
          menuId === menuKey ? renderSessionMenu(session, isArchived, menuKey, sessionAnchorRef) : null,
          associations.status !== "ready" || sessionFilter === "" ? null : scopedAssociations.filter((item) => item.sessionId === session.id).map(renderAssociationSource),
          note === null ? null : h(
            "div",
            {
              className: "dsh-td-ws-note" + (note.kind === "error" ? " is-error" : " is-toast"),
              role: note.kind === "error" ? "alert" : "status",
              "data-td-session-note": session.id
            },
            note.text
          )
        );
      };
      const renderWorkspaceGroup = (group) => {
        const wsId = group.workspaceId;
        const menuKey = wsId ? `ws:${wsId}` : null;
        const wsAnchorRef = menuKey ? getMenuAnchorRef(menuKey) : null;
        const isRenaming = wsId !== null && wsRenaming !== null && wsRenaming.workspaceId === wsId;
        const quickMode = workbenchMode.route === "session" ? "session" : "canvas";
        const quickCreateLabel = formatText(
          quickMode === "session" ? "workspaceQuickNewSessionAria" : "workspaceQuickNewCanvasAria",
          { title: group.title }
        );
        const showArchivedCanvases = Boolean(showArchivedCanvasesByGroup[group.key]);
        const showArchivedSessions = Boolean(showArchivedSessionsByGroup[group.key]);
        const toggleGroup = () => {
          if (group.expanded) {
            setCanvasWatermarks((prev) => {
              if (!Object.prototype.hasOwnProperty.call(prev, group.key)) return prev;
              const next = { ...prev };
              delete next[group.key];
              return next;
            });
            setSessionWatermarks((prev) => {
              if (!Object.prototype.hasOwnProperty.call(prev, group.key)) return prev;
              const next = { ...prev };
              delete next[group.key];
              return next;
            });
          }
          setGroupExpanded(group.key, !group.expanded);
        };
        const hasCanvasSubgroup = group.canvases.length > 0 || group.archivedCanvases.length > 0;
        const hasSessionSubgroup = group.sessions.length > 0 || group.archivedSessions.length > 0;
        return h(
          "div",
          {
            key: group.isUngrouped ? "__ungrouped__" : group.key,
            className: "dsh-td-ws-group" + (group.isUngrouped ? " is-ungrouped" : ""),
            role: "treeitem",
            "aria-expanded": group.expanded ? "true" : "false",
            "data-td-workspace-group": group.key,
            ...group.isUngrouped ? { "data-td-ungrouped-group": "" } : {}
          },
          h(
            "div",
            {
              className: "dsh-td-ws-group-head" + (group.containsCurrent ? " is-current" : ""),
              "data-td-workspace-header": group.key
            },
            isRenaming ? h("input", {
              className: "dsh-td-ws-rename",
              value: wsRenaming.draft,
              autoFocus: true,
              "aria-label": tWorkbench2("renameWorkspaceAria"),
              "data-td-workspace-rename": "",
              onChange: (event) => setWsRenaming({ ...wsRenaming, draft: event.target.value }),
              onKeyDown: (event) => {
                const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229);
                if (isIme) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitWorkspaceRename();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation?.();
                  setWsRenaming(null);
                }
              }
            }) : h(
              "button",
              {
                type: "button",
                className: "dsh-td-ws-group-toggle",
                "aria-expanded": group.expanded ? "true" : "false",
                "data-td-workspace-toggle": group.key,
                title: group.path ? `${group.title} (${group.path})` : group.title,
                onClick: toggleGroup
              },
              h("span", { className: "dsh-td-ws-section-chevron" }, h(SidebarIcon, { name: "chevron", size: 12 })),
              group.isUngrouped ? null : h(SidebarIcon, { name: "folder", size: 14 }),
              h("span", { className: "dsh-td-ws-group-title" }, group.title)
            ),
            !group.isUngrouped && !isRenaming ? h(
              "div",
              { className: "dsh-td-ws-group-actions" },
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-td-ws-group-action",
                  "data-td-workspace-quick-create": wsId,
                  "data-td-quick-create-mode": quickMode,
                  "aria-label": quickCreateLabel,
                  title: quickCreateLabel,
                  onClick: () => {
                    if (quickMode === "session") {
                      void createSessionInWorkspace(group.workspace);
                    } else {
                      void addCanvas(wsId);
                    }
                  }
                },
                h(SidebarIcon, { name: "plus", size: 14 })
              ),
              h(
                "button",
                {
                  ref: wsAnchorRef,
                  type: "button",
                  className: "dsh-td-ws-more dsh-td-ws-group-action",
                  "aria-haspopup": "menu",
                  "aria-expanded": menuId === menuKey ? "true" : "false",
                  "aria-label": formatText("workspaceMoreActionsAria", { title: group.title }),
                  "data-td-workspace-more": wsId,
                  onClick: () => {
                    setMoveCanvasMenuId(null);
                    setMenuId(menuId === menuKey ? null : menuKey);
                  }
                },
                "⋯"
              )
            ) : null,
            menuKey && menuId === menuKey ? h(
              FloatingPopover,
              {
                open: true,
                anchorRef: wsAnchorRef,
                onClose: () => setMenuId((cur) => cur === menuKey ? null : cur),
                placement: "bottom-end",
                offset: 4,
                minWidth: 188,
                estimatedWidth: 200,
                estimatedHeight: 168,
                scrollBehavior: "close",
                role: "menu",
                className: "dsh-td-ws-menu",
                ariaLabel: formatText("workspaceActionsAria", { title: group.title }),
                onKeyDown: handleMenuKeyDown,
                "data-td-menu-root": "",
                "data-td-workspace-menu": wsId
              },
              menuItem("ws-new-canvas", tWorkbench2("newCanvas"), () => {
                closeAllMenus();
                void addCanvas(wsId);
              }),
              menuItem("ws-new-session", tWorkbench2("newSession"), () => {
                closeAllMenus();
                void createSessionInWorkspace(group.workspace);
              }),
              menuItem("ws-rename", tWorkbench2("actionRenameWorkspace"), () => {
                closeAllMenus();
                setWsRenaming({ workspaceId: wsId, title: group.workspace?.title ?? group.title, draft: group.title });
              }),
              h("hr", { key: "ws-sep", className: "dsh-td-ws-sep", "aria-hidden": "true" }),
              menuItem("ws-delete", tWorkbench2("workspaceRemoveMenu"), () => {
                closeAllMenus();
                setWsAskDelete({ workspaceId: wsId, title: group.title });
              }, false, { danger: true })
            ) : null
          ),
          group.expanded && (hasCanvasSubgroup || hasSessionSubgroup) ? h(
            "div",
            {
              className: "dsh-td-ws-group-body",
              role: "group",
              "data-td-workspace-body": group.key
            },
            hasCanvasSubgroup ? h(
              "div",
              { className: "dsh-td-ws-subgroup", "data-td-subgroup": "canvases" },
              group.canvases.length > 0 ? [
                h(
                  "div",
                  {
                    key: "cv-heading",
                    className: "dsh-td-ws-subgroup-label",
                    "data-td-subgroup-heading": "canvases"
                  },
                  tWorkbench2("canvases")
                ),
                ...group.visibleCanvases.map((project) => renderCanvas(project, false)),
                group.hiddenCanvasCount > 0 ? h(
                  "button",
                  {
                    key: "cv-more",
                    type: "button",
                    className: "dsh-td-ws-load-more",
                    "aria-expanded": "false",
                    "data-td-canvases-show-more": group.key,
                    onClick: () => setCanvasWatermarks((prev) => ({
                      ...prev,
                      [group.key]: group.hiddenCanvasCount <= TREE_WATERMARK_BASE ? Infinity : group.canvasWatermark + TREE_WATERMARK_BASE
                    }))
                  },
                  formatText("showMoreItemsTemplate", { count: group.hiddenCanvasCount })
                ) : group.canvasesCanCollapse ? h(
                  "button",
                  {
                    key: "cv-less",
                    type: "button",
                    className: "dsh-td-ws-load-more",
                    "aria-expanded": "true",
                    "data-td-canvases-show-less": group.key,
                    onClick: () => setCanvasWatermarks((prev) => {
                      const next = { ...prev };
                      delete next[group.key];
                      return next;
                    })
                  },
                  tWorkbench2("showLessItems")
                ) : null
              ] : null,
              group.archivedCanvases.length > 0 ? h(
                "div",
                { className: "dsh-td-ws-section" },
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-ws-section-toggle",
                    "aria-expanded": showArchivedCanvases ? "true" : "false",
                    "data-td-canvas-archived-toggle": group.key,
                    onClick: () => setShowArchivedCanvasesByGroup((prev) => ({
                      ...prev,
                      [group.key]: !prev[group.key]
                    }))
                  },
                  h("span", { className: "dsh-td-ws-section-chevron" }, h(SidebarIcon, { name: "chevron", size: 12 })),
                  formatText("archivedCanvasesCount", { count: group.archivedCanvases.length })
                )
              ) : null,
              showArchivedCanvases ? group.archivedCanvases.map((canvas) => renderCanvas(canvas, true)) : null
            ) : null,
            hasSessionSubgroup ? h(
              "div",
              { className: "dsh-td-ws-subgroup", "data-td-subgroup": "sessions" },
              group.sessions.length > 0 ? [
                h(
                  "div",
                  {
                    key: "sn-heading",
                    className: "dsh-td-ws-subgroup-label",
                    "data-td-subgroup-heading": "sessions"
                  },
                  tWorkbench2("sessions")
                ),
                ...group.visibleSessions.map((session) => renderSession(session, false)),
                group.hiddenSessionCount > 0 ? h(
                  "button",
                  {
                    key: "sn-more",
                    type: "button",
                    className: "dsh-td-ws-load-more",
                    "aria-expanded": "false",
                    "data-td-sessions-show-more": group.key,
                    onClick: () => setSessionWatermarks((prev) => ({
                      ...prev,
                      [group.key]: group.hiddenSessionCount <= TREE_WATERMARK_BASE ? Infinity : group.sessionWatermark + TREE_WATERMARK_BASE
                    }))
                  },
                  formatText("showMoreItemsTemplate", { count: group.hiddenSessionCount })
                ) : group.sessionsCanCollapse ? h(
                  "button",
                  {
                    key: "sn-less",
                    type: "button",
                    className: "dsh-td-ws-load-more",
                    "aria-expanded": "true",
                    "data-td-sessions-show-less": group.key,
                    onClick: () => setSessionWatermarks((prev) => {
                      const next = { ...prev };
                      delete next[group.key];
                      return next;
                    })
                  },
                  tWorkbench2("showLessItems")
                ) : null
              ] : null,
              group.archivedSessions.length > 0 ? h(
                "div",
                { className: "dsh-td-ws-section" },
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-td-ws-section-toggle",
                    "aria-expanded": showArchivedSessions ? "true" : "false",
                    "data-td-archived-toggle": group.key,
                    onClick: () => setShowArchivedSessionsByGroup((prev) => ({
                      ...prev,
                      [group.key]: !prev[group.key]
                    }))
                  },
                  h("span", { className: "dsh-td-ws-section-chevron" }, h(SidebarIcon, { name: "chevron", size: 12 })),
                  formatText("archivedSectionCount", { count: group.archivedSessions.length })
                )
              ) : null,
              showArchivedSessions ? group.archivedSessions.map((session) => renderSession(session, true)) : null
            ) : null
          ) : null
        );
      };
      const directoryFlowProps = {
        open: dirFlowOpen,
        busy: dirFlowBusy,
        onPicked: (path) => {
          void adoptWorkspacePath(path);
        },
        onCancel: () => setDirFlowOpen(false),
        onError: (message) => {
          setDirFlowOpen(false);
          setWsNote({ kind: "error", text: String(message || tWorkbench2("workspaceAddFailed").replace("{error}", "")) });
        }
      };
      const directoryFlowNode = hasDirectoryFlowSlot() ? typeof renderFactorySlot === "function" ? renderFactorySlot("directory.browser", directoryFlowProps, { fallback: null }) : renderSlot("sidebar.workspaces.directoryFlow", directoryFlowProps) : null;
      return h(
        "section",
        {
          className: "dsh-td-ws",
          "data-td-workspaces": "",
          "data-td-workbench-route": workbenchMode.route
        },
        h(
          "div",
          { className: "dsh-td-ws-head", "data-td-workspaces-header": "" },
          h("span", { className: "dsh-td-ws-title" }, tWorkbench2("workspaces")),
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-ws-add-btn",
              "data-td-workspace-add": "",
              "aria-label": tWorkbench2("addWorkspaceAria"),
              title: tWorkbench2("addWorkspace"),
              disabled: dirFlowBusy,
              onClick: () => {
                void handleAddWorkspace();
              }
            },
            h(SidebarIcon, { name: "plus", size: 13 }),
            h("span", null, tWorkbench2("addWorkspace"))
          )
        ),
        h(
          "div",
          { className: "dsh-td-ws-search-wrap" },
          h(SidebarIcon, { name: "search", size: 15 }),
          h("input", {
            ref: searchInputRef,
            id: "td-sidebar-search",
            className: "dsh-td-ws-search",
            type: "search",
            value: searchQuery,
            placeholder: tWorkbench2("search"),
            "aria-label": tWorkbench2("search"),
            "data-td-workspaces-search": "",
            onChange: (event) => setSearchQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Escape" && searchQuery !== "") {
                event.preventDefault?.();
                setSearchQuery("");
              }
            }
          }),
          searchQuery !== "" ? h(
            "button",
            {
              type: "button",
              className: "dsh-td-ws-search-clear",
              "data-td-search-clear": "",
              "aria-label": tWorkbench2("clearSearch"),
              title: tWorkbench2("clearSearch"),
              onClick: () => {
                setSearchQuery("");
                searchInputRef.current?.focus?.();
              }
            },
            h(SidebarIcon, { name: "close", size: 13 })
          ) : h("kbd", { className: "dsh-td-ws-search-kbd", "aria-hidden": "true" }, "⌘K")
        ),
        wsNote === null ? null : h(
          "div",
          {
            className: "dsh-td-ws-banner" + (wsNote.kind === "error" ? " is-error" : " is-ok"),
            role: wsNote.kind === "error" ? "alert" : "status",
            "data-td-workspace-note": ""
          },
          h("span", { className: "dsh-td-ws-banner-text" }, wsNote.text),
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-ws-banner-close",
              "aria-label": tWorkbench2("closeNotice"),
              onClick: () => setWsNote(null)
            },
            "×"
          )
        ),
        h(
          "div",
          { className: "dsh-td-ws-scroll" },
          sessionFilter !== "" ? (() => {
            const chipLabel = `${filterProject?.name ?? sessionFilter}${filterProject && lifecycleLabel(filterProject.lifecycle) ? ` · ${lifecycleLabel(filterProject.lifecycle)}` : ""}`;
            const chipText = formatText("filterChipCanvasOnly", { label: chipLabel });
            return h(
              "div",
              { className: "dsh-td-ws-filter-chip", "data-td-session-filter-chip": sessionFilter },
              h("span", { title: chipText }, chipText),
              h(
                "button",
                {
                  type: "button",
                  "data-td-session-filter-clear": "",
                  onClick: () => setSessionFilter("")
                },
                tWorkbench2("clearAction")
              )
            );
          })() : null,
          associations.status === "error" ? h(
            "div",
            { className: "dsh-td-ws-note is-error", role: "alert", "data-td-association-error": "" },
            formatText("associationsLoadFailed", { error: associations.error ?? tWorkbench2("canvasBridgeNotReady") }),
            h("button", { type: "button", onClick: () => setAssociationReload((value) => value + 1) }, tWorkbench2("reloadAction"))
          ) : null,
          sessionFilter && associations.status === "loading" ? h("div", { className: "dsh-td-ws-note", role: "status" }, tWorkbench2("associationsLoading")) : null,
          sessionFilter && associations.status === "ready" && scopedAssociations.length === 0 ? h("div", { className: "dsh-td-ws-empty", "data-td-associations-empty": "" }, tWorkbench2("associationsEmpty")) : null,
          sessionFilter && filterProject?.lifecycle === "deleted" ? h("div", { className: "dsh-td-ws-note" }, tWorkbench2("deletedCanvasSessionsRetained")) : null,
          unavailableAssociations.map((item) => h(
            "div",
            {
              key: item.sessionId,
              className: "dsh-td-ws-note",
              "data-td-association-unavailable": item.sessionId
            },
            renderAssociationSource(item),
            formatText("sessionUnavailableInHost", { id: item.sessionId }),
            h(
              "button",
              {
                type: "button",
                onClick: () => {
                  try {
                    openHostSession?.(item.sessionId);
                  } catch (error) {
                    setSessionError(describeError(error));
                  }
                }
              },
              tWorkbench2("openInHostSession")
            )
          )),
          canvasNote === null ? null : h(
            "div",
            {
              className: "dsh-td-ws-note" + (canvasNote.kind === "error" ? " is-error" : " is-toast"),
              role: canvasNote.kind === "error" ? "alert" : "status",
              "data-td-canvas-note": ""
            },
            canvasNote.text
          ),
          bridgeError === null ? null : h("div", { className: "dsh-td-ws-note is-error", role: "alert" }, bridgeError),
          sessionError === null ? null : h("div", { className: "dsh-td-ws-note is-error", role: "alert", "data-td-session-error": "" }, sessionError),
          h(
            "div",
            {
              className: "dsh-td-ws-tree",
              role: "tree",
              "aria-label": tWorkbench2("workspaceTreeAria"),
              "data-td-workspace-tree": ""
            },
            groups.length === 0 && needle === "" && sessionFilter === "" ? h("div", { className: "dsh-td-ws-empty", "data-td-workspaces-empty": "" }, tWorkbench2("noWorkspacesEmpty")) : groups.map((group) => renderWorkspaceGroup(group))
          ),
          needle !== "" && groups.length === 0 ? sessionFilter === "" || associations.status === "ready" ? content.status === "disabled" ? h("div", { className: "dsh-td-ws-empty", "data-td-no-match": "" }, tWorkbench2("noTitleMatch")) : content.status === "ready" && contentItems.length === 0 && !content.hasMore ? h("div", { className: "dsh-td-ws-empty", "data-td-no-match": "" }, tWorkbench2("noTitleOrContentMatch")) : null : null : null,
          renderContentHits()
        ),
        directoryFlowNode,
        archiveAsk === null ? null : h(BoundaryConfirmDialog, {
          open: true,
          titleId: "td-archive-dialog-title",
          bodyId: "td-archive-dialog-body",
          title: tWorkbench2("confirmArchiveSessionTitle"),
          body: formatText("confirmArchiveSessionBody", {
            title: archiveAsk.title,
            count: archiveAsk.activity.length
          }),
          items: archiveAsk.activity,
          confirmLabel: tWorkbench2("confirmArchiveSessionConfirm"),
          cancelLabel: tWorkbench2("confirmCancel"),
          confirmTone: "danger",
          confirmAttr: "data-td-archive-stop",
          cancelAttr: "data-td-archive-cancel",
          dialogAttr: "data-td-archive-dialog",
          dialogAttrValue: archiveAsk.id,
          returnFocusRef: getMenuAnchorRef(`sn:${archiveAsk.id}`),
          onConfirm: () => {
            void stopAndArchive();
          },
          onCancel: () => setArchiveAsk(null)
        }),
        wsAskDelete === null ? null : h(BoundaryConfirmDialog, {
          open: true,
          titleId: "td-ws-delete-dialog-title",
          bodyId: "td-ws-delete-dialog-body",
          title: tWorkbench2("confirmRemoveWorkspaceTitle"),
          body: formatText("confirmRemoveWorkspaceBody", { title: wsAskDelete.title }),
          confirmLabel: tWorkbench2("confirmRemoveWorkspaceConfirm"),
          cancelLabel: tWorkbench2("confirmCancel"),
          confirmTone: "danger",
          confirmAttr: "data-td-workspace-delete-confirm",
          cancelAttr: "data-td-workspace-delete-cancel",
          dialogAttr: "data-td-workspace-delete-dialog",
          dialogAttrValue: wsAskDelete.workspaceId,
          returnFocusRef: getMenuAnchorRef(`ws:${wsAskDelete.workspaceId}`),
          onConfirm: () => {
            void deleteWorkspace();
          },
          onCancel: () => setWsAskDelete(null)
        }),
        canvasAskDelete === null ? null : h(BoundaryConfirmDialog, {
          open: true,
          titleId: "td-canvas-delete-dialog-title",
          bodyId: "td-canvas-delete-dialog-body",
          title: tWorkbench2("confirmDeleteCanvasTitle"),
          body: formatText("confirmDeleteCanvasBody", { name: canvasAskDelete.name }),
          confirmLabel: tWorkbench2("confirmDeleteCanvasConfirm"),
          cancelLabel: tWorkbench2("confirmCancel"),
          confirmTone: "danger",
          confirmAttr: "data-td-canvas-delete-confirm",
          cancelAttr: "data-td-canvas-delete-cancel",
          dialogAttr: "data-td-canvas-delete-dialog",
          dialogAttrValue: canvasAskDelete.id,
          returnFocusRef: getMenuAnchorRef(`cv:${canvasAskDelete.id}`),
          onConfirm: () => {
            void deleteCanvas();
          },
          onCancel: () => setCanvasAskDelete(null)
        })
      );
    };
    const PhytoryWelcomeNotice = ({ complete, t }) => {
      const dialogRef = React.useRef(null);
      const titleRef = React.useRef(null);
      const finishedRef = React.useRef(false);
      const [state, setState] = React.useState({ status: "loading", acknowledged: false, error: null });
      const [saving, setSaving] = React.useState(false);
      const finish = React.useCallback(() => {
        if (finishedRef.current) return;
        finishedRef.current = true;
        if (typeof complete === "function") complete();
      }, [complete]);
      const getScope = React.useCallback(() => {
        const forms = (typeof ctx.get === "function" ? ctx.get("configForms") : null) ?? ctx.configForms;
        return typeof forms?.get === "function" ? forms.get(WELCOME_NOTICE_SETTINGS_NS) : null;
      }, []);
      React.useEffect(() => {
        const scope = getScope();
        if (!scope || typeof scope.getSnapshot !== "function") {
          finish();
          return void 0;
        }
        const derive = () => {
          const snap = scope.getSnapshot();
          if (snap?.status === "loading") {
            setState({ status: "loading", acknowledged: false, error: null });
          } else if (snap?.status === "ready") {
            const ack = snap.value?.[WELCOME_NOTICE_ACK_FIELD] === WELCOME_NOTICE_VERSION;
            setState({ status: "ready", acknowledged: ack, error: null });
          } else {
            setState({ status: "error", acknowledged: false, error: "unavailable" });
          }
        };
        const unsub = typeof scope.subscribe === "function" ? scope.subscribe(derive) : void 0;
        derive();
        return () => {
          if (typeof unsub === "function") unsub();
        };
      }, [getScope, finish]);
      React.useEffect(() => {
        if (state.acknowledged) finish();
      }, [state.acknowledged, finish]);
      const visible = state.status !== "loading" && !state.acknowledged;
      React.useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return void 0;
        if (visible) {
          if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
          titleRef.current?.focus?.();
        } else if (dialog.open && typeof dialog.close === "function") {
          dialog.close();
        }
        return () => {
          if (dialog.open && typeof dialog.close === "function") dialog.close();
        };
      }, [visible]);
      if (!visible) return null;
      const acknowledge = async () => {
        if (saving) return;
        const scope = getScope();
        if (!scope || typeof scope.set !== "function") {
          finish();
          return;
        }
        setSaving(true);
        setState((prev) => ({ ...prev, error: null }));
        try {
          await scope.set(WELCOME_NOTICE_ACK_FIELD, WELCOME_NOTICE_VERSION);
          const snap = scope.getSnapshot?.();
          if (snap?.status === "ready" && snap.value?.[WELCOME_NOTICE_ACK_FIELD] === WELCOME_NOTICE_VERSION) {
            setState({ status: "ready", acknowledged: true, error: null });
            finish();
          } else {
            setState((prev) => ({ ...prev, status: "error", error: "persist-failed" }));
          }
        } catch {
          setState((prev) => ({ ...prev, status: "error", error: "persist-failed" }));
        } finally {
          setSaving(false);
        }
      };
      const translate = typeof t === "function" ? t : tWorkbench2;
      const paragraphs = String(translate("welcomeBody")).split("\n\n");
      return h(
        "dialog",
        {
          ref: dialogRef,
          className: "dsh-td-welcome-dialog",
          "data-phytory-welcome-notice": "",
          "aria-labelledby": "phytory-welcome-notice-title",
          onCancel: (event) => {
            event.preventDefault();
          }
        },
        h(
          "div",
          { className: "dsh-td-welcome-head" },
          h(BrandMark, { size: 34 }),
          h(
            "h2",
            {
              id: "phytory-welcome-notice-title",
              ref: titleRef,
              className: "dsh-td-welcome-title",
              tabIndex: -1
            },
            translate("welcomeTitle")
          )
        ),
        h(
          "div",
          { className: "dsh-td-welcome-copy" },
          paragraphs.map((paragraph, idx) => h("p", { key: idx }, paragraph))
        ),
        state.error ? h("p", { className: "dsh-td-welcome-error", role: "alert" }, translate("welcomeError")) : null,
        h(
          "div",
          { className: "dsh-td-welcome-actions" },
          h(
            "button",
            {
              type: "button",
              className: "dsh-td-welcome-primary",
              disabled: saving,
              "data-phytory-welcome-continue": "",
              onClick: () => {
                void acknowledge();
              }
            },
            translate("welcomeContinue")
          )
        )
      );
    };
    return {
      SidebarIcon,
      WorkbenchIcon,
      BrandMark,
      BrandName,
      NativeWorkbenchPage,
      CanvasSidebar,
      WorkbenchWorkspaces,
      PhytoryWelcomeNotice,
      openCanvasWorkbench,
      openSessionWorkbench,
      createNewSessionInScope
    };
  }

  // dsh/client-src/entry.mjs
  var DSH_THOUGHTDAG_INJECT = Object.freeze([
    "sessions",
    "uiSession",
    "uiWorkspace",
    "workspaces",
    "slots",
    "locale",
    "layout",
    "remote",
    "remote.session"
  ]);
  var HOST_SHELL_CSS_ID = "dsh-thoughtdag/client.css";
  function injectHostShellCss(doc, cssText) {
    if (!doc || !doc.head || typeof doc.head.querySelector !== "function") return null;
    let styleEl = doc.head.querySelector(`style[data-plugin-css="${HOST_SHELL_CSS_ID}"]`);
    if (!styleEl) {
      if (typeof doc.createElement !== "function") return null;
      styleEl = doc.createElement("style");
      styleEl.setAttribute("data-plugin", "dsh-thoughtdag");
      styleEl.setAttribute("data-plugin-css", HOST_SHELL_CSS_ID);
      doc.head.append?.(styleEl);
    }
    styleEl.textContent = cssText;
    return styleEl;
  }
  function createDshThoughtDagPlugin(requireFn, runtime = {}) {
    const pluginExports = {};
    let React = null;
    try {
      React = requireFn("react");
    } catch {
      React = null;
    }
    let ReactDOM = runtime.ReactDOM ?? null;
    if (!ReactDOM) {
      try {
        ReactDOM = requireFn("react-dom");
      } catch {
        ReactDOM = null;
      }
    }
    pluginExports.inject = [...DSH_THOUGHTDAG_INJECT];
    pluginExports.apply = (ctx) => {
      const win = runtime.win ?? globalThis.window ?? globalThis;
      const doc = runtime.doc ?? globalThis.document ?? null;
      const storage = runtime.storage ?? globalThis.localStorage ?? null;
      const loc = runtime.loc ?? globalThis.location ?? { search: "", protocol: "", origin: "" };
      const navigatorObj = runtime.navigatorObj ?? globalThis.navigator ?? null;
      const fetchImpl = runtime.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
      const CustomEventCtor = runtime.CustomEventCtor ?? (typeof CustomEvent === "function" ? CustomEvent : null);
      const AbortControllerCtor = runtime.AbortControllerCtor ?? (typeof AbortController === "function" ? AbortController : null);
      const requestAnimationFrameFn = runtime.requestAnimationFrameFn ?? (typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null);
      const cssEscape = runtime.cssEscape ?? (typeof globalThis.CSS?.escape === "function" ? globalThis.CSS.escape.bind(globalThis.CSS) : null);
      const ElementCtor = runtime.ElementCtor ?? (typeof globalThis.Element === "function" ? globalThis.Element : null);
      const transport = runtime.transport ?? globalThis.__DSH_TRANSPORT__ ?? null;
      const cssText = typeof runtime.cssText === "string" ? runtime.cssText : "";
      const isDesktop = typeof runtime.isDesktop === "function" ? runtime.isDesktop : () => Boolean(globalThis.phytoryDesktop || loc && loc.protocol === "phytory-app:");
      const hasDshDesktop = typeof runtime.hasDshDesktop === "boolean" ? runtime.hasDshDesktop : "dshDesktop" in globalThis;
      const setTimer = (fn, ms) => typeof win?.setTimeout === "function" ? win.setTimeout(fn, ms) : setTimeout(fn, ms);
      const clearTimer = (id) => typeof win?.clearTimeout === "function" ? win.clearTimeout(id) : clearTimeout(id);
      const workbenchDevOrigin = resolveWorkbenchDevOrigin({ storage, transport });
      const WORKBENCH_ENTRY = workbenchDevOrigin ? workbenchDevOrigin + "/src/main.tsx" : "/thoughtdag/workbench.mjs";
      try {
        if (!win.__workbenchPerf) win.__workbenchPerf = { loadStart: performance.now() };
      } catch {
      }
      if (!(React && ctx.slots && ctx.layout && ctx.locale && typeof ctx.effect === "function")) {
        console.warn("[dsh-thoughtdag] native workbench needs the main and sidebar.panellist slots; no workbench on this host");
        return pluginExports;
      }
      const h = React.createElement;
      injectHostShellCss(doc, cssText);
      let workbenchLoad = null;
      const loadWorkbench = () => {
        if (workbenchLoad === null) {
          if (typeof runtime.importWorkbench === "function") {
            workbenchLoad = Promise.resolve().then(() => runtime.importWorkbench(WORKBENCH_ENTRY));
          } else {
            workbenchLoad = (async () => {
              if (workbenchDevOrigin) {
                console.info("[dsh-thoughtdag] workbench dev entry:", WORKBENCH_ENTRY);
                if (typeof win.$RefreshReg$ !== "function") {
                  try {
                    const refresh = await import(workbenchDevOrigin + "/@react-refresh");
                    if (typeof refresh.injectIntoGlobalHook === "function") refresh.injectIntoGlobalHook(win);
                    win.$RefreshReg$ = () => {
                    };
                    win.$RefreshSig$ = () => (type) => type;
                  } catch (error) {
                    console.warn("[dsh-thoughtdag] workbench HMR preamble failed:", error);
                  }
                }
              }
              return import(WORKBENCH_ENTRY);
            })();
          }
        }
        return workbenchLoad;
      };
      void loadWorkbench().catch(() => {
      });
      const bridgeReady = loadWorkbench().then((module) => module?.sidebarBridge ?? null).catch((error) => {
        console.warn("[dsh-thoughtdag] sidebar bridge unavailable:", error);
        return null;
      });
      const hasCordisInject = typeof ctx.inject === "function";
      const remoteSessionSvc = ctx.remote?.session ?? null;
      let remoteModelsSvc = hasCordisInject ? null : ctx.remote?.models ?? null;
      let uiSessionStatusSvc = null;
      let remotePresetsSvc = null;
      let remoteSkillsSvc = null;
      let remoteFileRefsSvc = null;
      let remoteWorkspaceSvc = hasCordisInject ? null : ctx.remote?.workspace ?? null;
      let remoteSettingsSvc = hasCordisInject ? null : ctx.remote?.settings ?? null;
      let remoteCredentialsSvc = hasCordisInject ? null : ctx.remote?.credentials ?? null;
      let remoteLlmSvc = hasCordisInject ? null : ctx.remote?.llm ?? null;
      let remoteAccountSvc = hasCordisInject ? null : ctx.remote?.account ?? null;
      let remoteCuaAccessSvc = hasCordisInject ? null : ctx.remote?.cuaAccess ?? null;
      let fileUploadSvc = hasCordisInject ? null : ctx.fileUpload ?? null;
      let onRemoteConnectionServicesChanged = null;
      let onRemoteAccountServiceReady = null;
      let onSessionStatusChanged = null;
      let onCuaAccessChanged = null;
      if (hasCordisInject) {
        try {
          ctx.inject(["remote", "remote.models"], (rCtx) => {
            let svc = null;
            try {
              svc = rCtx.remote?.models ?? null;
            } catch {
              svc = null;
            }
            if (!svc && typeof rCtx.get === "function") {
              try {
                svc = rCtx.get("remote.models") ?? null;
              } catch {
                svc = null;
              }
            }
            remoteModelsSvc = svc;
            onRemoteConnectionServicesChanged?.();
            if (typeof rCtx.effect === "function") {
              rCtx.effect(() => () => {
                if (remoteModelsSvc === svc) {
                  remoteModelsSvc = null;
                  onRemoteConnectionServicesChanged?.();
                }
              }, "dsh-thoughtdag: remote.models");
            }
          });
        } catch {
        }
        try {
          ctx.inject(["uiSession", "uiSession.sessionStatus"], (sCtx) => {
            let svc = null;
            try {
              svc = sCtx.uiSession?.sessionStatus ?? null;
            } catch {
              svc = null;
            }
            if (!svc && typeof sCtx.get === "function") {
              try {
                svc = sCtx.get("uiSession.sessionStatus") ?? null;
              } catch {
                svc = null;
              }
            }
            uiSessionStatusSvc = svc;
            onSessionStatusChanged?.();
            if (typeof sCtx.effect === "function") {
              sCtx.effect(() => () => {
                if (uiSessionStatusSvc === svc) {
                  uiSessionStatusSvc = null;
                  onSessionStatusChanged?.();
                }
              }, "dsh-thoughtdag: uiSession.sessionStatus");
            }
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.agentPresets"], (rCtx) => {
            remotePresetsSvc = rCtx.remote?.agentPresets ?? null;
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.skills"], (rCtx) => {
            remoteSkillsSvc = rCtx.remote?.skills ?? null;
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.fileReferences"], (rCtx) => {
            remoteFileRefsSvc = rCtx.remote?.fileReferences ?? null;
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.workspace"], (rCtx) => {
            remoteWorkspaceSvc = rCtx.remote?.workspace ?? null;
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.settings"], (rCtx) => {
            remoteSettingsSvc = rCtx.remote?.settings ?? null;
            onRemoteConnectionServicesChanged?.();
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.credentials"], (rCtx) => {
            remoteCredentialsSvc = rCtx.remote?.credentials ?? null;
            onRemoteConnectionServicesChanged?.();
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.llm"], (rCtx) => {
            remoteLlmSvc = rCtx.remote?.llm ?? null;
            onRemoteConnectionServicesChanged?.();
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.account"], (rCtx) => {
            remoteAccountSvc = rCtx.remote?.account ?? null;
            onRemoteAccountServiceReady?.();
          });
        } catch {
        }
        try {
          ctx.inject(["remote", "remote.cuaAccess"], (rCtx) => {
            let svc = null;
            try {
              svc = rCtx.remote?.cuaAccess ?? null;
            } catch {
              svc = null;
            }
            if (!svc && typeof rCtx.get === "function") {
              try {
                svc = rCtx.get("remote.cuaAccess") ?? null;
              } catch {
                svc = null;
              }
            }
            remoteCuaAccessSvc = svc;
            onCuaAccessChanged?.();
            if (typeof rCtx.effect === "function") {
              rCtx.effect(() => () => {
                if (remoteCuaAccessSvc === svc) {
                  remoteCuaAccessSvc = null;
                  onCuaAccessChanged?.();
                }
              }, "dsh-thoughtdag: remote.cuaAccess");
            }
          });
        } catch {
        }
        try {
          ctx.inject(["fileUpload"], (fCtx) => {
            let svc = null;
            try {
              svc = fCtx.fileUpload ?? null;
            } catch {
              svc = null;
            }
            if (!svc && typeof fCtx.get === "function") {
              try {
                svc = fCtx.get("fileUpload") ?? null;
              } catch {
                svc = null;
              }
            }
            fileUploadSvc = svc;
            if (typeof fCtx.effect === "function") {
              fCtx.effect(() => () => {
                if (fileUploadSvc === svc) fileUploadSvc = null;
              }, "dsh-thoughtdag: fileUpload");
            }
          });
        } catch {
        }
      }
      ctx.effect(() => ctx.locale.register(WB_NS, WORKBENCH_LOCALE_DICTS), "dsh-thoughtdag: workbench dictionaries");
      const tWorkbench2 = ctx.locale.bind(WB_NS);
      const hostBridge = createHostBridge({
        sessions: ctx.sessions,
        uiSession: ctx.uiSession,
        uiWorkspace: ctx.uiWorkspace,
        workspaces: ctx.workspaces,
        layout: ctx.layout,
        locale: ctx.locale,
        onLocaleChange: typeof ctx.on === "function" ? (listener) => ctx.on("locale/change", listener) : null,
        getRemoteSession: () => remoteSessionSvc,
        getRemoteModels: () => remoteModelsSvc,
        getSessionStatus: () => uiSessionStatusSvc,
        getRemotePresets: () => remotePresetsSvc,
        getRemoteSkills: () => remoteSkillsSvc,
        getRemoteFileRefs: () => remoteFileRefsSvc,
        getRemoteWorkspace: () => remoteWorkspaceSvc,
        getRemoteCuaAccess: () => remoteCuaAccessSvc,
        getFileUpload: () => fileUploadSvc,
        fetchImpl,
        tWorkbench: tWorkbench2,
        workbenchPanelId: WORKBENCH_PANEL_ID
      });
      onSessionStatusChanged = () => {
        hostBridge.syncSessionStatus();
      };
      onCuaAccessChanged = () => {
        hostBridge.syncCuaAccess?.();
      };
      ctx.effect(() => {
        let storedLocale = null;
        try {
          storedLocale = normalizeHostWorkbenchLocale(storage?.getItem?.(PHYTORY_LOCALE_KEY));
        } catch {
          storedLocale = null;
        }
        if (storedLocale) {
          hostBridge.setLocale(storedLocale);
        }
        return hostBridge.subscribeLocale((nextLocale) => {
          try {
            storage?.setItem?.(PHYTORY_LOCALE_KEY, nextLocale);
          } catch {
          }
        });
      }, "dsh-thoughtdag: locale synchronization");
      const getColorScheme = () => {
        try {
          const themeSvc = (typeof ctx.get === "function" ? ctx.get("theme") : null) ?? ctx.theme;
          const scheme = typeof themeSvc?.getTheme === "function" ? themeSvc.getTheme()?.active?.colorScheme : "light";
          return scheme === "dark" ? "dark" : "light";
        } catch {
          return "light";
        }
      };
      const emitModelConnectionChanged = () => {
        try {
          if (typeof win?.dispatchEvent === "function" && typeof CustomEventCtor === "function") {
            win.dispatchEvent(new CustomEventCtor("phytory-model-connection-changed"));
          }
        } catch {
        }
      };
      const modelConnection = createModelConnectionController({
        getRemoteSettings: () => remoteSettingsSvc,
        getRemoteCredentials: () => remoteCredentialsSvc,
        getRemoteLlm: () => remoteLlmSvc,
        getRemoteAccount: () => remoteAccountSvc,
        getRemoteModels: () => remoteModelsSvc,
        getRemoteSession: () => remoteSessionSvc,
        openRemoteStream: (spec) => {
          try {
            return typeof ctx.remote?.$stream === "function" ? ctx.remote.$stream(spec) : null;
          } catch {
            return null;
          }
        },
        getModelCatalog: () => hostBridge.canvasExecution.getModelCatalog(),
        getActiveLocale: () => (typeof ctx.locale?.getSnapshot === "function" ? ctx.locale.getSnapshot()?.active : null) || "zh-CN",
        getColorScheme,
        isDesktop,
        resolveCallbackOrigin: () => resolveAccountCallbackOrigin({
          streamBaseUrl: transport?.streamBaseUrl ?? globalThis.__DSH_TRANSPORT__?.streamBaseUrl,
          locationOrigin: loc?.origin
        }),
        openExternalWindow: (url, target, features) => win?.open?.(url, target, features) ?? null,
        emitChanged: emitModelConnectionChanged
      });
      hostBridge.bindModelConnection({
        openModal: (options) => modelConnection.openModal(options),
        getSummary: () => modelConnection.getSummary()
      });
      onRemoteConnectionServicesChanged = () => {
        void modelConnection.refresh();
      };
      onRemoteAccountServiceReady = () => {
        modelConnection.startAccountStream();
        void modelConnection.refresh();
      };
      try {
        win.__dshThoughtDagHost = hostBridge.hostApi;
      } catch {
      }
      const { FloatingPopover } = createFloatingPopover({
        React,
        ReactDOM,
        doc,
        win,
        requestAnimationFrameFn
      });
      const shellComponents = createSidebarShellComponents({
        React,
        ctx,
        hostBridge,
        loadWorkbench,
        bridgeReady,
        tWorkbench: tWorkbench2,
        FloatingPopover,
        workbenchPanelId: WORKBENCH_PANEL_ID,
        workbenchDevOrigin,
        env: {
          win,
          doc,
          storage,
          fetchImpl,
          CustomEventCtor,
          AbortControllerCtor,
          requestAnimationFrameFn,
          cssEscape,
          ElementCtor
        }
      });
      const {
        WorkbenchIcon,
        BrandMark,
        BrandName,
        NativeWorkbenchPage,
        CanvasSidebar,
        WorkbenchWorkspaces,
        PhytoryWelcomeNotice
      } = shellComponents;
      const {
        PhytoryModelConnectionLauncher,
        PhytoryModelConnectionOnboarding
      } = createModelConnectionComponents({
        React,
        controller: modelConnection,
        BrandMark,
        FloatingPopover,
        tWorkbench: tWorkbench2,
        env: {
          win,
          doc,
          navigatorObj,
          requestAnimationFrameFn,
          getColorScheme,
          openExternalWindow: (url, target, features) => win?.open?.(url, target, features) ?? null,
          bindHostSettings: (fn) => hostBridge.bindHostSettings(fn)
        }
      });
      ctx.effect(() => {
        let active = true;
        const restore = [];
        if (doc) {
          const prevTitle = doc.title;
          if (!prevTitle || /^\s*DeepSeek Harness\s*$/i.test(prevTitle)) {
            doc.title = BRAND_DOC_TITLE;
            restore.push(() => {
              if (doc.title === BRAND_DOC_TITLE) doc.title = prevTitle;
            });
          }
        }
        loadWorkbench().then(({ BRAND }) => {
          if (!active || !BRAND) return;
          if (doc && (!doc.title || /^\s*DeepSeek Harness\s*$/i.test(doc.title))) {
            doc.title = BRAND.displayName;
          }
          for (const icon of doc?.head?.querySelectorAll?.('link[rel="icon"]') ?? []) {
            const href = icon.getAttribute("href");
            const type = icon.getAttribute("type");
            icon.setAttribute("href", BRAND.assets.mark);
            icon.setAttribute("type", "image/png");
            restore.push(() => {
              if (icon.getAttribute("href") !== BRAND.assets.mark) return;
              if (href === null) icon.removeAttribute("href");
              else icon.setAttribute("href", href);
              if (type === null) icon.removeAttribute("type");
              else icon.setAttribute("type", type);
            });
          }
        }).catch(() => {
        });
        return () => {
          active = false;
          restore.forEach((dispose) => dispose());
        };
      });
      ctx.effect(() => {
        let alive = true;
        let dispose = null;
        void loadWorkbench().then((module) => {
          if (!alive || typeof module?.startDesktopMenuController !== "function") return;
          dispose = module.startDesktopMenuController({
            openWorkbench: () => hostBridge.hostApi.openWorkbench?.(),
            isWorkbenchPanelActive: () => hostBridge.isWorkbenchPanelActive(),
            toggleSidebar: () => ctx.layout?.toggleSidebar?.(),
            createSessionInScope: async ({ workspaceId } = {}) => shellComponents.createNewSessionInScope({
              workspaceId,
              bridge: module.sidebarBridge ?? null
            })
          });
        }).catch(() => {
        });
        return () => {
          alive = false;
          try {
            dispose?.();
          } catch {
          }
        };
      }, "dsh-thoughtdag: desktop menu command bridge");
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main",
        key: WORKBENCH_PANEL_ID,
        locale: WB_NS,
        inject: () => ({})
      }, NativeWorkbenchPage));
      let registered = false;
      ctx.slots.inject("sidebar.panellist", () => {
        const dispose = ctx.slots.register({
          name: "sidebar.panellist",
          id: WORKBENCH_PANEL_ID,
          order: 29,
          locale: WB_NS,
          label: () => tWorkbench2("panel")
        }, WorkbenchIcon);
        registered = true;
        return dispose;
      });
      ctx.slots.inject("sidebar.workspaces", () => {
        try {
          return ctx.slots.register({
            name: "sidebar.workspaces",
            priority: -100,
            locale: WB_NS,
            inject: () => ({
              projects: { ready: () => bridgeReady },
              openSession: hostBridge.openSession,
              currentSession: hostBridge.currentSession
            })
          }, WorkbenchWorkspaces);
        } catch (error) {
          console.error("[dsh-thoughtdag] sidebar.workspaces shadow failed; keeping the host browser:", error);
          return () => {
          };
        }
      });
      const noopSectionScroller = () => ({ ref: () => {
      }, scrollToTop: () => {
      } });
      ctx.slots.inject("sidebar", () => ctx.slots.register({
        name: "sidebar",
        locale: WB_NS,
        children: {
          "sidebar.brand.mark": { kind: "single", scope: "root" },
          "sidebar.brand.name": { kind: "single", scope: "root" },
          "sidebar.toggle.badge": { kind: "single", scope: "root" },
          "sidebar.panellist": { kind: "list", scope: "root" },
          "sidebar.workspaces": {
            kind: "single",
            scope: "root",
            inject: {
              hooks: {
                sectionScroller: (_standard, hookContext) => hookContext?.useSectionScroller ?? noopSectionScroller
              }
            }
          },
          "sidebar.settings": { kind: "single", scope: "root" },
          "sidebar.footer.action": { kind: "list", scope: "root" }
        }
      }, CanvasSidebar));
      ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.register({
        name: "sidebar.brand.mark",
        priority: -100
      }, ({ size, omitTitle }) => h(BrandMark, { size, omitTitle })));
      ctx.slots.inject("sidebar.brand.name", () => ctx.slots.register({
        name: "sidebar.brand.name",
        priority: -100
      }, BrandName));
      ctx.slots.inject("conversation.hero.brand.mark", () => ctx.slots.register({
        name: "conversation.hero.brand.mark",
        priority: -100
      }, ({ size = 44 } = {}) => h(BrandMark, { size })));
      ctx.effect(() => {
        try {
          rebrandUpstreamLocaleDicts(ctx.locale);
        } catch {
        }
        const timer = setTimer(() => {
          try {
            rebrandUpstreamLocaleDicts(ctx.locale);
          } catch {
          }
        }, 600);
        return () => {
          clearTimer(timer);
        };
      }, "dsh-thoughtdag: rebrand upstream locale copy");
      if (!hasDshDesktop) {
        ctx.slots.inject("settings.onboarding", () => ctx.slots.register({
          name: "settings.onboarding",
          id: "welcome-notice",
          order: -100,
          priority: -100,
          locale: WB_NS
        }, PhytoryWelcomeNotice));
      }
      ctx.effect(() => {
        if (remoteAccountSvc) modelConnection.startAccountStream();
        void modelConnection.refresh();
        const disposers = [];
        let remoteEventBus = null;
        try {
          if (typeof ctx.remote?.$on === "function") remoteEventBus = ctx.remote;
        } catch {
        }
        if (remoteEventBus) {
          for (const evt of ["settings/document-updated", "credentials/reference-updated", "llm/adapters-updated"]) {
            try {
              const off = remoteEventBus.$on(evt, () => {
                void modelConnection.refresh();
                emitModelConnectionChanged();
              });
              if (typeof off === "function") disposers.push(off);
            } catch {
            }
          }
        }
        return () => {
          for (const off of disposers) {
            try {
              off();
            } catch {
            }
          }
          modelConnection.dispose();
        };
      }, "dsh-thoughtdag: model connection lifecycle");
      ctx.slots.inject("settings.launcher", () => ctx.slots.register({
        name: "settings.launcher",
        priority: -100,
        locale: WB_NS
      }, PhytoryModelConnectionLauncher));
      ctx.slots.inject("settings.onboarding", () => ctx.slots.register({
        name: "settings.onboarding",
        id: "deepseek-official",
        order: 0,
        priority: -100,
        locale: WB_NS
      }, PhytoryModelConnectionOnboarding));
      if (new URLSearchParams(loc?.search ?? "").get("tdPanel") !== "off" && typeof ctx.layout.selectPanel === "function") {
        let tries = 0;
        const openDefault = () => {
          try {
            ctx.layout.selectPanel(WORKBENCH_PANEL_ID);
          } catch {
            if (tries++ < 20) setTimer(openDefault, 50);
          }
        };
        setTimer(openDefault, 0);
      }
      setTimer(() => {
        if (!registered) console.warn("[dsh-thoughtdag] native workbench did not reach the sidebar panel list");
      }, 2500);
    };
    return pluginExports;
  }
  function registerDshThoughtDagClient(win = globalThis.window, runtime = {}) {
    win.__ModuleLoader__.load({
      id: "dsh-thoughtdag",
      factory: (requireFn) => createDshThoughtDagPlugin(requireFn, { ...runtime, win })
    });
  }

  // dsh/client-src/dsh-thoughtdag-bundle-entry.mjs
  registerDshThoughtDagClient(globalThis.window, { cssText: client_default });
})();
