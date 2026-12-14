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

## 环境依赖与限制

| 依赖 | 说明 |
| --- | --- |
| DeepSeek Harness | `^0.3.0-rc.1`，写在 `engines.dsh`，具体窗口与更高次版本的行为见[版本兼容](#版本兼容)。 |
| Node.js | ≥ 20（宿主侧只用到 `node:fs`、`node:fs/promises`、`node:crypto`、`node:os`、`node:path`、`node:child_process` 和 `AbortController`）。 |
| 运行期服务 | `sandboxPolicy`（必需，缺了插件保持惰性）、`webServer`（HTTP 路由）、`systemPrompt`（模型可见清单）、`workspaceRegistry`（保存时的归属校验与标题）。在组合层面都是可选项，缺哪个只关掉对应功能。 |
| 平台 | 在 macOS 上验证过。Linux 与 Windows 走同一套代码路径，但没有端到端跑过。**Windows 上只有 harness 的文件工具**认额外可写根——进程权限不变，这是 DSH 自身的行为，不是本插件造成的。 |
| 文件夹选择器 | 有 native 选择器时，「添加文件夹」调起系统对话框。只有 `browse` 后端的组合没有系统对话框，这一行会变成绝对路径输入框；此时选择器路由返回 `409`。 |
| 存储 | `<DSH_HOME>/storages/workspace-roots/<sha256(工作区).slice(0,32)>.json`，`DSH_HOME` 默认 `~/.dsh`。每个工作区一个文件，经临时文件 + rename 落盘。 |
| 网络 | 插件不发起任何对外请求。 |
| 权限 | 不以 root 运行，安装时不执行任何构建脚本。 |

## 版本兼容

`engines.dsh` 声明了这份代码写就时的 DSH 窗口：`^0.3.0-rc.1`。用 DSH 自己的解析函数验证，含义是：

| DSH 版本 | 结果 |
| --- | --- |
| `0.3.0-rc.1` … 任意 `0.3.x` | 加载 |
| `0.4.0-rc.1` 及更高次版本 | 加载时被拒绝，并给出未满足要求的说明 |
| 低于 `0.3.0-rc.1` | 拒绝 |

窗口是刻意收窄的。本插件依赖四个接缝——`sandboxPolicy.registerWritableRoot`、`systemPrompt.context`、`webServer.register`，以及客户端的 `slots`——而 DSH 的次版本升级可能改掉其中任何一个。接缝变了还照常加载，不会在调用点报错；它会**什么都不授权**，目录列表悄悄失效，这比拒绝启动更糟。

要在更高的次版本上使用：先验证四个接缝，再放宽范围并发版。实在要跑，DSH 允许对某一个精确的插件版本放行（`dsh plugin allow-version` 或插件管理器），每次放行都会被记录。

除版本门槛之外，插件启动时会逐个检查接缝，缺哪一个就打一行明确的错误日志——API 改名会以消息的形式暴露，而不是无声失效。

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

每个工作区一个 JSON 文件，放在 `<DSH_HOME>/storages/workspace-roots/`，文件内带 schema 版本。读到更高版本的 schema 会同时拒绝读取和写入，所以降级既不能强行解读、也不能覆盖它。

## 验证状态

行为由 `node --test test/host.test.mjs test/client.test.mjs` 覆盖，共 24 条断言：授权注册、跳过不存在的目录、schema 拒绝、系统选择器路径、工作区菜单项、对话框的保存 / 取消 / 点击外部行为、目录消失后被剔除出模型可见清单、更高版本 store 在保存后原样保留、格式错误的 `folders` 被拒绝、同一工作区的不同写法落到同一份存储。

只有真实沙箱才能证明的四条路径，已于 2026-12-14 在 macOS 上用一次性 profile 跑通（`dsh headless`，策略 `workspace-write`，工作区外挂一个关联目录）：

| 检查 | 结果 |
| --- | --- |
| `write` 工具写入关联目录 | 写入 `from-write.txt`（`write-ok`） |
| `bash` 写入关联目录 | 写入 `from-bash.txt`（`bash-ok`） |
| 另一个工作区写它的关联目录 | 被拒绝（`Operation not permitted`，未产生文件） |
| 从列表移除后再写同一目录 | 被拒绝（`Operation not permitted`，未产生文件） |

**仍未验证**：在会话运行期间撤销目录。路由会对活跃会话重新同步，释放逻辑也有单元测试覆盖，但没有用交互式会话实际走过一遍。

## 许可证

MIT
