# Musche

面向音乐人/录音棚的 Web 排程应用：以“任务池 + 周/月视图日程”为核心，支持拖拽排程、轨道列表（TrackList）、任务拆分、MIDI 导入和 XLSX 导出、Credits 生成、撤销历史和 Supabase 账号同步。

技术栈：Vue 3（ESM 运行时组件，无 SFC）+ Vite + Tailwind CSS + Supabase，部署在 Vercel。

## 本地开发

```bash
npm install
npm run dev
```

Supabase 配置二选一（本地开发推荐前者，托管构建用后者）：

- **本地文件**：创建 `app/config.local.js`（已被 gitignore）。该文件只会由 Vite 开发服务器注入，不会进入生产构建：

  ```js
  window.__MUSCHE_CONFIG__ = {
    supabaseUrl: 'https://xxx.supabase.co',
    supabaseKey: '<anon key>',
  };
  ```

- **环境变量**：`VITE_SUPABASE_URL` 和 `VITE_SUPABASE_KEY`。

登录用户成功读取或保存云端数据后，应用会在本机保留一份按账号标识的最近快照。下次启动会先显示快照。账号与缓存匹配时，云端读取失败后仍可编辑，修改先保存成草稿，待云端版本确认后继续同步。账号或工作区无法核对时，工作区暂不可编辑。退出登录或恢复出厂设置时会清除当前缓存。

同账号跨端实时提醒依赖 Supabase 的私有广播。数据库管理员执行 [日程版本广播迁移](supabase/migrations/20261125_user_data_revision_broadcast.sql) 后，新版客户端会在云端保存成功时收到版本提醒。实时连接不可用时，前台客户端仍会每 12 秒检查版本，回到前台或恢复联网时也会检查。

涉及恢复出厂设置的新版客户端发布前，请先在测试环境应用 [工作区重置迁移](supabase/migrations/20261209_reset_workspace_revision.sql)。账号重置会清空工作区并继续递增版本号。旧版客户端仍可执行兼容的普通保存，账号重置需升级到新版。发布前用两个独立账号验证权限，再用同一账号的两个设备验证重置前发出的旧写入无法覆盖重置后的内容。

## 测试与构建

```bash
npm test          # 模块化烟雾测试 + node --test 全量测试
npm run test:e2e  # Playwright E2E 冒烟测试（基于 vite preview，本地模式、不连 Supabase）
npm run build     # 产物输出到 app/dist（Vercel 部署目录）
npm run preview
```

### macOS 桌面版与移动端

在 macOS 安装 Rust 和 Xcode Command Line Tools 后运行 `npm ci` 和 `npm run build:desktop`。仓库内的 `src-tauri/` 使用根目录 `app/` 的构建结果。桌面安装包位于 `src-tauri/target/release/bundle/macos/Musche.app`。

云同步通过构建时的 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_KEY` 配置。无配置时桌面版使用本机模式。CI 验证本机构建的应用签名。公开分发需要配置 Apple 签名与公证。

移动浏览器和 PWA 使用同一套 v11 工作流。`ios/` 保留独立的 Swift 项目，支持旧工作区的读写，遇到较新版本的数据会停用该账号的云端读写。`Musche-source/` 是历史副本，日常开发与发布使用根目录。

### 数据一致性检查

运行 `npm run test:workspace-architecture` 检查排期隔离、只读浏览、拉伸提交、分部查重、恢复及云同步边界。云端以账号快照为保存单位，切换查看日程仅保存设备偏好。桌面和网页的待同步修改先保存到本机，重连后会继续上传或核对丢失的回执。真正的版本冲突保留可导出的本机草稿。运行 `npm run test:e2e -- workspace-sync` 可用隔离的模拟账号验证双端流程。

CI 在空的 PostgreSQL 数据库运行 [迁移回归](supabase/tests/workspace-sync.psql)，检查版本推进、延迟写入、账号隔离和广播权限。浏览器验收覆盖 Chromium 全量测试，以及 WebKit 的工作区同步、数据导入导出、手机时间轴和响应反向滑动的日历翻页。

发布前，在独立的 Supabase 测试项目按 [迁移回归中的顺序](supabase/tests/workspace-sync.psql) 应用 `migrations/` 下的文件。新建的空项目先用 [测试表初始化脚本](supabase/tests/workspace-staging-base.sql) 创建 `user_data` 和账号隔离策略。

已有 v11 写入保护的环境可分阶段部署。重置接口上线前，新客户端用带版本校验的更新清空工作区并递增版本。正式数据库应用重置和广播迁移后，旧客户端直接删除工作区的路径会被封锁，跨端变更可通过私有频道通知。

运行 `npm run test:supabase-staging` 前，在运行环境设置 `MUSCHE_STAGING_PROJECT_REF`、`MUSCHE_STAGING_SUPABASE_URL`、`MUSCHE_STAGING_PUBLISHABLE_KEY` 和两组 `MUSCHE_STAGING_TEST_EMAIL_A`、`MUSCHE_STAGING_TEST_PASSWORD_A`、`MUSCHE_STAGING_TEST_EMAIL_B`、`MUSCHE_STAGING_TEST_PASSWORD_B`。两个专用账号均需由管理员设置 `app_metadata.musche_workspace_test = true`。脚本会重置 A 的测试工作区并保留合成测试记录，同时检查 B 无法读取或订阅 A 的数据。

## 目录结构

```
app/
  index.html              # 仅保留壳层挂载点，UI 全部组件化
  scripts/
    app.js                # 组合根：装配 state / feature / 组件
    components/           # Vue 运行时组件（按弹窗/区块拆分）
    features/             # 业务功能模块（register/load 两种形态）
    services/             # 依赖装配、feature loader/registrar、外部服务
    state/                # 状态工厂与各 shell state
    utils/                # 纯函数工具（time/midi/split-state 等）
  styles/                 # Tailwind + 分层 CSS
docs/plans/               # 各轮重构的设计与实施计划
docs/security/            # 安全记录（密钥轮换等）
tests/                    # 边界测试 + 行为测试（node --test）
```

架构约定详见 [CLAUDE.md](CLAUDE.md)。
