import { useId, useState, type CSSProperties } from 'react';
import { z } from 'zod';
import { containsUnsafeHtmlOrScript } from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchLocale } from '../settings.ts';
import type { SurfaceEnv } from './types.ts';
import {
  buildConfinedWorkspaceAssetUrl,
  validateConfinedWorkspaceMediaPath,
} from './Viewport3DBlock.tsx';

export const MEDIACOMPARE_ALLOWED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;

export const mediaComparePropsSchema = z.object({
  beforePath: z.string().min(1).max(512),
  afterPath: z.string().min(1).max(512),
  beforeLabel: z.string().max(120).optional(),
  afterLabel: z.string().max(120).optional(),
  caption: z.string().max(240).optional(),
  defaultMode: z.enum(['split', 'side-by-side']).optional(),
}).superRefine((val, ctx) => {
  const beforeCheck = validateConfinedWorkspaceMediaPath(val.beforePath, MEDIACOMPARE_ALLOWED_EXTENSIONS);
  if (!beforeCheck.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `beforePath: ${beforeCheck.error}` });
  }
  const afterCheck = validateConfinedWorkspaceMediaPath(val.afterPath, MEDIACOMPARE_ALLOWED_EXTENSIONS);
  if (!afterCheck.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `afterPath: ${afterCheck.error}` });
  }
  if (containsUnsafeHtmlOrScript(val)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'MediaCompare contains disallowed HTML or script' });
  }
});

export type MediaCompareProps = z.infer<typeof mediaComparePropsSchema>;

