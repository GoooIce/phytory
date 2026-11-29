# 便携交接包信封结构（`phytory-handoff/1`）

## 必需字段

- `id`：交接包短标识（如 `ho-a1b2c3d4`）。
- `schema_version`：固定为 `phytory-handoff/1`。
- `storage_tier`：`runtime`（默认 `.phytory/runtime/handoffs/`）、`artifact`（显式归档到 `.phytory/artifacts/handoffs/`）或 `tmpdir`（未绑定工作区或导出副本）。
- `Suggested skills`：至少 1 项规范禾络技能名称及原因；历史上提及 `claude-handoff` 时统一归一化为 `handoff`。
- `Context Pointers`：稀疏指针列表（`work-item`、`wiki`、`file`、`node`、`session`、`artifact`），严禁倾倒原始对话长流水。

## 宿主确定性脱敏范围

在落盘与导出前，宿主自动遮蔽以下内容：

- API 密钥、个人访问令牌与 `Authorization: Bearer / Basic` 认证头（替换为 `<REDACTED_SECRET>`）。
- 环境变量或键值对里的 `API_KEY`、`SECRET`、`TOKEN`、`PASSWORD` 赋值。
- 私网 IPv4 地址及 `.local` 局域网主机名（替换为 `<REDACTED_HOST>`）。
- 本机用户绝对路径（替换为 `<LOCAL_PATH>`）。
