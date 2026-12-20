import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCuaEnabledVolatile,
  collectHostIndexInjections,
  resolveAuthenticatedEntryUrl,
  revokeAllCuaGrants,
} from '../src/host-entry.mjs';

test('resolveAuthenticatedEntryUrl prefers dsh 0.3.0 webserver/entry-url entry with open: true', () => {
  const baseUrl = 'http://127.0.0.1:43210';
  const webServer = { protocol: 'http:', port: 43210 };
  const emitted = [];
  let legacyCalls = 0;

  const ctx = {
    webServer,
    emit(scope, eventName, url, entries) {
      emitted.push({ scope, eventName, url });
      entries.push(
        { url: `${url}/secondary?t=secondary-tok`, open: false },
        { url: `${url}/?token=primary-open-tok`, open: true },
      );
    },
    connection: {
      authenticatedUrl() {
        legacyCalls += 1;
        return `${baseUrl}/legacy`;
      },
    },
  };

  const resolved = resolveAuthenticatedEntryUrl(ctx, baseUrl);
  assert.equal(resolved, 'http://127.0.0.1:43210/?token=primary-open-tok');
  assert.equal(legacyCalls, 0);
  assert.deepEqual(emitted, [
    { scope: webServer, eventName: 'webserver/entry-url', url: baseUrl },
  ]);
});

test('resolveAuthenticatedEntryUrl falls back to first valid webserver/entry-url entry when none sets open', () => {
  const baseUrl = 'http://127.0.0.1:43211';
  const ctx = {
    webServer: {},
    emit(_scope, _eventName, url, entries) {
      entries.push(
        null,
        { open: true, url: '' },
        { url: 123 },
        { url: `${url}/auth?token=fallback-entry-tok` },
        { url: `${url}/auth?token=second-entry-tok` },
      );
    },
    connection: {},
  };

  assert.equal(
    resolveAuthenticatedEntryUrl(ctx, baseUrl),
    'http://127.0.0.1:43211/auth?token=fallback-entry-tok',
  );
});

test('resolveAuthenticatedEntryUrl falls back to legacy dsh 0.2.1 ctx.connection.authenticatedUrl(baseUrl)', () => {
  const baseUrl = 'http://127.0.0.1:43212';
  const seen = [];
  const ctx = {
    webServer: {},
    emit() {
      // No webserver/entry-url listeners registered in dsh 0.2.1
    },
    connection: {
      authenticatedUrl(url) {
        seen.push(url);
        return `${url}/auth?t=legacy-021-tok`;
      },
    },
  };

  assert.equal(
    resolveAuthenticatedEntryUrl(ctx, baseUrl),
    'http://127.0.0.1:43212/auth?t=legacy-021-tok',
  );
  assert.deepEqual(seen, [baseUrl]);
});

test('resolveAuthenticatedEntryUrl fails closed when neither webserver/entry-url nor authenticatedUrl yields a URL', () => {
  const baseUrl = 'http://127.0.0.1:43213';

  assert.throws(
    () => resolveAuthenticatedEntryUrl({ webServer: {}, emit() {}, connection: {} }, baseUrl),
    /Failed to resolve authenticated web entry URL from dsh host/,
  );

  assert.throws(
    () => resolveAuthenticatedEntryUrl(
      {
        webServer: {},
        emit(_scope, _name, _url, entries) {
          entries.push({ open: true, url: '' });
        },
        connection: { authenticatedUrl: () => '' },
      },
      baseUrl,
    ),
    /Failed to resolve authenticated web entry URL from dsh host/,
  );

  assert.throws(
    () => resolveAuthenticatedEntryUrl(null, baseUrl),
    /Failed to resolve authenticated web entry URL from dsh host/,
  );
});