export function GenMediaCompareWidget({
  props,
  env,
  locale,
}: {
  props: MediaCompareProps;
  env: SurfaceEnv;
  locale: WorkbenchLocale;
}) {
  const sliderId = useId();
  const groupLabelId = useId();
  const [mode, setMode] = useState<'split' | 'side-by-side'>(props.defaultMode ?? 'split');
  const [splitPct, setSplitPct] = useState<number>(50);
  const [beforeError, setBeforeError] = useState(false);
  const [afterError, setAfterError] = useState(false);

  const beforeCheck = validateConfinedWorkspaceMediaPath(props.beforePath, MEDIACOMPARE_ALLOWED_EXTENSIONS);
  const afterCheck = validateConfinedWorkspaceMediaPath(props.afterPath, MEDIACOMPARE_ALLOWED_EXTENSIONS);
  const workspaceId = typeof env.workspaceId === 'string' && env.workspaceId.trim()
    ? env.workspaceId.trim()
    : null;

  const beforeLabel = props.beforeLabel?.trim() || (locale === 'en' ? 'Before' : '对比前');
  const afterLabel = props.afterLabel?.trim() || (locale === 'en' ? 'After' : '对比后');

  if (!beforeCheck.ok || !afterCheck.ok) {
    const errText = !beforeCheck.ok ? beforeCheck.error : (!afterCheck.ok ? afterCheck.error : 'Invalid media path');
    return (
      <div
        className="wb-gen-data-fallback wb-gen-data-fallback--error"
        role="status"
        data-gen-block="MediaCompare"
        data-mediacompare-status="error"
      >
        <strong>MediaCompare</strong>
        <span>{errText}</span>
      </div>
    );
  }

  if (!workspaceId) {
    return (
      <div
        className="wb-gen-data-fallback"
        role="status"
        data-gen-block="MediaCompare"
        data-mediacompare-status="unbound"
      >
        <strong>{props.caption?.trim() || (locale === 'en' ? 'Media Comparison' : '双图对比')}</strong>
        <span>
          {locale === 'en'
            ? `Bind a workspace to compare ${beforeCheck.normalizedPath} vs ${afterCheck.normalizedPath}.`
            : `请绑定工作区以加载双图对比资产（${beforeCheck.normalizedPath} ↔ ${afterCheck.normalizedPath}）。`}
        </span>
      </div>
    );
  }

  const beforeUrl = buildConfinedWorkspaceAssetUrl(workspaceId, beforeCheck.segments);
  const afterUrl = buildConfinedWorkspaceAssetUrl(workspaceId, afterCheck.segments);

  return (
    <figure
      className="wb-gen-media-compare nodrag nopan"
      data-gen-block="MediaCompare"
      data-mediacompare-mode={mode}
    >
      <div className="wb-gen-media-compare-head">
        <span id={groupLabelId} className="wb-gen-chart-title">
          {props.caption?.trim() || `${beforeLabel} ↔ ${afterLabel}`}
        </span>
        <div
          className="wb-gen-toggle-pills"
          role="group"
          aria-labelledby={groupLabelId}
        >
          <button
            type="button"
            className={`wb-gen-toggle-btn${mode === 'split' ? ' is-active' : ''}`}
            aria-pressed={mode === 'split'}
            data-mediacompare-toggle="split"
            onClick={(event) => {
              event.stopPropagation();
              setMode('split');
            }}
          >
            {locale === 'en' ? 'Split Slider' : '分屏滑块'}
          </button>
          <button
            type="button"
            className={`wb-gen-toggle-btn${mode === 'side-by-side' ? ' is-active' : ''}`}
            aria-pressed={mode === 'side-by-side'}
            data-mediacompare-toggle="side-by-side"
            onClick={(event) => {
              event.stopPropagation();
              setMode('side-by-side');
            }}
          >
            {locale === 'en' ? 'Side-by-Side' : '并排对比'}
          </button>
        </div>
      </div>

      {mode === 'split' ? (
        <>
          <div
            className="wb-gen-media-split-stage"
            style={{ '--wb-media-split': `${splitPct}%` } as CSSProperties}
          >
            <img
              src={beforeUrl}
              alt={beforeLabel}
              loading="lazy"
              className="wb-gen-media-img wb-gen-media-img--before"
              onError={() => setBeforeError(true)}
            />
            <div className="wb-gen-media-after-layer">
              <img
                src={afterUrl}
                alt={afterLabel}
                loading="lazy"
                className="wb-gen-media-img wb-gen-media-img--after"
                onError={() => setAfterError(true)}
              />
            </div>
            <div className="wb-gen-media-divider" aria-hidden="true" />
            <span className="wb-gen-media-pill wb-gen-media-pill--before">{beforeLabel}</span>
            <span className="wb-gen-media-pill wb-gen-media-pill--after">{afterLabel}</span>
          </div>
          <div className="wb-gen-media-slider-bar">
            <label htmlFor={sliderId} className="wb-gen-media-slider-label">
              {locale === 'en' ? 'Comparison split position' : '分屏对比位置'}
            </label>
            <input
              id={sliderId}
              type="range"
              min={0}
              max={100}
              step={1}
              value={splitPct}
              className="wb-gen-media-slider"
              aria-valuetext={
                locale === 'en'
                  ? `${splitPct}% ${beforeLabel}, ${100 - splitPct}% ${afterLabel}`
                  : `${beforeLabel} ${splitPct}%，${afterLabel} ${100 - splitPct}%`
              }
              onChange={(event) => {
                setSplitPct(Number(event.target.value));
              }}
            />
            <output htmlFor={sliderId} className="wb-gen-media-slider-value">
              {splitPct}%
            </output>
          </div>
        </>
      ) : (
        <div className="wb-gen-media-side-grid">
          <div className="wb-gen-media-side-cell">
            <span className="wb-gen-subtitle">{beforeLabel}</span>
            <img
              src={beforeUrl}
              alt={beforeLabel}
              loading="lazy"
              className="wb-gen-media-img"
              onError={() => setBeforeError(true)}
            />
          </div>
          <div className="wb-gen-media-side-cell">
            <span className="wb-gen-subtitle">{afterLabel}</span>
            <img
              src={afterUrl}
              alt={afterLabel}
              loading="lazy"
              className="wb-gen-media-img"
              onError={() => setAfterError(true)}
            />
          </div>
        </div>
      )}

      {(beforeError || afterError) ? (
        <p role="status" className="wb-gen-viewport3d-notice wb-gen-viewport3d-notice--error" data-mediacompare-status="load-error">
          {locale === 'en'
            ? 'One or more confined workspace images could not be loaded.'
            : '部分工作区对比图像未能加载，请检查相对路径是否存在。'}
        </p>
      ) : null}

      {props.caption ? (
        <figcaption className="wb-gen-media-caption">{props.caption}</figcaption>
      ) : null}
    </figure>
  );
}
