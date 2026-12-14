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

## Requirements and environment

| Requirement | Detail |
| --- | --- |
| DeepSeek Harness | `^0.3.0-rc.1`, declared in `engines.dsh` — see [Version compatibility](#version-compatibility) for the exact window and what a newer minor does. |
| Node.js | ≥ 20 (the host half uses only `node:fs`, `node:fs/promises`, `node:crypto`, `node:os`, `node:path`, `node:child_process` and `AbortController`). |
| Runtime services | `sandboxPolicy` (required — the plugin stays inert without it), `webServer` (the HTTP route), `systemPrompt` (the model-facing list), `workspaceRegistry` (the save guard and titles). Each is optional at composition level: a missing one disables only that part. |
| Platform | Verified on macOS. Linux and Windows share the same code paths but have not been run end to end. On **Windows only the harness file tools** honour extra roots — process permissions are unchanged by DSH itself, not by this plugin. |
| Folder chooser | With a native picker the add row opens the host's OS dialog. A composition exposing only the `browse` backend has no OS dialog, so the row becomes an absolute-path input instead; the picker route then answers `409`. |
| Storage | `<DSH_HOME>/storages/workspace-roots/<sha256(workspace).slice(0,32)>.json`; `DSH_HOME` defaults to `~/.dsh`. One file per workspace, written through a temp file and a rename. |
| Network | The plugin makes no outbound request. |
| Permissions | Nothing runs as root and no build script executes on install. |

## Version compatibility

`engines.dsh` declares the DSH window this build was written against: `^0.3.0-rc.1`. Checked with DSH's own resolver, that means:

| DSH version | Result |
| --- | --- |
| `0.3.0-rc.1` … any `0.3.x` | loads |
| `0.4.0-rc.1` and newer minor | refused at load, with a message naming the unmet requirement |
| older than `0.3.0-rc.1` | refused |

The window is deliberately narrow. This plugin depends on four seams — `sandboxPolicy.registerWritableRoot`, `systemPrompt.context`, `webServer.register`, and the client `slots` — and a minor DSH release may change any of them. Loading against a changed seam does not fail loudly at the call site; it grants nothing and the folder list quietly stops mattering, which is worse than refusing to start.

To run across a newer minor, verify the seams first, then widen the range and release. If you must run it anyway, DSH can be told to accept the risk for one exact plugin version with `dsh plugin allow-version` (or the plugin manager), and every use of that override is recorded.

Beyond the version gate, the plugin checks each seam at startup and logs one error line naming the part that is missing, so a renamed API shows up as a message rather than as silence.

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

One JSON file per workspace under `<DSH_HOME>/storages/workspace-roots/`, carrying a schema version. A store written by a newer schema is refused for both reading and writing, so a downgrade can neither reinterpret nor overwrite it.

## Verification status

Behaviour is covered by `node --test test/host.test.mjs test/client.test.mjs` — 24 assertions including grant registration, skipped missing directories, schema refusal, the native picker path, the workspace menu row, the dialog's save / cancel / outside-click behaviour, a pruned folder leaving the model-facing list, a newer-schema store surviving a save, a malformed `folders` field being refused, and one workspace resolving to one store across path spellings.

The four paths that only a real sandbox can prove were run end to end on macOS (2026-12-14), in a throwaway profile booted with `dsh headless` under `workspace-write`, whose workspace had one attached directory outside it:

| Check | Result |
| --- | --- |
| `write` tool into an attached directory | wrote `from-write.txt` (`write-ok`) |
| `bash` into an attached directory | wrote `from-bash.txt` (`bash-ok`) |
| a second workspace writing the first one's attached directory | denied (`Operation not permitted`, no file created) |
| writing the same directory after removing it from the list | denied (`Operation not permitted`, no file created) |

What is still not exercised: revoking a folder *while a session is running*. The route re-syncs live sessions and the unit tests cover the release, but no interactive session was driven through it.

## License

MIT