test('collectHostIndexInjections forwards ctx.connection.browserPeer with webServer receiver and tolerates 0.2.1 undefined peer', () => {
  const browserPeer = { principal: { id: 'browser-owner', kind: 'browser' } };
  const received = [];

  const webServer030 = {
    tag: 'ws-030',
    collectIndexInjections(peer) {
      assert.equal(this, webServer030);
      received.push(peer);
      // Mirrors dsh 0.3.0 listeners that unconditionally read peer.principal
      return [{ kind: 'global', name: '__PRINCIPAL__', value: peer.principal.id }];
    },
  };

  assert.deepEqual(
    collectHostIndexInjections({ webServer: webServer030, connection: { browserPeer } }),
    [{ kind: 'global', name: '__PRINCIPAL__', value: 'browser-owner' }],
  );
  assert.deepEqual(received, [browserPeer]);

  // dsh 0.2.1: browserPeer is undefined and collectIndexInjections ignores extra arguments
  const legacyArgs = [];
  const webServer021 = {
    collectIndexInjections(...args) {
      legacyArgs.push(args);
      return [{ kind: 'global', name: '__LEGACY__', value: true }];
    },
  };
  assert.deepEqual(
    collectHostIndexInjections({ webServer: webServer021, connection: {} }),
    [{ kind: 'global', name: '__LEGACY__', value: true }],
  );
  assert.deepEqual(legacyArgs, [[undefined]]);

  // Missing or non-array return falls back to []
  assert.deepEqual(collectHostIndexInjections({ webServer: {} }), []);
  assert.deepEqual(
    collectHostIndexInjections({ webServer: { collectIndexInjections: () => null } }),
    [],
  );
});

test('applyCuaEnabledVolatile hot-toggles ui-cua via volatile entry.update while hard-locking blockSystemInput: true', async () => {
  const updates = [];
  const uiCuaEntry = {
    options: {
      id: 'ui-cua',
      name: '@deepseek-ai/dsh-cua',
      config: { enabled: false, blockSystemInput: true },
    },
    async update(nextOptions) {
      updates.push(nextOptions);
      this.options = nextOptions;
    },
  };
  const ctx = {
    loader: {
      entries: () => [
        { options: { id: 'other-plugin', config: {} }, async update() {} },
        uiCuaEntry,
      ],
    },
  };

  const enabledRes = await applyCuaEnabledVolatile(ctx, true);
  assert.deepEqual(enabledRes, { ok: true, enabled: true, blockSystemInput: true });
  assert.deepEqual(updates, [
    {
      id: 'ui-cua',
      name: '@deepseek-ai/dsh-cua',
      config: { enabled: true, blockSystemInput: true },
    },
  ]);

  const disabledRes = await applyCuaEnabledVolatile(ctx, false);
  assert.deepEqual(disabledRes, { ok: true, enabled: false, blockSystemInput: true });
  assert.equal(uiCuaEntry.options.config.enabled, false);
  assert.equal(uiCuaEntry.options.config.blockSystemInput, true);

  // Missing ui-cua entry (e.g. Linux) degrades cleanly without throwing
  const missingRes = await applyCuaEnabledVolatile({ loader: { entries: () => [] } }, true);
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.reason, 'ui-cua-unavailable');
});

test('revokeAllCuaGrants revokes every saved grant through native ctx.cuaAccess and degrades cleanly when unmounted', async () => {
  const revoked = [];
  const ctx = {
    get(name) {
      if (name === 'cuaAccess') {
        return {
          applications: async () => ({
            allowedApps: [{ id: 'app-a', name: 'Zotero' }, { id: 'app-b', name: 'Preview' }],
            blockedApps: [],
            persistentAvailable: true,
          }),
          revoke: async (id) => {
            revoked.push(id);
          },
        };
      }
      return undefined;
    },
  };
  const res = await revokeAllCuaGrants(ctx);
  assert.deepEqual(res, { ok: true, revokedIds: ['app-a', 'app-b'], failedIds: [] });
  assert.deepEqual(revoked, ['app-a', 'app-b']);

  const unavailable = await revokeAllCuaGrants({ get: () => undefined });
  assert.deepEqual(unavailable, { ok: true, revokedIds: [], failedIds: [] });
});
