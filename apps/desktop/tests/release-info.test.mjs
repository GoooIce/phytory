import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { buildDesktopMenuTemplate } from '../src/menu.mjs';

test('desktop file menu on Windows and Linux has no leading separator', () => {
  for (const platform of ['win32', 'linux']) {
    const template = buildDesktopMenuTemplate({ platform });
    const fileMenu = template.find((item) => item.label === '文件');
    assert.ok(fileMenu, `expected 文件 menu on ${platform}`);
    assert.notEqual(fileMenu.submenu[0]?.type, 'separator');
    assert.equal(fileMenu.submenu[0]?.label, '打开数据目录');
    assert.ok(fileMenu.submenu.some((item) => item.label === '退出'));
  }
});

test('preload release bridge stays idle until requested and exposes immutable local metadata', async () => {
  const source = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8');
  const calls = [];
  let bridge;
  runInNewContext(source, {
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld(name, api) {
          assert.equal(name, 'phytoryDesktop');
          bridge = api;
        } },
        ipcRenderer: { async invoke(channel, ...args) {
          calls.push({ channel, args });
          if (channel === DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO) {
            return { currentVersion: '0.2.0-beta.1', releasesUrl: 'https://github.com/GoooIce/phytory/releases' };
          }
          assert.equal(channel, DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE);
          return true;
        } },
      };
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(bridge.updater, undefined);
  assert.equal(Object.isFrozen(bridge.releaseInfo), true);
  assert.deepEqual(Object.keys(bridge.releaseInfo).sort(), ['get', 'openReleasesPage']);
  const info = await bridge.releaseInfo.get();
  assert.deepEqual(info, { currentVersion: '0.2.0-beta.1', releasesUrl: 'https://github.com/GoooIce/phytory/releases' });
  assert.equal(Object.isFrozen(info), true);
  assert.throws(() => { info.currentVersion = '9.9.9'; }, TypeError);
  assert.equal(await bridge.releaseInfo.openReleasesPage('https://evil.example'), true);
  assert.deepEqual(calls, [
    { channel: DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO, args: [] },
    { channel: DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE, args: ['https://github.com/GoooIce/phytory/releases'] },
  ]);
});
