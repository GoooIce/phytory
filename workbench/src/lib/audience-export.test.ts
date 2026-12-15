import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { AudienceExportDialog } from '../components/AudienceExportDialog.tsx';
import { buildAudienceExportBrief } from '../session/audience-export.ts';
import { renderTsxToStaticMarkup } from './test-tsx-ssr.ts';

function makeSampleReportCard(): ReportStageCard {
  return {
    id: 'Batch Summary 01',
    kind: 'saved_view',
    title: '机构：北辰实验中心 · 批次汇总',
    badge: '摘要',
    subtitle: '负责人：张明（13812345678）',
    status: 'ready',
    source: 'workspace_view',
    pinned: false,
    stale: false,
    blocks: [
      {
        id: 'blk-overview',
        kind: 'summary',
        title: '关键观察',
        markdown: '样本 A1 峰值正常，附图 ![走势图](media/raw-curve.png) 供汇报对照。',
      },
    ],
    table: {
      columns: ['样本', '联系人', '峰值'],
      rows: [
        ['A1', '张明 | 组长', '1.42'],
      ],
      totalRows: 1,
      truncated: false,
    },
  };
}

test('ADR-0034 Clause 2: buildAudienceExportBrief exports report brief directly without pre-export redaction scanning or policy footer', () => {
  const card = makeSampleReportCard();
  const brief = buildAudienceExportBrief({
    card,
    locale: 'zh',
    workspaceId: 'ws-export-1',
    focusedEntity: { key: 'sample_id', value: 'A1', label: '样本 A1（张明）' },
    activeFilters: { cohort: 'batch-1', qc: ['pass', 'review'] },
  });

  assert.equal(brief.filename, 'batch-summary-01-audience-brief.md');
  assert.match(brief.markdown, /# 机构：北辰实验中心 · 批次汇总/);
  assert.match(brief.markdown, /负责人：张明（13812345678）/);
  assert.match(brief.markdown, /> 聚焦对象: 样本 A1（张明） \| 口径筛选: cohort=batch-1; qc=pass,review/);
  assert.match(brief.markdown, /!\[走势图\]\(media\/raw-curve\.png\)/);
  assert.match(brief.markdown, /\| A1 \| 张明 \\\| 组长 \| 1\.42 \|/);
  assert.doesNotMatch(brief.markdown, /REDACTED|LOCAL_MEDIA_OMITTED|受众导出策略|Audience Export Policy/);
});

test('ADR-0034 Clause 2: AudienceExportDialog renders export preview and actions without redaction checkbox or interception badge', async () => {
  const card = makeSampleReportCard();
  const html = await renderTsxToStaticMarkup(
    React.createElement(AudienceExportDialog, {
      open: true,
      card,
      locale: 'zh',
      workspaceId: 'ws-export-1',
      onClose: () => {},
    }),
  );

  assert.match(html, /data-audience-export-dialog=""/);
  assert.match(html, /data-audience-export-open="true"/);
  assert.match(html, /data-audience-export-preview=""/);
  assert.match(html, /data-audience-export-copy=""/);
  assert.match(html, /data-audience-export-download=""/);
  assert.match(html, /data-audience-export-close=""/);
  assert.match(html, /张明（13812345678）/);
  assert.doesNotMatch(
    html,
    /data-audience-export-redacted-media|data-audience-export-media-checkbox|data-audience-export-policy-summary|data-include-redacted-media|脱敏/,
  );
});
