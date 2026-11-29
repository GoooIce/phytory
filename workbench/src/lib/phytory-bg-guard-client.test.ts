import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBgGuardSnapshot,
  getBgGuardSnapshot,
  getVisibleBgAlerts,
  resetBgGuardStoreForTest,
} from './phytory-bg-guard-client.ts';

describe('phytory-bg-guard-client (shared #50 & #51)', () => {
  it('tracks global emergency stop state, active concurrency counter, and visible alert Decision Briefs', () => {
    resetBgGuardStoreForTest();
    const initial = getBgGuardSnapshot();
    assert.equal(initial.emergencyStopped, false);
    assert.equal(initial.concurrencyLimit, 2);
    assert.equal(initial.activeCount, 0);

    applyBgGuardSnapshot({
      emergencyStopped: true,
      emergencyStoppedAt: '2026-11-29T10:00:00.000Z',
      emergencyReason: '人工触发急停',
      concurrencyLimit: 2,
      failureThreshold: 2,
      activeCount: 0,
      queuedCount: 0,
      activeRuns: [],
      circuitBreakers: {
        'loop-lint': {
          sourceId: 'loop-lint',
          kind: 'periodic-loop',
          consecutiveFailures: 2,
          tripped: true,
          trippedAt: '2026-11-29T09:58:00.000Z',
          lastError: '超时',
          lastBriefId: 'brief-1',
        },
      },
      alerts: [
        {
          id: 'bgalert-1',
          kind: 'circuit-breaker',
          source: 'periodic-loop',
          sourceId: 'loop-lint',
          workspaceId: 'ws-1',
          dismissed: false,
          createdAt: '2026-11-29T09:58:00.000Z',
          brief: {
            id: 'brief-1',
            schemaVersion: 'decision-brief/1',
            source: 'periodic-loop',
            sourceId: 'loop-lint',
            title: '百科巡检已自动熔断暂停',
            status: 'alert',
            headline: '连续失败 2 次，已自动切回 paused。',
            findings: ['超时'],
            decisionsNeeded: [],
            pointers: [],
            wikiIndexReadAt: null,
            createdAt: '2026-11-29T09:58:00.000Z',
          },
        },
        {
          id: 'bgalert-2',
          kind: 'emergency-stop',
          source: 'periodic-loop',
          sourceId: 'global-emergency-stop',
          workspaceId: null,
          dismissed: true,
          createdAt: '2026-11-29T10:00:00.000Z',
          brief: {
            id: 'brief-2',
            schemaVersion: 'decision-brief/1',
            source: 'periodic-loop',
            sourceId: 'global-emergency-stop',
            title: '已关闭告警',
            status: 'alert',
            headline: '已关闭',
            findings: [],
            decisionsNeeded: [],
            pointers: [],
            wikiIndexReadAt: null,
            createdAt: '2026-11-29T10:00:00.000Z',
          },
        },
      ],
    });

    const snap = getBgGuardSnapshot();
    assert.equal(snap.emergencyStopped, true);
    const visible = getVisibleBgAlerts(snap);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].id, 'bgalert-1');
    resetBgGuardStoreForTest();
  });
});
