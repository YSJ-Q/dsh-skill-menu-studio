# 技能菜单（dsh-skill-menu-studio）

DeepSeek Harness 的左侧栏插件，用来管理技能的来源分类、斜杠菜单显示，以及用户/项目技能的**调用策略**：

- **分类**：按来源分为「我的 / 插件附带 / 内置」，可分别筛选；
- **显示**：显示名称（`/` 别名）、描述、显示/隐藏、顺序；
- **调用策略**（仅「我的」技能可改）：两者可用 / 仅模型 / 仅斜杠菜单 / 禁用，直接改写 SKILL.md 的 `disable-model-invocation` 与 `user-invocable`。

显示类改动只影响斜杠菜单；调用策略是真实的行为变更，会同时影响模型可见的技能目录和 `/` 菜单。**内置与插件附带的技能策略只读**，因为它们的文件属于安装目录或插件包。

仓库：<https://github.com/YSJ-Q/dsh-skill-menu-studio>

## 安装

要求：DeepSeek Harness 的 **Web GUI** profile（插件依赖 harness web server；TUI/headless profile 不会加载）。

### 从 npm 安装（发布到 npm 之后）

当前版本尚未发布到 npm，请先用下面的 GitHub 方式安装。

```bash
dsh plugin --profile <profile> add dsh-skill-menu-studio
```

或在「插件」→「添加插件」里填包名 `dsh-skill-menu-studio`。

### 从 GitHub 安装（当前可用）

- Web：左侧栏「插件」→ 右上「添加插件」→ 输入 `github:YSJ-Q/dsh-skill-menu-studio`。
- 命令行：

  ```bash
  dsh plugin --profile <profile> add github:YSJ-Q/dsh-skill-menu-studio
  ```

安装器会先用 `git ls-remote` 探测 github.com（默认 5 秒超时，且不读取 pnpm 的代理配置），通过后由 pnpm 拉取仓库并选中该 bundle。Git 安装会固定到安装时的提交，升级需重新 `add`（或先 remove 再 add）。

### 本地开发

```bash
dsh plugin --profile <profile> add <本仓库目录>
```

### 卸载

```bash
dsh plugin --profile <profile> remove dsh-skill-menu-studio
```

状态文件 `<DSH 主目录>/skill-menu-studio.json` 会保留；确认不再需要时可手动删除。调用策略写在各技能的 SKILL.md 里，卸载插件**不会**还原它们。

## 功能

| 操作 | 效果 |
|---|---|
| 分类筛选 | 列表上方按「全部 / 我的 / 插件 / 内置」筛选，并显示每类数量。「我的」再细分 用户 / 项目 / 外部。 |
| 显示 / 隐藏 | 在 `/` 菜单中移除或恢复该条目，**只影响显示**；技能仍可被模型或 `/原名` 调用。 |
| 全部显示 / 全部隐藏 | 一次处理全部可显示技能，只改显示状态，**不写任何技能文件**。 |
| 调用策略 | 四选一：两者可用、仅模型、仅斜杠菜单、禁用。禁用后模型、`/` 菜单、直接输入 `/名称` 都无法调用；这与“隐藏”不同。 |
| 斜杠命令名 | 修改菜单中的显示名称与 `/` 命令；改名为 `new-name` 后通过别名技能加载原正文。仅当技能可被用户调用时才能改名。 |
| 描述 | 编辑菜单中显示的第二行说明，编辑框预填当前文本。 |
| 顺序 | 用上移/下移调整菜单顺序；仅在列表未筛选时可调整。 |

链接规则：

- 调用策略改为“仅模型”或“禁用”时，该技能自动置为隐藏；
- 打开某行的显示开关时，会把 `user-invocable` 置为 true，并**保留** `disable-model-invocation`（禁用 → 仅用户，仅模型 → 两者可用）；
- 关闭显示（隐藏）不改变调用策略；
- 改名（别名）跟随原技能的 `user-invocable`：原技能不可被用户调用时别名失效、`/别名` 不再加载，此时也不能新改名。

## 调用策略如何写入

只修改 SKILL.md frontmatter 里的两行，其余字段、注释、正文与行尾保持不变：

| 策略 | `disable-model-invocation` | `user-invocable` |
|---|---|---|
| 两者可用 | `false` | `true` |
| 仅模型 | `false` | `false` |
| 仅斜杠菜单 | `true` | `true` |
| 禁用 | `true` | `false` |

写入流程：读取原文件 → 只替换/插入这两个键（缺省时补写）→ 写到同目录临时文件并 rename 覆盖 → 重新解析校验。frontmatter 缺失、重复键或非布尔值会被拒绝，原文件保持不动。不保留 `.bak` 备份。

可写范围与风险：

- **我的 / 用户**：`~/.dsh/skills`、`~/.agents/skills` 等，直接改你的技能文件；
- **我的 / 项目**：项目内的 `.dsh/skills`、`.agents/skills`，会修改该项目的文件（首次修改会提示）；
- **我的 / 外部**：如 `~/.codex/skills`，修改会影响其他读取该目录的工具；
- **插件附带**：profile 的 `node_modules` 下，升级插件会被覆盖，因此只读；
- **内置**：DSH 安装目录（含 `app.asar`）与虚拟 provider，只读。

## 数据保存在哪里

- 显示类设置（隐藏、别名、描述、顺序）：`<DSH 主目录>/skill-menu-studio.json`，原子写入。
- 调用策略：技能自己的 SKILL.md，是本插件之外任何工具都能看到的唯一真相；本插件不会另存一份。

## 覆盖层如何工作

- Host 用保存的显示状态装饰 `skills/list` 这个 Remote（`/` 菜单背后的目录）；面向模型的技能目录保持原样。
- 显示覆盖与别名 provider 通过 `ctx.inject` 等待服务就绪，加载顺序无关。
- 每个被改名的技能由一个全局技能 provider 在别名下提供，加载时委托给原技能；原技能失去 `user-invocable` 时别名不再生成、也不再加载。
- 每次写入后发出转发的 `plugin-manager/changed` 事件，输入框据此丢弃按 Session 缓存的目录。

## 环境要求与限制

- 需要挂载 harness web server（Web GUI）。面板 API 只响应回环地址请求，写入要求 JSON content type，且请求带有 `Origin` 时必须与 `Host` 一致。
- 在 DSH `0.2.2-rc.5` 上开发与验证；包内没有声明 `engines.dsh`，不会被版本检查拦截，但更老或更新的 DSH 版本可能有 API 差异。
- 调用策略依赖 DSH 对 SKILL.md frontmatter 的解析（`disable-model-invocation`、`user-invocable`）。文件被外部工具改成非法 frontmatter 时，插件会拒绝写入并报错。
- 本插件不提供“按分类批量改策略”，避免一次写坏多个技能文件；批量操作只改显示状态。
- 修改项目技能会改动工作区文件，建议在提交前检查 diff。

## 测试

```bash
node test/core.test.mjs
node test/policy.test.mjs
node test/origin.test.mjs
node test/host.test.mjs
```

覆盖显示状态与排序、frontmatter 读写（保留格式、四种组合、CRLF、异常输入）、来源分类、`/policy` 与 `/save` 的联动、别名跟随策略、以及原子写入失败路径；Host 测试使用临时 `DSH_HOME` 与假 Cordis 上下文，不会碰真实技能。

## License

MIT
