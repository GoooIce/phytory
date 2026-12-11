/**
 * Shared presentational `/` skill and `@` mention autocomplete popups for both
 * Session Mode (`SessionChatPane.tsx`) and Canvas Mode (`ResearchCanvasDraftInput.tsx`).
 *
 * Keeps ARIA listbox/option wiring, 3-group skill structure (methodology,
 * research-action, collapsible global), invocationPolicy badges, unready dataset
 * Settings deep-links, retry affordances, and hover/click behavior 100% unified.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import {
  localizeMentionCategoryLabel,
  type CanvasMentionCandidate,
  type MentionAutocompleteOption,
  type WorkspaceMentionCandidate,
} from './canvas-mention-autocomplete.ts';
import type { GroupedSlashSkills, SlashSkillGroup } from './canvas-slash-skills.ts';
import { isSlashSkillUnready } from './composer-interaction-engine.ts';
import type { DshSkillOption } from './host-bridge.ts';
import type { HostSkillsFetchStatus } from './host-turn-runtime.ts';
import type { WorkbenchLocale } from './settings.ts';

export interface ComposerSlashSkillPopupProps {
  scope: 'canvas' | 'session';
  ownerId: string;
  menuId: string;
  locale?: WorkbenchLocale;
  floating?: boolean;
  maxHeightPx?: number;
  groupedSkills: GroupedSlashSkills;
  skillsCount: number;
  skillsStatus: HostSkillsFetchStatus;
  slashQuery: string;
  globalExpanded: boolean;
  safeActiveSkillIndex: number;
  onHoverIndex: (index: number) => void;
  onSelectSkill: (skill: DshSkillOption) => void;
  onToggleGlobal: () => void;
  onRetryLoad: () => void;
  onOpenDatasetSettings: () => void;
}

const EN_SLASH_GROUP_LABELS: Record<SlashSkillGroup['id'], string> = {
  methodology: 'Methodology skills',
  'research-action': 'Research skills',
  project: 'Phytory skills',
  global: 'More workspace & global skills',
};

function formatGroupCount(count: number, isEn: boolean): string {
  return isEn ? ` (${count})` : `（${count}）`;
}

function localizedSlashGroupLabel(group: SlashSkillGroup, isEn: boolean): string {
  return isEn ? EN_SLASH_GROUP_LABELS[group.id] : group.label;
}

export function ComposerSlashSkillPopup({
  scope,
  ownerId,
  menuId,
  locale = 'zh',
  floating = false,
  maxHeightPx,
  groupedSkills,
  skillsCount,
  skillsStatus,
  slashQuery,
  globalExpanded,
  safeActiveSkillIndex,
  onHoverIndex,
  onSelectSkill,
  onToggleGlobal,
  onRetryLoad,
  onOpenDatasetSettings,
}: ComposerSlashSkillPopupProps) {
  const isEn = locale === 'en';
  const isSession = scope === 'session';
  const methodologyCount = groupedSkills.methodologyGroup.items.length;
  const researchCount = groupedSkills.researchActionGroup.items.length;
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (safeActiveSkillIndex < 0 || !menuRef.current) return;
    const targetId = `${menuId}-opt-${safeActiveSkillIndex}`.replace(/["\\]/g, '\\$&');
    const activeEl = menuRef.current.querySelector<HTMLElement>(`[id="${targetId}"]`);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [menuId, safeActiveSkillIndex]);

  const className = isSession
    ? 'wb-skill-menu wb-skill-menu--session'
    : `wb-skill-menu${floating ? ' wb-skill-menu--floating' : ''} nodrag nopan nowheel`;

  return (
    <div
      ref={menuRef}
      id={menuId}
      className={className}
      style={floating && maxHeightPx !== undefined ? { maxHeight: `${maxHeightPx}px` } : undefined}
      role="listbox"
      aria-label={isEn ? 'Select slash skill' : '选择斜杠技能'}
      data-slash-skill-menu={ownerId}
      data-session-slash-popup={isSession ? '' : undefined}
    >
      {methodologyCount > 0 ? (
        <div className="wb-skill-group" data-slash-group="methodology">
          <div className="wb-skill-group-head">
            {localizedSlashGroupLabel(groupedSkills.methodologyGroup, isEn)}{formatGroupCount(methodologyCount, isEn)}
          </div>
          {groupedSkills.methodologyGroup.items.map((skill, idx) => (
            <button
              key={skill.name}
              id={`${menuId}-opt-${idx}`}
              type="button"
              role="option"
              aria-selected={safeActiveSkillIndex === idx}
              className={`wb-skill-option${safeActiveSkillIndex === idx ? ' is-active' : ''}`}
              data-slash-option={skill.name}
              data-session-slash-option={isSession ? skill.name : undefined}
              data-slash-role="methodology"
              data-slash-policy={skill.invocationPolicy ?? 'user-only'}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onHoverIndex(idx)}
              onClick={() => onSelectSkill(skill)}
            >
              <code>/{skill.name}</code>
              <span title={skill.description}>
                {skill.description || (isEn ? 'Methodology skill' : (skill.titleZh || '方法论编排技能'))}
              </span>
              <small className={`wb-skill-policy-tag is-${skill.invocationPolicy ?? 'user-only'}`}>
                {skill.invocationPolicy === 'composable'
                  ? (isEn ? 'Composable' : '可组合')
                  : (isEn ? 'Manual' : '仅人工')}
              </small>
            </button>
          ))}
        </div>
      ) : null}

      {researchCount > 0 ? (
        <div className="wb-skill-group" data-slash-group="research-action">
          <div className="wb-skill-group-head">
            {localizedSlashGroupLabel(groupedSkills.researchActionGroup, isEn)}{formatGroupCount(researchCount, isEn)}
          </div>
          {groupedSkills.researchActionGroup.items.map((skill, rIdx) => {
            const optionIndex = methodologyCount + rIdx;
            const unready = isSlashSkillUnready(skill);
            const missingSlots = skill.missingDatasetSlots?.join(isEn ? ', ' : '、') ?? '';
            if (unready) {
              return (
                <div
                  key={skill.name}
                  className="wb-skill-option-row is-unready"
                  data-slash-unready-row={skill.name}
                  data-session-slash-unready-row={isSession ? skill.name : undefined}
                >
                  <button
                    id={`${menuId}-opt-${optionIndex}`}
                    type="button"
                    role="option"
                    aria-selected={safeActiveSkillIndex === optionIndex}
                    aria-disabled="true"
                    disabled
                    className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''} is-disabled`}
                    data-slash-option={skill.name}
                    data-session-slash-option={isSession ? skill.name : undefined}
                    data-slash-role="research-action"
                    data-slash-policy={skill.invocationPolicy ?? 'user-only'}
                    data-slash-dataset-ready="false"
                    data-skill-unready="true"
                    title={isEn
                      ? `Bind dataset in Settings first (missing: ${missingSlots || 'unbound'})`
                      : `需先在设置页完成数据集绑定（缺失槽位：${missingSlots || '未绑定'}）`}
                  >
                    <code>/{skill.name}</code>
                    <span title={skill.description}>
                      {isEn
                        ? `Dataset required · bind in Settings${missingSlots ? ` (${missingSlots})` : ''}`
                        : `未就绪 · 请前往设置页绑定数据集${missingSlots ? `（${missingSlots}）` : ''}`}
                    </span>
                    <small className="wb-skill-policy-tag is-unready">
                      {isEn ? 'Bind dataset' : '需绑定数据'}
                    </small>
                  </button>
                  <button
                    type="button"
                    className="wb-slash-bind-btn"
                    data-slash-open-settings={skill.name}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={onOpenDatasetSettings}
                  >
                    {isEn ? 'Bind dataset' : '数据集绑定'}
                  </button>
                </div>
              );
            }
            return (
              <button
                key={skill.name}
                id={`${menuId}-opt-${optionIndex}`}
                type="button"
                role="option"
                aria-selected={safeActiveSkillIndex === optionIndex}
                className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''}`}
                data-slash-option={skill.name}
                data-session-slash-option={isSession ? skill.name : undefined}
                data-slash-role="research-action"
                data-slash-policy={skill.invocationPolicy ?? 'user-only'}
                data-slash-dataset-ready="true"
                title={skill.description}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHoverIndex(optionIndex)}
                onClick={() => onSelectSkill(skill)}
              >
                <code>/{skill.name}</code>
                <span title={skill.description}>
                  {skill.description || (isEn ? 'Research skill' : (skill.titleZh || '科研专项技能'))}
                </span>
                <small className={`wb-skill-policy-tag is-${skill.invocationPolicy ?? 'user-only'}`}>
                  {skill.invocationPolicy === 'composable'
                    ? (isEn ? 'Composable' : '可组合')
                    : (isEn ? 'Manual' : '仅人工')}
                </small>
              </button>
            );
          })}
        </div>
      ) : null}

      {groupedSkills.globalGroup.items.length > 0 ? (
        <div className="wb-skill-group" data-slash-group="global">
          <button
            type="button"
            className="wb-skill-group-toggle"
            data-slash-toggle-global=""
            aria-expanded={globalExpanded}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onToggleGlobal}
          >
            <span>
              {localizedSlashGroupLabel(groupedSkills.globalGroup, isEn)}{formatGroupCount(groupedSkills.globalGroup.items.length, isEn)}
            </span>
            <span>{globalExpanded ? (isEn ? 'Collapse' : '收起') : (isEn ? 'Expand' : '展开')}</span>
          </button>
          {globalExpanded ? groupedSkills.globalGroup.items.map((skill, gIdx) => {
            const optionIndex = methodologyCount + researchCount + gIdx;
            return (
              <button
                key={skill.name}
                id={`${menuId}-opt-${optionIndex}`}
                type="button"
                role="option"
                aria-selected={safeActiveSkillIndex === optionIndex}
                className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''}`}
                data-slash-option={skill.name}
                data-session-slash-option={isSession ? skill.name : undefined}
                data-slash-role="global"
                data-slash-policy={skill.invocationPolicy ?? 'composable'}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHoverIndex(optionIndex)}
                onClick={() => onSelectSkill(skill)}
              >
                <code>/{skill.name}</code>
                <span title={skill.description}>
                  {skill.description || (isEn ? 'Workspace / global skill' : '工作区/全局技能')}
                </span>
              </button>
            );
          }) : null}
        </div>
      ) : null}

      {groupedSkills.totalCount === 0 ? (
        <div className="wb-skill-empty" data-slash-empty-status={skillsStatus}>
          {skillsStatus === 'loading' || skillsStatus === 'idle' ? (
            <span>{isEn ? 'Loading available skills…' : '正在加载可用技能…'}</span>
          ) : skillsCount > 0 && slashQuery ? (
            <span>
              {isEn ? `No matching skills for "${slashQuery}"` : `未匹配到技能「${slashQuery}」`}
            </span>
          ) : skillsStatus === 'unavailable' ? (
            <>
              <span>
                {isEn
                  ? 'Local skills catalog unavailable (restart or bind a workspace; you can still type /lit-review directly)'
                  : '本地技能目录暂不可用（请重启应用或绑定工作区；仍可直接输入 /lit-review 等禾络技能命令发送）'}
              </span>
              <button
                type="button"
                className="wb-skill-empty-retry"
                data-slash-retry-btn=""
                onMouseDown={(event) => event.preventDefault()}
                onClick={onRetryLoad}
              >
                {isEn ? 'Retry' : '重试加载'}
              </button>
            </>
          ) : (
            <span>{isEn ? 'No matching skills' : '未匹配到可用技能'}</span>
          )}
        </div>
      ) : skillsStatus === 'unavailable' ? (
        <div className="wb-skill-empty wb-skill-empty--footer" data-slash-empty-status="unavailable">
          <span>
            {isEn
              ? 'Host skill discovery unavailable; showing built-in catalog'
              : '宿主技能目录暂不可用（当前显示内置目录）'}
          </span>
          <button
            type="button"
            className="wb-skill-empty-retry"
            data-slash-retry-btn=""
            onMouseDown={(event) => event.preventDefault()}
            onClick={onRetryLoad}
          >
            {isEn ? 'Retry' : '重试加载'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export interface ComposerMentionPopupProps {
  scope: 'canvas' | 'session';
  ownerId: string;
  menuId: string;
  locale?: WorkbenchLocale;
  floating?: boolean;
  maxHeightPx?: number;
  workspaceId?: string | null;
  mentionQuery: string;
  extraMentionOptions: readonly CanvasMentionCandidate[];
  workspaceMentionOptions: readonly WorkspaceMentionCandidate[];
  workspaceLoading: boolean;
  safeActiveMentionIndex: number;
  onHoverIndex: (index: number) => void;
  onSelectOption: (option: MentionAutocompleteOption) => void;
  renderWorkspaceItemAccessory?: (item: WorkspaceMentionCandidate) => ReactNode;
}

export function ComposerMentionPopup({
  scope,
  ownerId,
  menuId,
  locale = 'zh',
  floating = false,
  maxHeightPx,
  workspaceId,
  mentionQuery,
  extraMentionOptions,
  workspaceMentionOptions,
  workspaceLoading,
  safeActiveMentionIndex,
  onHoverIndex,
  onSelectOption,
  renderWorkspaceItemAccessory,
}: ComposerMentionPopupProps) {
  const isEn = locale === 'en';
  const isSession = scope === 'session';
  const hasWorkspace = Boolean(typeof workspaceId === 'string' && workspaceId.trim());
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (safeActiveMentionIndex < 0 || !menuRef.current) return;
    const targetId = `${menuId}-opt-${safeActiveMentionIndex}`.replace(/["\\]/g, '\\$&');
    const activeEl = menuRef.current.querySelector<HTMLElement>(`[id="${targetId}"]`);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [menuId, safeActiveMentionIndex]);

  const className = isSession
    ? 'wb-mention-menu wb-mention-menu--session'
    : `wb-mention-menu${floating ? ' wb-mention-menu--floating' : ''} nodrag nopan nowheel`;

  return (
    <div
      ref={menuRef}
      id={menuId}
      className={className}
      style={floating && maxHeightPx !== undefined ? { maxHeight: `${maxHeightPx}px` } : undefined}
      role="listbox"
      aria-label={isSession
        ? (isEn ? 'Select workspace file reference' : '选择工作区文件引用')
        : (isEn ? 'Select canvas reference or workspace file' : '选择画布引用资料或工作区文件')}
      data-mention-menu={ownerId}
      data-session-mention-popup={isSession ? '' : undefined}
    >
      {extraMentionOptions.length > 0 ? (
        <div className="wb-skill-group" data-mention-group="canvas">
          <div className="wb-skill-group-head">
            {isEn
              ? `Canvas nodes (${extraMentionOptions.length})`
              : `画布已有节点（${extraMentionOptions.length}）`}
          </div>
          {extraMentionOptions.map((item, idx) => (
            <div className="wb-mention-row" key={`canvas:${item.nodeId}`}>
              <button
                id={`${menuId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={safeActiveMentionIndex === idx}
                className={`wb-mention-option${safeActiveMentionIndex === idx ? ' is-active' : ''}`}
                data-mention-option-canvas={item.nodeId}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelectOption(item)}
              >
                <span
                  className={`wb-mention-kind-tag${item.status === 'missing' ? ' is-missing' : item.status === 'local-preview' ? ' is-local-preview' : ''}`}
                >
                  {isEn ? localizeMentionCategoryLabel(item.category, 'en') : item.categoryLabel}
                </span>
                <span className="wb-mention-title" title={item.title}>{item.title}</span>
                {item.subtitle ? (
                  <span className="wb-mention-sub" title={item.subtitle}>{item.subtitle}</span>
                ) : null}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="wb-skill-group" data-mention-group="workspace">
        <div className="wb-skill-group-head">
          {isSession
            ? (isEn ? 'Workspace files (@)' : '工作区文件引用 (@)')
            : (isEn ? 'Workspace files (inserts @path only)' : '工作区文件（插入纯 @path，不自动建卡）')}
          {hasWorkspace && workspaceMentionOptions.length > 0 ? formatGroupCount(workspaceMentionOptions.length, isEn) : ''}
        </div>
        {!hasWorkspace ? (
          <div className="wb-skill-empty" data-mention-workspace-unbound="">
            <span>
              {isEn
                ? 'Bind a local workspace to search and reference files here'
                : '绑定本地工作区后，可在此直接检索并引用工作区文件'}
            </span>
          </div>
        ) : workspaceLoading && workspaceMentionOptions.length === 0 ? (
          <div className="wb-skill-empty" data-mention-workspace-loading="">
            {isEn ? 'Searching workspace files…' : '正在检索工作区文件…'}
          </div>
        ) : workspaceMentionOptions.length > 0 ? (
          workspaceMentionOptions.map((item, wIdx) => {
            const optionIndex = extraMentionOptions.length + wIdx;
            return (
              <div className="wb-mention-row" key={`ws:${item.kind}:${item.path}`}>
                <button
                  id={`${menuId}-opt-${optionIndex}`}
                  type="button"
                  role="option"
                  aria-selected={safeActiveMentionIndex === optionIndex}
                  className={`wb-mention-option${safeActiveMentionIndex === optionIndex ? ' is-active' : ''}`}
                  data-mention-option-workspace={item.path}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => onHoverIndex(optionIndex)}
                  onClick={() => onSelectOption(item)}
                >
                  <span className="wb-mention-kind-tag">
                    {item.kind === 'directory' ? (isEn ? 'Dir' : '目录') : (isEn ? 'File' : '文件')}
                  </span>
                  <code className="wb-mention-title" title={item.path}>{item.path}</code>
                  {item.sizeLabel ? <span className="wb-mention-sub wb-tabular">{item.sizeLabel}</span> : null}
                </button>
                {renderWorkspaceItemAccessory ? renderWorkspaceItemAccessory(item) : null}
              </div>
            );
          })
        ) : (
          <div className="wb-skill-empty" data-mention-workspace-empty="">
            {mentionQuery
              ? (isEn ? `No workspace files matching "${mentionQuery}"` : `未匹配到工作区文件「${mentionQuery}」`)
              : (isEn ? 'No referenceable files in this workspace' : '当前工作区暂无可引用文件')}
          </div>
        )}
      </div>
    </div>
  );
}
