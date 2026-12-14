# dsh-workspace-roots

Attach extra directories to a DSH workspace. They become ordinary writable roots, so the agent reads, writes and runs commands in all of them with the native tools.

![the dialog](docs/preview.png)

## What it does

- The panel lists the workspace's own directory as **主要** (not removable) plus the directories you attach.
- `＋ 添加文件夹` opens the host's folder dialog; `×` removes a row. **Saving writes the list; cancelling discards it.**
- Attaching is per workspace: another workspace sees none of it.
- The agent gets a `Linked folders` section listing the attached paths, so it can address them by absolute path.

## What it does not do

- It does not intercept `read`, `write`, `edit`, `bash` or `pwsh`, and does not replace a shipped provider. Roots are registered through the harness's own per-session seam (`sandboxPolicy.registerWritableRoot`), so a `read-only` session stays read-only.
- It does not add the attached directories to the Files tree, the `@` menu, or `AGENTS.md`/skill discovery — those still follow the workspace root.
- On Windows, only the harness file tools honour extra roots; process permissions are unchanged.

## Requirements

- DeepSeek Harness `^0.3.0-rc.1` (declared in `engines.dsh`; a newer minor is refused on purpose rather than loading half-working).
- Node.js ≥ 20.

## Install

From the Plugins page (**Add plugin**), the CLI, or the agent tool:

```text
dsh plugin --profile <profile> add dsh-workspace-roots
```

```text
plugin_manager install_bundle target: dsh-workspace-roots
```

Restart the application after installing: the host module is imported at boot.

## Use

| Where | What |
| --- | --- |
| Composer tool row | `📁 关联目录 ›` — opens the dialog for the current session's workspace |
| Workspace row `⋯` menu | `编辑` — opens the same dialog without entering a session first |

The list is stored under `<DSH_HOME>/storages/workspace-roots/`, one file per workspace, carrying a schema version. A store written by a newer schema is refused instead of reinterpreted.

## Verification status

Behaviour is covered by `node --test test/host.test.mjs test/client.test.mjs` (18 assertions: registration, skipped missing directories, schema refusal, the native picker path, the menu row, the dialog's save/cancel and outside-click behaviour).

**Not yet verified end to end on a real machine**: writing into an attached directory under `workspace-write`. Until that runs, treat the write path as unproven.

## License

MIT
