/**
 * Zero-dependency offline classic Isolated-Panel Client Bridge for Phytory
 * Domain Packs (ADR-0022 / ADR-0023 / ADR-0024).
 *
 * Dual-loadable:
 *   - Browser sandboxed iframe (`<iframe sandbox="allow-scripts">`): loaded via
 *     `<script defer src="./phytory-panel-bridge.js"></script>`, attaching
 *     `globalThis.PhytoryPanelBridge` (and `window.PhytoryPanelBridge`).
 *   - Node ESM tests & tooling: imported via `panel-client-bridge.mjs` using an
 *     injectable `{ targetWindow, parentWindow, document, fetchFn }` adapter.
 */
(function (rootScope) {
  'use strict';

  var WORKBENCH_THEMES = Object.freeze([
    'archival-light',
    'precision-dark',
    'command-dark',
  ]);
  var DEFAULT_WORKBENCH_THEME = 'archival-light';
  var VALID_THEME_SET = new Set(WORKBENCH_THEMES);

  var ISOLATED_PANEL_RETURN_EVENTS = Object.freeze([
    'phytory:stage-select',
    'phytory:stage-cite',
    'phytory:stage-send-canvas',
    'phytory:stage-presentation',
    'phytory:stage-export-image',
  ]);

  var CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
  var SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
  var ALLOWED_BASE_URL_RE = /^(?:https?|phytory-app):\/\/[^/\s?#]+(?:\/[^\s?#]*)?$/i;
  var ALLOWED_ORIGIN_RE = /^(?:https?|phytory-app):\/\/[^/\s?#]+$/i;
  var SLOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var EXPORT_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.png$/;
  var EXPORT_PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]{16,}$/;
  var FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  var NON_TEXT_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image']);
  var LEDGER_SUBDIRS = new Set(['human-records', 'human-decisions']);

  function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    var proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) return true;
    return Object.getPrototypeOf(proto) === null && Object.prototype.toString.call(value) === '[object Object]';
  }

  function hasUnsafeProtoKeys(value, depth, counter) {
    var d = depth || 0;
    var c = counter || { count: 0 };
    if (d > 12 || c.count > 2000) return true;
    if (value === null || typeof value !== 'object') return false;
    c.count += 1;
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i += 1) {
        if (hasUnsafeProtoKeys(value[i], d + 1, c)) return true;
      }
      return false;
    }
    var keys = Object.keys(value);
    for (var k = 0; k < keys.length; k += 1) {
      var key = keys[k];
      if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
      if (hasUnsafeProtoKeys(value[key], d + 1, c)) return true;
    }
    return false;
  }

  function normalizeWorkbenchTheme(raw, fallback) {
    var fb = fallback === undefined ? null : fallback;
    if (typeof raw !== 'string') return fb;
    var clean = raw.trim();
    return VALID_THEME_SET.has(clean) ? clean : fb;
  }

  function normalizeOrigin(raw) {
    if (typeof raw !== 'string') return null;
    var trimmed = raw.trim();
    if (!trimmed || trimmed === 'null') return null;
    if (CONTROL_CHAR_RE.test(trimmed)) return null;
    if (!ALLOWED_ORIGIN_RE.test(trimmed)) return null;
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol === 'phytory-app:' || parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return (parsed.protocol + '//' + parsed.host).toLowerCase();
      }
    } catch (_err) {
      return null;
    }
    return null;
  }

  function isAllowedHostOriginValue(rawOrigin) {
    if (rawOrigin === undefined || rawOrigin === null || rawOrigin === '' || rawOrigin === 'null') {
      return true;
    }
    return normalizeOrigin(rawOrigin) !== null;
  }

  function decodeSegmentThoroughly(seg) {
    var current = seg;
    for (var pass = 0; pass < 3; pass += 1) {
      var next;
      try {
        next = decodeURIComponent(current);
      } catch (_err) {
        return null;
      }
      if (next === current) return next;
      current = next;
    }
    return current;
  }

  function isSafeAssetBase(raw) {
    if (typeof raw !== 'string') return false;
    var trimmed = raw.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false;
    if (trimmed.indexOf('\\') >= 0 || trimmed.indexOf('?') >= 0 || trimmed.indexOf('#') >= 0) return false;
    if (trimmed.indexOf('//') === 0) return false;

    var pathPart = '';
    if (trimmed.charAt(0) === '/') {
      pathPart = trimmed;
    } else if (ALLOWED_BASE_URL_RE.test(trimmed)) {
      var schemeEnd = trimmed.indexOf('://') + 3;
      var slashIdx = trimmed.indexOf('/', schemeEnd);
      pathPart = slashIdx >= 0 ? trimmed.slice(slashIdx) : '/';
    } else {
      return false;
    }

    var segments = pathPart.split('/');
    for (var i = 0; i < segments.length; i += 1) {
      var seg = segments[i];
      if (!seg) continue;
      var decoded = decodeSegmentThoroughly(seg);
      if (
        decoded === null ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.indexOf('/') >= 0 ||
        decoded.indexOf('\\') >= 0 ||
        CONTROL_CHAR_RE.test(decoded)
      ) {
        return false;
      }
    }
    return true;
  }

  function cleanSingleBase(primary, legacy) {
    if (isSafeAssetBase(primary)) return primary.trim();
    if (isSafeAssetBase(legacy)) return legacy.trim();
    return null;
  }

  function normalizeAssetBases(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var panel = cleanSingleBase(raw.panel, raw.panelBase);
    var datasets = cleanSingleBase(raw.datasets, raw.datasetsBase);
    var workspace = cleanSingleBase(raw.workspace, raw.workspaceBase);
    if (!panel && !datasets && !workspace) return null;
    return {
      panel: panel,
      datasets: datasets,
      workspace: workspace,
    };
  }

  function parseSafeRelativeAssetSegments(relPath, options) {
    if (typeof relPath !== 'string') return null;
    var trimmed = relPath.trim();
    if (!trimmed) return null;
    if (CONTROL_CHAR_RE.test(trimmed)) return null;
    if (trimmed.charAt(0) === '/' || trimmed.charAt(0) === '\\') return null;
    if (trimmed.indexOf('\\') >= 0 || trimmed.indexOf('?') >= 0 || trimmed.indexOf('#') >= 0) return null;
    if (SCHEME_PREFIX_RE.test(trimmed)) return null;

    var rawSegments = trimmed.split('/');
    var decodedSegments = [];
    var forbidHidden = Boolean(options && options.forbidHiddenSegments);

    for (var i = 0; i < rawSegments.length; i += 1) {
      var seg = rawSegments[i];
      if (!seg) return null;
      var decoded = decodeSegmentThoroughly(seg);
      if (
        decoded === null ||
        !decoded ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.indexOf('/') >= 0 ||
        decoded.indexOf('\\') >= 0 ||
        CONTROL_CHAR_RE.test(decoded)
      ) {
        return null;
      }
      if (forbidHidden && decoded.charAt(0) === '.') {
        return null;
      }
      decodedSegments.push(decoded);
    }

    if (options && options.forbidLedgerPaths) {
      if (
        decodedSegments.length >= 2 &&
        decodedSegments[0].toLowerCase() === '.phytory' &&
        LEDGER_SUBDIRS.has(decodedSegments[1].toLowerCase())
      ) {
        return null;
      }
    }

    return {
      trimmed: trimmed,
      rawSegments: rawSegments,
      decodedSegments: decodedSegments,
    };
  }

  function isSafeRelativeAssetPath(relPath, options) {
    return parseSafeRelativeAssetSegments(relPath, options) !== null;
  }

  function resolveConfinedAssetUrl(base, relPath, options) {
    if (!isSafeAssetBase(base)) return null;
    var parsedRel = parseSafeRelativeAssetSegments(relPath, options);
    if (!parsedRel) return null;

    var cleanBase = base.trim().replace(/\/+$/, '');
    var combined = cleanBase + '/' + parsedRel.trimmed;

    var opts = options && typeof options === 'object' ? options : {};
    if (opts.absolute === false) {
      return combined;
    }

    var locationHref = typeof opts.locationHref === 'string' ? opts.locationHref.trim() : '';
    if (
      locationHref &&
      locationHref !== 'about:blank' &&
      ALLOWED_BASE_URL_RE.test(locationHref) &&
      typeof URL === 'function'
    ) {
      try {
        var baseUrl = new URL(cleanBase + '/', locationHref);
        var targetUrl = new URL(combined, locationHref);
        if (
          targetUrl.protocol !== baseUrl.protocol ||
          targetUrl.host !== baseUrl.host ||
          !targetUrl.pathname.startsWith(baseUrl.pathname)
        ) {
          return null;
        }
        return targetUrl.href;
      } catch (_err) {
        return null;
      }
    }

    return combined;
  }

  function isEditableElement(el) {
    if (!el || typeof el !== 'object') return false;
    if (el.isContentEditable === true) return true;
    if (typeof el.getAttribute === 'function') {
      var ce = el.getAttribute('contenteditable');
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    }
    var tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      var inputType = typeof el.type === 'string'
        ? el.type.trim().toLowerCase()
        : (typeof el.getAttribute === 'function' ? String(el.getAttribute('type') || 'text').trim().toLowerCase() : 'text');
      if (!NON_TEXT_INPUT_TYPES.has(inputType)) return true;
    }
    return false;
  }

  function isInsideDialogOrPopover(el) {
    if (!el || typeof el !== 'object') return false;
    var tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'DIALOG') return true;
    if (typeof el.getAttribute === 'function') {
      var role = String(el.getAttribute('role') || '').toLowerCase();
      if (role === 'dialog' || role === 'alertdialog') return true;
    }
    if (typeof el.closest === 'function') {
      try {
        if (el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [popover]')) {
          return true;
        }
      } catch (_err) {
        /* ignore selector limitations in minimal environments */
      }
    }
    return false;
  }

  function hasOpenDialogOrPopover(doc) {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    try {
      if (doc.querySelector('dialog[open]')) return true;
    } catch (_err) {
      /* ignore */
    }
    try {
      if (doc.querySelector('[popover]:popover-open')) return true;
    } catch (_err) {
      /* ignore engines without :popover-open pseudo-class */
    }
    return false;
  }

  function isEditableOrDialogTarget(event, doc) {
    var target = event && event.target ? event.target : null;
    var active = doc && doc.activeElement ? doc.activeElement : null;
    if (isEditableElement(target) || isEditableElement(active)) return true;
    if (isInsideDialogOrPopover(target) || isInsideDialogOrPopover(active)) return true;
    if (hasOpenDialogOrPopover(doc)) return true;
    return false;
  }

  function createPanelClientBridge(options) {
    var opts = options && typeof options === 'object' ? options : {};
    var defaultWindow = typeof window !== 'undefined' ? window : rootScope;
    var targetWindow = opts.targetWindow !== undefined ? opts.targetWindow : defaultWindow;
    var parentWindow = opts.parentWindow !== undefined
      ? opts.parentWindow
      : (targetWindow && targetWindow.parent ? targetWindow.parent : null);
    var doc = opts.document !== undefined
      ? opts.document
      : (typeof document !== 'undefined' ? document : null);
    var fetchFn = opts.fetchFn !== undefined
      ? opts.fetchFn
      : (targetWindow && typeof targetWindow.fetch === 'function'
        ? targetWindow.fetch.bind(targetWindow)
        : (typeof fetch === 'function' ? fetch : null));

    var initialPanelId = typeof opts.panelId === 'string' && opts.panelId.trim()
      ? opts.panelId.trim()
      : 'isolated-panel';
    var explicitExpectedOrigin = normalizeOrigin(opts.expectedHostOrigin);
    var optimisticPresentation = opts.optimisticPresentation !== false;

    var state = {
      panelId: initialPanelId,
      hostConnected: false,
      pinnedHostOrigin: explicitExpectedOrigin,
      locale: null,
      projectId: null,
      workspaceId: null,
      theme: normalizeWorkbenchTheme(opts.initialTheme, DEFAULT_WORKBENCH_THEME),
      hostTheme: DEFAULT_WORKBENCH_THEME,
      themeSource: typeof opts.initialThemeSource === 'string' && opts.initialThemeSource.trim()
        ? opts.initialThemeSource.trim()
        : 'host',
      compact: Boolean(opts.initialCompact),
      presentationMode: Boolean(opts.initialPresentationMode),
      assetBases: null,
    };

    var started = false;
    var exportAckListeners = new Set();

    function getState() {
      return {
        panelId: state.panelId,
        hostConnected: state.hostConnected,
        pinnedHostOrigin: state.pinnedHostOrigin,
        locale: state.locale,
        projectId: state.projectId,
        workspaceId: state.workspaceId,
        theme: state.theme,
        hostTheme: state.hostTheme,
        themeSource: state.themeSource,
        compact: state.compact,
        presentationMode: state.presentationMode,
        assetBases: state.assetBases ? {
          panel: state.assetBases.panel,
          datasets: state.assetBases.datasets,
          workspace: state.assetBases.workspace,
        } : null,
      };
    }

    function getLocationHref() {
      if (targetWindow && targetWindow.location && typeof targetWindow.location.href === 'string') {
        return targetWindow.location.href;
      }
      return '';
    }

    function postToHost(message) {
      if (!parentWindow || parentWindow === targetWindow || typeof parentWindow.postMessage !== 'function') {
        return false;
      }
      // Under sandbox="allow-scripts" the iframe has opaque origin "null", so targetOrigin must be '*'.
      parentWindow.postMessage(message, '*');
      return true;
    }

    function sendReady() {
      var message = {
        type: 'phytory:panel-ready',
        panelId: state.panelId,
        readOnly: true,
      };
      var posted = postToHost(message);
      return { ok: true, posted: posted, message: message };
    }

    function sendStageSelect(args) {
      var input = args && typeof args === 'object' ? args : {};
      if (input.focusEntity === undefined && input.sharedFilters === undefined) {
        return { ok: false, posted: false, error: 'phytory:stage-select requires focusEntity and/or sharedFilters' };
      }
      var message = {
        type: 'phytory:stage-select',
        panelId: state.panelId,
        readOnly: true,
      };
      if (input.focusEntity !== undefined) message.focusEntity = input.focusEntity;
      if (input.sharedFilters !== undefined) message.sharedFilters = input.sharedFilters;
      var posted = postToHost(message);
      return { ok: true, posted: posted, message: message };
    }

    function sendStageCite(args) {
      var input = args && typeof args === 'object' ? args : {};
      if (!input.citation || typeof input.citation !== 'object' || Array.isArray(input.citation)) {
        return { ok: false, posted: false, error: 'phytory:stage-cite requires a citation object' };
      }
      var message = {
        type: 'phytory:stage-cite',
        panelId: state.panelId,
        citation: input.citation,
        readOnly: true,
      };
      if (typeof input.draftPrompt === 'string' && input.draftPrompt.trim()) {
        message.draftPrompt = input.draftPrompt;
      }
      var posted = postToHost(message);
      return { ok: true, posted: posted, message: message };
    }

    function sendStageSendCanvas(reportOrOpts) {
      var report = reportOrOpts && typeof reportOrOpts === 'object' && reportOrOpts.report && typeof reportOrOpts.report === 'object'
        ? reportOrOpts.report
        : reportOrOpts;
      if (!report || typeof report !== 'object' || Array.isArray(report)) {
        return { ok: false, posted: false, error: 'phytory:stage-send-canvas requires a report object' };
      }
      var message = {
        type: 'phytory:stage-send-canvas',
        panelId: state.panelId,
        report: report,
        readOnly: true,
      };
      var posted = postToHost(message);
      return { ok: true, posted: posted, message: message };
    }

    function requestPresentation(active, reqOpts) {
      var nextActive = Boolean(active);
      var callOpts = typeof reqOpts === 'string' ? { notice: reqOpts } : (reqOpts && typeof reqOpts === 'object' ? reqOpts : {});
      var message = {
        type: 'phytory:stage-presentation',
        panelId: state.panelId,
        active: nextActive,
        readOnly: true,
      };
      if (typeof callOpts.notice === 'string' && callOpts.notice.trim()) {
        message.notice = callOpts.notice.trim().slice(0, 200);
      }

      var shouldApplyOptimistic = callOpts.optimistic !== undefined
        ? Boolean(callOpts.optimistic)
        : optimisticPresentation;
      if (shouldApplyOptimistic) {
        var prevPres = state.presentationMode;
        state.presentationMode = nextActive;
        if (typeof opts.onPresentationChange === 'function') {
          opts.onPresentationChange(nextActive, {
            source: 'local',
            changed: prevPres !== nextActive,
          }, getState());
        }
      }

      var posted = postToHost(message);
      return { ok: true, posted: posted, message: message };
    }

    function sendExportImage(args) {
      var input = args && typeof args === 'object' ? args : {};
      var filename = typeof input.filename === 'string' ? input.filename.trim() : '';
      var mimeType = input.mimeType === undefined ? 'image/png' : input.mimeType;
      var dataUrl = typeof input.dataUrl === 'string' ? input.dataUrl : '';

      if (!filename || filename.indexOf('..') >= 0 || !EXPORT_FILENAME_RE.test(filename)) {
        return { ok: false, posted: false, error: 'phytory:stage-export-image requires a safe .png basename filename' };
      }
      if (mimeType !== 'image/png') {
        return { ok: false, posted: false, error: 'phytory:stage-export-image mimeType must be "image/png"' };
      }
      if (!EXPORT_PNG_DATA_URL_RE.test(dataUrl)) {
        return { ok: false, posted: false, error: 'phytory:stage-export-image requires a valid image/png base64 dataUrl' };
      }

      var message = {
        type: 'phytory:stage-export-image',
        panelId: state.panelId,
        filename: filename,
        mimeType: 'image/png',
        dataUrl: dataUrl,
        readOnly: true,
      };
      var posted = postToHost(message);
      return { ok: true, posted: posted, message: message };
    }

    function setTheme(nextTheme, source) {
      var normalized = normalizeWorkbenchTheme(nextTheme);
      if (!normalized) return false;
      var prevTheme = state.theme;
      var nextSource = typeof source === 'string' && source.trim() ? source.trim() : 'local';
      state.theme = normalized;
      state.themeSource = nextSource;
      if (typeof opts.onThemeChange === 'function') {
        opts.onThemeChange(normalized, {
          source: nextSource,
          hostTheme: state.hostTheme,
          prevTheme: prevTheme,
        }, getState());
      }
      return true;
    }

    function resolvePanelUrl(relPath, urlOpts) {
      var base = state.assetBases && state.assetBases.panel;
      if (!base) return null;
      return resolveConfinedAssetUrl(base, relPath, Object.assign({
        locationHref: getLocationHref(),
        forbidHiddenSegments: true,
      }, urlOpts));
    }

    function resolveDatasetUrl(slotOrRelPath, maybeRelPath, urlOpts) {
      var base = state.assetBases && state.assetBases.datasets;
      if (!base) return null;
      var slotId = '';
      var relPath = '';
      var effectiveOpts = urlOpts;

      if (typeof maybeRelPath === 'string') {
        slotId = typeof slotOrRelPath === 'string' ? slotOrRelPath.trim() : '';
        relPath = maybeRelPath;
      } else {
        effectiveOpts = maybeRelPath && typeof maybeRelPath === 'object' ? maybeRelPath : urlOpts;
        var combined = typeof slotOrRelPath === 'string' ? slotOrRelPath.trim() : '';
        var slashIdx = combined.indexOf('/');
        if (slashIdx <= 0) return null;
        slotId = combined.slice(0, slashIdx);
        relPath = combined.slice(slashIdx + 1);
      }

      if (!SLOT_ID_RE.test(slotId)) return null;
      if (!isSafeRelativeAssetPath(relPath, { forbidHiddenSegments: true })) return null;
      return resolveConfinedAssetUrl(base, slotId + '/' + relPath.trim(), Object.assign({
        locationHref: getLocationHref(),
        forbidHiddenSegments: true,
      }, effectiveOpts));
    }

    function resolveWorkspaceUrl(relPath, urlOpts) {
      var base = state.assetBases && state.assetBases.workspace;
      if (!base) return null;
      return resolveConfinedAssetUrl(base, relPath, Object.assign({
        locationHref: getLocationHref(),
        forbidLedgerPaths: true,
      }, urlOpts));
    }

    function resolveWorkspaceSceneUrl(sceneId, urlOpts) {
      var cleanId = typeof sceneId === 'string' ? sceneId.trim() : '';
      if (!SCENE_ID_RE.test(cleanId)) return null;
      return resolveWorkspaceUrl('.phytory/scenes/' + cleanId + '.json', urlOpts);
    }

    function fetchConfinedAsset(url, init) {
      if (typeof url !== 'string' || !url.trim() || typeof fetchFn !== 'function') {
        return Promise.reject(new Error('Confined asset fetch is unavailable or URL is invalid'));
      }
      return fetchFn(url, init || { method: 'GET' });
    }

    function isAuthenticHostEvent(event) {
      if (!event || typeof event !== 'object') return false;
      if (!parentWindow || parentWindow === targetWindow) return false;
      if (event.source !== parentWindow) return false;

      if (!isAllowedHostOriginValue(event.origin)) return false;
      var concreteOrigin = normalizeOrigin(event.origin);
      if (state.pinnedHostOrigin) {
        if (concreteOrigin) {
          if (concreteOrigin !== state.pinnedHostOrigin) return false;
        } else if (explicitExpectedOrigin) {
          return false;
        }
      } else if (concreteOrigin) {
        state.pinnedHostOrigin = concreteOrigin;
      }

      return true;
    }

    function handleMessage(event) {
      if (!isAuthenticHostEvent(event)) return { handled: false, reason: 'unauthenticated' };
      var msg = event.data;
      if (!isPlainObject(msg) || hasUnsafeProtoKeys(msg)) {
        return { handled: false, reason: 'invalid-payload' };
      }

      var type = typeof msg.type === 'string' ? msg.type.trim() : '';
      if (!type) return { handled: false, reason: 'missing-type' };

      if (type === 'phytory:panel-init') {
        state.hostConnected = true;
        var prevCompact = state.compact;
        var prevPresentation = state.presentationMode;
        var prevTheme = state.theme;
        var prevWorkspaceId = state.workspaceId;
        var prevAssetBases = state.assetBases ? {
          panel: state.assetBases.panel,
          datasets: state.assetBases.datasets,
          workspace: state.assetBases.workspace,
        } : null;

        if (typeof msg.panelId === 'string' && msg.panelId.trim()) {
          state.panelId = msg.panelId.trim();
        }
        if (typeof msg.locale === 'string' && msg.locale.trim()) {
          state.locale = msg.locale.trim();
        }
        if (typeof msg.projectId === 'string' && msg.projectId.trim()) {
          state.projectId = msg.projectId.trim();
        }

        var payload = isPlainObject(msg.payload) ? msg.payload : {};

        if (Object.prototype.hasOwnProperty.call(payload, 'assetBases')) {
          state.assetBases = payload.assetBases === null ? null : normalizeAssetBases(payload.assetBases);
        } else if (Object.prototype.hasOwnProperty.call(msg, 'assetBases')) {
          state.assetBases = msg.assetBases === null ? null : normalizeAssetBases(msg.assetBases);
        }

        if (Object.prototype.hasOwnProperty.call(payload, 'workspaceId')) {
          state.workspaceId = typeof payload.workspaceId === 'string' && payload.workspaceId.trim()
            ? payload.workspaceId.trim()
            : null;
        } else if (Object.prototype.hasOwnProperty.call(msg, 'workspaceId')) {
          state.workspaceId = typeof msg.workspaceId === 'string' && msg.workspaceId.trim()
            ? msg.workspaceId.trim()
            : null;
        }

        if (typeof payload.compact === 'boolean') {
          state.compact = payload.compact;
        } else if (typeof msg.compact === 'boolean') {
          state.compact = msg.compact;
        } else {
          state.compact = false;
        }

        if (typeof payload.presentationMode === 'boolean') {
          state.presentationMode = payload.presentationMode;
        } else if (typeof msg.presentationMode === 'boolean') {
          state.presentationMode = msg.presentationMode;
        }

        var msgHostTheme = normalizeWorkbenchTheme(msg.theme);
        if (msgHostTheme) {
          state.hostTheme = msgHostTheme;
          if (state.themeSource === 'host') {
            state.theme = msgHostTheme;
          }
        }
        var payloadSceneTheme = normalizeWorkbenchTheme(payload.theme);
        if (payloadSceneTheme) {
          state.theme = payloadSceneTheme;
          state.themeSource = 'scene';
        }

        var snapshot = getState();
        if (state.theme !== prevTheme && typeof opts.onThemeChange === 'function') {
          opts.onThemeChange(state.theme, {
            source: state.themeSource,
            hostTheme: state.hostTheme,
            prevTheme: prevTheme,
          }, snapshot);
        }
        if (state.compact !== prevCompact && typeof opts.onCompactChange === 'function') {
          opts.onCompactChange(state.compact, snapshot);
        }
        if (state.presentationMode !== prevPresentation && typeof opts.onPresentationChange === 'function') {
          opts.onPresentationChange(state.presentationMode, {
            source: 'host',
            changed: true,
          }, snapshot);
        }
        if (typeof opts.onInit === 'function') {
          opts.onInit({
            raw: msg,
            payload: payload,
            prevWorkspaceId: prevWorkspaceId,
            prevAssetBases: prevAssetBases,
            prevCompact: prevCompact,
            prevPresentationMode: prevPresentation,
          }, snapshot);
        }
        return { handled: true, type: type };
      }

      if (type === 'phytory:theme-changed') {
        state.hostConnected = true;
        var nextHostTheme = normalizeWorkbenchTheme(msg.theme);
        if (!nextHostTheme) return { handled: false, reason: 'invalid-theme' };
        var oldTheme = state.theme;
        state.hostTheme = nextHostTheme;
        state.theme = nextHostTheme;
        state.themeSource = 'host';
        if (typeof opts.onThemeChange === 'function') {
          opts.onThemeChange(nextHostTheme, {
            source: 'host',
            hostTheme: nextHostTheme,
            prevTheme: oldTheme,
          }, getState());
        }
        return { handled: true, type: type };
      }

      if (type === 'phytory:stage-action') {
        state.hostConnected = true;
        var actionName = typeof msg.action === 'string' ? msg.action.trim() : '';
        if (!actionName) return { handled: false, reason: 'invalid-action' };
        var params = isPlainObject(msg.params) ? msg.params : {};
        if (typeof opts.onStageAction === 'function') {
          opts.onStageAction({
            action: actionName,
            params: params,
            raw: msg,
          }, getState());
        }
        return { handled: true, type: type };
      }

      if (type === 'phytory:export-image-result') {
        if (typeof msg.panelId === 'string' && msg.panelId.trim() && msg.panelId.trim() !== state.panelId) {
          return { handled: false, reason: 'panel-id-mismatch' };
        }
        state.hostConnected = true;
        var ack = {
          panelId: typeof msg.panelId === 'string' && msg.panelId.trim() ? msg.panelId.trim() : state.panelId,
          ok: msg.ok === true,
          filename: typeof msg.filename === 'string' ? msg.filename.trim() : '',
          error: typeof msg.error === 'string' && msg.error.trim() ? msg.error.trim() : undefined,
        };
        var snap = getState();
        if (typeof opts.onExportImageResult === 'function') {
          opts.onExportImageResult(ack, snap);
        }
        exportAckListeners.forEach(function (fn) {
          fn(ack, snap);
        });
        return { handled: true, type: type, result: ack };
      }

      return { handled: false, reason: 'unhandled-type' };
    }

    function handleKeydown(event) {
      if (!event || event.key !== 'Escape') return false;
      if (event.defaultPrevented || event.isComposing) return false;
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      if (!state.presentationMode) return false;
      if (typeof opts.shouldIgnoreEscape === 'function' && opts.shouldIgnoreEscape(event)) {
        return false;
      }
      if (isEditableOrDialogTarget(event, doc)) return false;

      if (typeof event.preventDefault === 'function') {
        event.preventDefault();
      }
      requestPresentation(false, {
        notice: opts.exitPresentationNotice,
      });
      return true;
    }

    function onExportImageResult(listener) {
      if (typeof listener !== 'function') return function () {};
      exportAckListeners.add(listener);
      return function () {
        exportAckListeners.delete(listener);
      };
    }

    function start(startOpts) {
      if (!started && targetWindow && typeof targetWindow.addEventListener === 'function') {
        targetWindow.addEventListener('message', handleMessage);
        targetWindow.addEventListener('keydown', handleKeydown);
        started = true;
      }
      var shouldSendReady = !startOpts || startOpts.sendReady !== false;
      if (shouldSendReady) {
        sendReady();
      }
      return bridge;
    }

    function destroy() {
      if (started && targetWindow && typeof targetWindow.removeEventListener === 'function') {
        targetWindow.removeEventListener('message', handleMessage);
        targetWindow.removeEventListener('keydown', handleKeydown);
      }
      started = false;
      exportAckListeners.clear();
    }

    var bridge = {
      start: start,
      destroy: destroy,
      getState: getState,
      setTheme: setTheme,
      sendReady: sendReady,
      sendStageSelect: sendStageSelect,
      sendStageCite: sendStageCite,
      sendStageSendCanvas: sendStageSendCanvas,
      requestPresentation: requestPresentation,
      sendExportImage: sendExportImage,
      onExportImageResult: onExportImageResult,
      resolvePanelUrl: resolvePanelUrl,
      resolveDatasetUrl: resolveDatasetUrl,
      resolveWorkspaceUrl: resolveWorkspaceUrl,
      resolveWorkspaceSceneUrl: resolveWorkspaceSceneUrl,
      fetchConfinedAsset: fetchConfinedAsset,
      handleMessage: handleMessage,
      handleKeydown: handleKeydown,
    };

    return bridge;
  }

  var api = Object.freeze({
    WORKBENCH_THEMES: WORKBENCH_THEMES,
    DEFAULT_WORKBENCH_THEME: DEFAULT_WORKBENCH_THEME,
    ISOLATED_PANEL_RETURN_EVENTS: ISOLATED_PANEL_RETURN_EVENTS,
    normalizeWorkbenchTheme: normalizeWorkbenchTheme,
    normalizeAssetBases: normalizeAssetBases,
    isSafeRelativeAssetPath: isSafeRelativeAssetPath,
    resolveConfinedAssetUrl: resolveConfinedAssetUrl,
    isEditableOrDialogTarget: isEditableOrDialogTarget,
    createPanelClientBridge: createPanelClientBridge,
  });

  if (rootScope && typeof rootScope === 'object') {
    rootScope.PhytoryPanelBridge = api;
  }
  if (typeof window !== 'undefined' && window && window !== rootScope) {
    window.PhytoryPanelBridge = api;
  }
  if (typeof module !== 'undefined' && module && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : {}));
