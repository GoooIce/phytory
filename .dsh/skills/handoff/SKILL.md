---
name: handoff
description: 生成只带上下文指针、含 Suggested skills 且经宿主确定性脱敏的便携交接包，默认存放在 .phytory/runtime/handoffs/（支持一键归档至 artifacts），并提供应用内拉起 Fresh 顶层会话续跑与导出 $TMPDIR / 复制 Markdown 双出口 (Portable redacted session handoff).
disable-model-invocation: true
user-invocable: true
---

# `/handoff` — 跨会话便携交接包

用于把当前会话的关键进度收拢成一份轻量的**便携交接包（Handoff Packet）**，换到干净的 Fresh 窗口继续工作，或者分享给其他工具与合作者。上游 `claude-handoff` 的跨工具交接能力已经统一并入本技能。

## 执行步骤

1. 提炼当前会话的**摘要（Summary）**、**当前状态（Current State）**、**下一步建议（Next Steps）**以及**上下文指针（Context Pointers）**——只留工作项 ID、百科路径、文件路径和关键节点指针，不要粘贴大段原始会话日志。
2. 给出 1–3 条 **`Suggested skills`**（例如 `/to-spec`、`/implement`、`/chief-of-staff`），并说明每条建议的衔接理由。
3. 调用宿主接口 `POST /thoughtdag/api/phytory-handoff/create`，由宿主完成确定性敏感信息脱敏（遮蔽密钥、令牌、认证头、私网地址与本机绝对路径），并按 `references/envelope-schema.md` 落盘：
   - 已绑定本地工作区时，默认落在 `.phytory/runtime/handoffs/`（被 `.phytory/.gitignore` 忽略，不污染 Git）。
   - 未绑定本地工作区时，落在 `$TMPDIR`。
   - 需要长期留档时，由用户在界面点击「归档到 `.phytory/artifacts/handoffs/`」。
4. 向用户提供两个直接出口：
   - **应用内一键续跑**：调用 `POST /thoughtdag/api/phytory-handoff/continue`，立刻拉起一个新的 Fresh 顶层会话节点，通过非阻塞溯源引用边连回原节点并自动装载交接信封。
   - **便携导出**：调用 `POST /thoughtdag/api/phytory-handoff/export` 导出脱敏 Markdown 到 `$TMPDIR`，或一键复制文本。

## 边界说明

- 交接包是一次性流转产物，不取代根目录 `GLOSSARY.md`、`docs/adr/` 或**工作区百科**。
- 严禁向人工署名账本或假设裁定账本写入任何交接状态。
