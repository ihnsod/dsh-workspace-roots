# dsh-workspace-roots

Attach extra directories to a DSH workspace, and let the agent read, write and run commands in all of them with the native tools.

English | [中文](README.zh.md)

## What it does

A workspace in DSH is one directory. This plugin adds more: the panel lists the workspace's own directory as the primary root, plus whatever else you attach. Every attached directory becomes an ordinary writable root, so `read`, `write`, `edit`, `apply_patch`, `bash` and `pwsh` work there without a wrapper.

- **Per workspace.** Another workspace sees none of it, and cannot write there.
- **Saved explicitly.** Editing the list and saving writes it; cancelling discards it. A click outside the dialog only arms it — a second click closes it.
- **Visible to the model.** The agent gets a `Linked folders` section listing the attached paths, so it can address them by absolute path instead of guessing.
- **Missing directories are skipped.** A directory deleted after it was attached is left out of the grants and marked in the dialog instead of failing every confined call.

## What it does not do

- It does not intercept `read`, `write`, `edit`, `bash` or `pwsh`, and does not disable or replace a shipped provider. Roots are registered through the harness's own per-session seam (`sandboxPolicy.registerWritableRoot`), so a `read-only` session stays read-only, and uninstalling restores the stock behaviour exactly.
- It does not add attached directories to the Files tree, the `@` menu, or `AGENTS.md` / skill discovery. Those still follow the workspace root.
- It does not run on Windows process permissions: only the harness file tools honour extra roots there.

## Requirements

- DeepSeek Harness `^0.3.0-rc.1`, declared in `engines.dsh`. A newer minor release is refused rather than loaded half-working.
- Node.js ≥ 20.

## Install

From the Plugins page (**Add plugin**), the CLI, or the agent tool:

```sh
dsh plugin --profile <profile> add dsh-workspace-roots
```

```text
plugin_manager install_bundle target: dsh-workspace-roots
```

Restart the application after installing: the host module is imported at boot.

## Use

| Where | What |
| --- | --- |
| Composer tool row | `关联目录 ›` — opens the dialog for the current session's workspace |
| Workspace row `⋯` menu | `编辑` — opens the same dialog without entering a session first |

Inside the dialog, `添加文件夹` opens the host's folder chooser, and `×` removes a row. The primary root has no `×`.

## Storage

One JSON file per workspace under `<DSH_HOME>/storages/workspace-roots/`, carrying a schema version. A store written by a newer schema is refused instead of reinterpreted, so downgrading cannot silently corrupt it.

## Verification status

Covered by `node --test test/host.test.mjs test/client.test.mjs` — 18 assertions including grant registration, skipped missing directories, schema refusal, the native picker path, the workspace menu row, and the dialog's save / cancel / outside-click behaviour.

**Not verified end to end**: writing into an attached directory under a real `workspace-write` session. Until that runs on a machine, treat the write path as unproven.

## License

MIT
