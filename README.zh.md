# dsh-workspace-roots

给一个 DSH 工作区关联更多目录，让 Agent 用原生工具在这些目录里读、写、执行命令。

[English](README.md) | 中文

## 它做什么

DSH 里一个工作区就是一个目录。这个插件再加上几个：面板把工作区自己的目录列为主目录，其余是你关联的目录，每个都会成为普通的可写根，`read`、`write`、`edit`、`apply_patch`、`bash`、`pwsh` 直接就能用，不需要任何包装。

- **按工作区生效。** 别的工作区看不到这些目录，也写不进去。
- **显式保存。** 改完列表点保存才写入，点取消就丢弃。点对话框外部只会「上膛」，再点一次才关闭，误触不会丢掉正在编辑的内容。
- **模型可见。** Agent 会拿到一段 `Linked folders` 清单，列出所有关联路径的绝对路径，不用猜。
- **目录消失不会拖垮会话。** 关联后被删掉的目录会从授权里剔除、在对话框里标出来，而不是让每次受限调用都失败。

## 它不做什么

- **不拦截** `read`、`write`、`edit`、`bash`、`pwsh`，也不禁用、不替换任何官方 provider。这些根通过 harness 自带的「按会话注册可写目录」接缝（`sandboxPolicy.registerWritableRoot`）生效，所以只读会话仍然是只读，卸载后行为完全恢复原样。
- **不把**关联目录加进文件树、`@` 菜单，也不影响 `AGENTS.md` 与 skill 的发现——那些仍然以工作区根为准。
- **不影响** Windows 的进程权限：那里只有 harness 的文件工具认额外可写根。

## 环境要求

- DeepSeek Harness `^0.3.0-rc.1`，写在 `engines.dsh` 里。更高的次版本会被明确拒绝加载，而不是半残地跑起来。
- Node.js ≥ 20。

## 安装

插件页的 **Add plugin**、命令行，或 Agent 工具都可以：

```sh
dsh plugin --profile <profile> add dsh-workspace-roots
```

```text
plugin_manager install_bundle target: dsh-workspace-roots
```

装完需要重启应用：宿主模块在启动时导入。

## 使用

| 位置 | 作用 |
| --- | --- |
| 输入栏工具栏 | `关联目录 ›`，打开当前会话所属工作区的对话框 |
| 工作区行的 `⋯` 菜单 | `编辑`，不用先进会话就能打开同一个对话框 |

对话框里，`添加文件夹` 调起系统文件夹选择器，`×` 移除一行。主目录那一行没有 `×`。

## 存储

每个工作区一个 JSON 文件，放在 `<DSH_HOME>/storages/workspace-roots/`，文件内带 schema 版本。读到更高版本的 schema 会拒绝加载而不是强行解读，所以降级不会悄悄写坏数据。

## 验证状态

由 `node --test test/host.test.mjs test/client.test.mjs` 覆盖，共 18 条断言：授权注册、跳过不存在的目录、schema 拒绝、系统选择器路径、工作区菜单项、对话框的保存 / 取消 / 点击外部行为。

**尚未端到端验证**：在真实 `workspace-write` 会话里往关联目录写文件。这一步跑通之前，写入路径都算未证明。

## 许可证

MIT
