# 灵犀工作台（Lingxi Workspace）R-M27 决策 D：超大文件结构性拆分专项重构方案

> **基线依据**：[`fix/PROJECT_AUDIT_REPORT_ROUND2.md`](./PROJECT_AUDIT_REPORT_ROUND2.md)（`R-M27`）、[`fix/REMEDIATION_PLAN.md`](./REMEDIATION_PLAN.md)（决策 D）、[`fix/REMEDIATION_RESULT.md`](./REMEDIATION_RESULT.md)（62/62 已验收基线）、[`AGENTS.md`](../AGENTS.md)
> **编制日期**：2026-11-27
> **方案阶段**：仅分析与设计，**未修改任何业务代码、测试代码或历史审计报告**
> **不可逾越前提**：
> 1. 上一轮已完成的线程池收敛（`SharedBackgroundPool(16)`、`SharedExecutorLease`、抢购独立池、`LingxiScheduler` 1–1024 可配置并发）与 `recharge/app.py` 并发封顶（`min(len(ids), 8)`）**已验收完成，本专项严禁重复修改相关实现**。
> 2. 原审计报告 **`S-03` 继续严格保持跳过**（全部 7 条边界零越界）。
> 3. 保留上一轮 62 项已独立核验的缺陷修复成果，保持现有 API 契约、业务逻辑、页面交互、UI 样式、数据库结构与多端打包规则不变。

---

## 一、现状源码扫描与量化诊断

### 1.1 范围核对与实测发现

按 `R-M27` 决策 D 约定，本专项核心重构范围为后端 [`app.py`](../app.py) 与审计定位的 **5 个超过 1,000 行的前端 TSX 文件**及其直接关联的公共组件、Hooks、Service、路由与类型定义。

全仓当前行数扫描（排除 `tests/` 与 `web/src/test/`）揭示了一项**必须记录的基线变化**：

| 分类 | 文件路径 | 当前总行数 | 有效代码行 | 范围定位 | 备注 |
| --- | --- | :---: | :---: | :---: | --- |
| **后端核心** | [`app.py`](../app.py) | **1,670** | 1,507 | **必做（核心）** | `create_app()` 单函数占 1,548 行，圈复杂度 486 |
| **前端 TSX #1** | [`web/src/pages/star-day/StarDayPage.tsx`](../web/src/pages/star-day/StarDayPage.tsx) | **1,568** | 1,506 | **必做（核心）** | 4 个 Modal + 1 个 Drawer + 3 张表 + 2 个 Tab |
| **前端 TSX #2** | [`web/src/components/AccountManagerCore.tsx`](../web/src/components/AccountManagerCore.tsx) | **1,480** | 1,413 | **必做（核心）** | 账号池管理 + SMS/滑块登录状态机 + KPI 概览 |
| **前端 TSX #3** | [`web/src/pages/recharge/RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx) | **1,463** | 1,410 | **必做（核心）** | 3 个 Tab + 4 张表 + 2 个 Drawer + 3 个 Modal |
| **前端 TSX #4** | [`web/src/pages/platforms/PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx) | **1,341** | 1,284 | **必做（核心）** | 4 个独立管理域（功能/网络/密码/更新）混写于单文件 |
| **前端 TSX #5** | [`web/src/pages/coupons/CouponUseModal.tsx`](../web/src/pages/coupons/CouponUseModal.tsx) | **1,216** | 1,161 | **必做（核心）** | 风控 iframe 协议桥 + 3 视图多步用券/支付/取消状态机 |
| **关联溢出发现** | [`web/src/pages/coupons/CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx) | **1,041** | 997 | **共享抽离必做；页面拆分列为可选扩展 Phase 4** | 经 `R-C03`/`R-M10` 修复后跨过 1,000 行，与 `CouponUseModal.tsx` 紧耦合且重复定义常量 |
| **邻近观察（不纳入）** | `MemberBenefitsPage.tsx` (997) / `CheckinPage.tsx` (992) / `NetAgePage.tsx` (970) | 970–997 | — | **不纳入本轮** | 未超 1,000 行，避免范围蔓延 |

> **说明**：全仓另存在 3 个三端重复生命周期段——[`app.py`](../app.py#L1639-L1670)、[`desktop.py`](../desktop.py#L231-L277)、[`workspace/clients/android_runtime.py`](../workspace/clients/android_runtime.py#L60-L87) 各自维护一套几乎相同的 9 组件启动与 12 组件隔离停机序列，本次在后端生命周期拆分中统一收口至单一模块 `workspace/lifecycle.py`，消除三端漂移隐患。

---

### 1.2 后端 `app.py` 结构、职责与复杂度画像

经 Python AST 全量解析，[`app.py`](../app.py)（1,670 行）呈现典型的**单闭包“上帝工厂”**形态：

- **规模指标**：
  - `create_app()` 跨越 [`app.py:52-1599`](../app.py#L52-L1599) 共 **1,548 行**，函数总圈复杂度 **CC = 486**。
  - 内部嵌套定义 **113 个局部函数**：**68 个路由视图函数（72 个 URL 装饰器）**、**6 个全局 `@app.errorhandler`**、**2 个请求钩子（`before_request` / `after_request`）**、**37 个内部业务/协调/装配闭包函数**。
  - 顶层导入 **46 条**，函数内延迟/内联导入 **22 条**。
  - 捕获并交织共享超过 **25 个闭包状态与服务引用**（`database`、`regular_executor`、`features`、`access_security`、`network`、`credential_cache`、`unified`、`accounts`、`accounts_seen`、`accounts_lock`、`chat_states`、`management_locks`、`lingxi_auth_locks`、`login_flows`、`coupon_uses`、`coupon_notices`、`lingxi_scheduler`、`checkin_scheduler`、`checkin_beans`、`checkin_teams`、`monthly_scheduler`、`star_scheduler`、`platforms`、`recharge` 等）。

- **高复杂度热点函数（Top 12）**：

| 函数名 | 行号范围 | 行数 | 圈复杂度 (CC) | 所属职责域 |
| --- | --- | :---: | :---: | --- |
| `login` | [`L911-L994`](../app.py#L911-L994) | 84 | **48** | 共享账号短信登录 / 重登路由与流程编排 |
| `send_login_sms` | [`L831-L906`](../app.py#L831-L906) | 76 | **41** | 共享账号发送/复用短信验证码路由与流程编排 |
| `maintain_login` | [`L1321-L1372`](../app.py#L1321-L1372) | 52 | **32** | 后台会话维护与多域忙碌判重 |
| `forget_locked_app_login` | [`L1101-L1148`](../app.py#L1101-L1148) | 48 | **28** | 统一退登忙检、周三充值锁序协调与清理 |
| `send_message` | [`L1192-L1234`](../app.py#L1192-L1234) | 43 | **26** | 灵犀即时对话 SSE 流与鉴权失效回写 |
| `ensure_token` | [`L173-L228`](../app.py#L173-L228) | 56 | **24** | APP 续期与灵犀令牌独立加锁换票 |
| `_prune_ephemeral_sessions` | [`L248-L266`](../app.py#L248-L266) | 19 | **20** | 浏览器临时对话会话淘汰 |
| `clear_login_states` | [`L1029-L1074`](../app.py#L1029-L1074) | 46 | **19** | 14 个持久化与内存域退登清理及异常归一 |
| `send_scheduled_chat` | [`L1383-L1427`](../app.py#L1383-L1427) | 45 | **19** | 灵犀定时发送凭据准备、流式发送与失效标记 |
| `local_network_access` | [`L299-L329`](../app.py#L299-L329) | 31 | **18** | Origin 精确校验、双命名空间 CSRF 与 JSON 守卫 |
| `restore_activity_sessions` | [`L1288-L1319`](../app.py#L1288-L1319) | 32 | **16** | 周三充值子应用关联账号会话恢复 |
| `refresh_app_credentials` | [`L144-L170`](../app.py#L144-L170) | 27 | **13** | 共享 APP 凭据并发合并续期与乐观版本轮换 |

- **现有内置业务注册模式对比（已拆分 vs 仍滞留 `app.py`）**：
  - **已实现独立 `register_*` 的内置域**：`features/information`（`register_information`）、`features/member_benefits/_routes.py`（`register_member_benefits`）、`features/net_age/_routes.py`（`register_net_age`）、`features/mobile_rights`（`register_mobile_rights`）、`workspace/access_security.py`、`workspace/network_access.py`、`workspace/update_checker.py`、`workspace/navigation_status.py`、`features/checkin/partner_logins.py`。
  - **仍完全内联在 `app.py` 的 7 块职责**：
    1. HTTP 安全中间件（CSRF / Origin / JSON / CSP 响应头，[`L279-L356`](../app.py#L279-L356)）
    2. 账号会话与凭据协调核心（[`L84-L278`](../app.py#L84-L278)、[`L1029-L1149`](../app.py#L1029-L1149)、[`L1321-L1372`](../app.py#L1321-L1372)、[`L1538-L1560`](../app.py#L1538-L1560)）
    3. 共享账号管理与工作台核心路由（[`L357-L369`](../app.py#L357-L369)、[`L793-L1028`](../app.py#L793-L1028)、[`L1150-L1180`](../app.py#L1150-L1180)）
    4. 我的卡券装配与 8 条路由（[`L425-L581`](../app.py#L425-L581)）
    5. 签到有礼 + AI 豆 + 组队装配与 9 条路由（[`L379-L389`](../app.py#L379-L389)、[`L421-L424`](../app.py#L421-L424)、[`L586-L635`](../app.py#L586-L635)、[`L715-L734`](../app.py#L715-L734)、[`L1436-L1501`](../app.py#L1436-L1501)）
    6. 每月话费券装配与 4 条路由（[`L390-L420`](../app.py#L390-L420)、[`L1502-L1528`](../app.py#L1502-L1528)）
    7. 星动日装配与 14 条路由（[`L636-L714`](../app.py#L636-L714)、[`L1529-L1537`](../app.py#L1529-L1537)）
    8. 灵犀即时对话 + 定时发送装配与 13 条路由（[`L370-L378`](../app.py#L370-L378)、[`L735-L792`](../app.py#L735-L792)、[`L1181-L1235`](../app.py#L1181-L1235)、[`L1374-L1435`](../app.py#L1374-L1435)）
    9. 周三充值子应用挂载与会话桥接（[`L1236-L1320`](../app.py#L1236-L1320)）
    10. 进程启停生命周期编排（[`L1623-L1670`](../app.py#L1623-L1670)，与 `desktop.py`、`android_runtime.py` 三处重复）

---

### 1.3 前端 5 (+1) 个超大 TSX 文件量化画像与共性病灶

| 文件 | 行数 | `useState` | `useRef` | `useEffect` | `useCallback`/`useMemo` | UI 区块（Modal/Drawer/Table/Tabs） | 估算分支数 | 外部入口与调用方 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| [`StarDayPage.tsx`](../web/src/pages/star-day/StarDayPage.tsx) | 1,568 | 18 | 3 | 4 | 3 / 2 | 4 Modal · 1 Drawer · 3 Table · 1 Tabs | 238 | `entries/star-day.tsx`, `WorkspaceApp.tsx` |
| [`AccountManagerCore.tsx`](../web/src/components/AccountManagerCore.tsx) | 1,480 | 19 | 9 | 7 | 16 / 4 | 0 Modal · 0 Drawer · 0 Table · 0 Tabs | 220 | `pages/accounts/AccountsPage.tsx` |
| [`RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx) | 1,463 | 21 | 8 | 4 | 2 / 5 | 3 Modal · 2 Drawer · 4 Table · 1 Tabs | 251 | `entries/recharge.tsx`, `WorkspaceApp.tsx` |
| [`PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx) | 1,341 | 33 | 6 | 3 | 6 / 4 | 1 Modal · 0 Drawer · 1 Table · 1 Tabs | 189 | `entries/platforms.tsx`, `WorkspaceApp.tsx` |
| [`CouponUseModal.tsx`](../web/src/pages/coupons/CouponUseModal.tsx) | 1,216 | 24 | 9 | 2 | 6 / 0 | 1 Modal（含 3 视图 + 隐藏风控 iframe） | 259 | `pages/coupons/CouponsPage.tsx` |
| *[`CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx)* | *1,041* | *22* | *11* | *3* | *11 / 4* | *1 Modal · 0 Drawer · 1 Table · 0 Tabs* | *166* | *`entries/coupons.tsx`, `WorkspaceApp.tsx`* |

**跨文件扫描出的 4 项结构性共性问题**：
1. **视图、弹窗状态与页面轮询混杂**：如 `StarDayPage`（4 个 Modal 状态挂在顶层页面，任一表单输入重渲染整张账号/权益/任务表）、`PlatformsPage`（4 个完全独立的系统管理域堆叠 33 个 `useState`）。
2. **非 React 协议逻辑侵入组件文件**：`CouponUseModal.tsx:52-210` 包含 159 行纯浏览器 DOM + `postMessage` 安全风控 iframe 协议桥（`prepareExchangeRisk`、`isSameOriginMessage`），与 React 渲染层完全正交。
3. **跨层反向依赖与重复时间格式化**：[`web/src/components/ExecutionDrawer.tsx:3`](../web/src/components/ExecutionDrawer.tsx#L3) 反向导入 `../pages/lingxi-tasks/taskModel` 的 `formatBeijingTime`；同时 `formatBeijingTime` / `formatDate` / `formatCreatedAt` 在 6 个页面/组件中被重复实现了 6 遍。
4. **同域常量双份维护**：`LOGIN_REQUIRED_CODES` 与 `USE_NAMES` 在 [`CouponsPage.tsx:54-67`](../web/src/pages/coupons/CouponsPage.tsx#L54-L67) 和 [`CouponUseModal.tsx:35-49`](../web/src/pages/coupons/CouponUseModal.tsx#L35-L49) 中逐字重复。

---

## 二、模块边界、循环依赖、共享状态与潜在风险分析

### 2.1 后端隐藏依赖与循环耦合剖析

#### (1) `create_app()` 内部的“后绑定闭包循环”
当前 `app.py` 并未真正解耦，而是依赖 Python 闭包的延迟求值掩盖了**前向引用循环**：
- [`app_verification_busy()`](../app.py#L137-L142) 定义在 L137，但读取 L486 创建的 `coupon_uses` 与 L1561–1568 注册的 `services_queries` / `net_age` / `member_benefits` / `mobile_rights`。
- [`clear_login_states()`](../app.py#L1029-L1074)、[`logout_busy_error()`](../app.py#L1076-L1095)、[`maintain_login()`](../app.py#L1321-L1372) 定义在 L1029–1372，但直接捕获尚未定义的 `platforms`、`star_scheduler`、`monthly_scheduler`、`checkin_scheduler`、`checkin_beans`、`lingxi_scheduler`、`recharge` 等局部闭包变量。
- [`login()`](../app.py#L982-L985) 登录完成后触发 `platforms.login_restored(restored_id)` 与 `app.extensions.get('net_age_surprise_login_restored')`。
- [`checkin_beans`](../app.py#L1460-L1494) 的 `bean_query` 与 `video_factory`/`cloud_factory` 依赖后续注册的 `usage_queries`/`services_queries`/`bill_queries` 与 `app_identity_recover`。

**破环策略**：引入单向分层的 `WorkspaceSessionCoordinator`（位于 `workspace/session_coordinator.py`），通过显式的极简注册表接口（`register_busy_checker`、`register_verification_busy`、`register_logout_cleaner`、`register_login_restored_hook`、`register_maintain_busy`、`register_recharge_hooks`）让各业务域在装配时主动向协调器注册钩子，彻底消除闭包前向捕获，且**严禁任何子模块 `import app` 或引入 `_s()`/`_u()` 延迟循环辅助函数**（守护 `R-M12` 成果）。

#### (2) 必须严守的并发锁序与自锁边界
| 锁序链路 | 涉及位置 | 不变量说明（重构严禁破坏） |
| --- | --- | --- |
| `account.lock` / `management_locks[sid]` → `unified.phone_lock(phone)` → `unified.lock` | `select_login`、`send_login_sms`、`login` | 单会话操作锁在外，按号互斥锁在中，池结构锁在内 |
| `unified.phone_lock(phone)` → `recharge.client.operation_lock`（非阻塞）→ `recharge.scheduler.lock` | `forget_locked_app_login` | 与 `recharge/scheduler.py` 反向取锁严格对齐（`R-M05`） |
| `lingxi_auth_locks[id]` 与 `unified.phone_lock(phone)` 分离 | `ensure_token` | 慢速灵犀换票/验票绝不长时间占住 `phone_lock`，不阻塞卡券/OTP（`test_session_recovery.py`） |
| `mobile_rights.verification_busy()` ≠ `mobile_rights.busy_login()` | `app_verification_busy` vs `maintain_login`/`logout_busy_error` | `verification_busy` 不含 `pending`，防止 `_context()` 回调 `recover_activity_identity` 自锁（`R-H07`） |
| `CredentialCache`: `_key_lock` → `cache.lock` → `storage.lock` | `workspace/accounts/credentials.py` | 四元代际计数防在途回写（`R-H14`），本轮不改动 |

#### (3) 请求钩子与 WSGI 中间件顺序风险
- **`before_request` 执行序不可颠倒**：`FeatureControl.install_gate(app)`（返回 `423 FEATURE_DISABLED` / `410 PLATFORM_DELETED`）必须早于 `security_middleware.local_network_access`（校验 Origin / `X-CSRF-Token` / `Content-Type: application/json`）注册。
- **WSGI 包装层级不可颠倒（`R-L05`、`R-M17`、`S-03`）**：
  ```
  [Android only] AndroidMobileTokenGate (最外层)
    └─ AccessGate (统一鉴权 + workspace.local_access 注入，覆盖根应用与 /recharge)
         └─ DispatcherMiddleware (按 /recharge 分发至 recharge_app)
              └─ Flask app.wsgi_app
  ```

#### (4) 现有测试对 `app.*` 符号的 Monkeypatch 接缝风险（重大发现）
全仓扫描 `tests/` 发现 **10 个测试文件**在 `create_app()` 之后通过 `unittest.mock.patch('app.<symbol>')` 直接替换 `app` 模块全局符号：

| Patch 目标 | 引用测试文件数 | 涉及测试文件 | 风险评估与处理策略 |
| --- | :---: | --- | --- |
| `app.verify_token` | 9 | `test_account_center`, `test_app_login_captcha`, `test_app_refresh`, `test_lingxi_scheduler`, `test_mobile_rights`, `test_p2_wave2b_db`, `test_protocol`, `test_recharge_login`, `test_session_recovery` | **高风险**：若 `session_coordinator` 直接按值绑定原函数，这些测试全部失效 |
| `app.exchange_cookie` | 8 | 同上（除 `test_mobile_rights`） | **高风险**：同上 |
| `app.AppLoginSession` | 5 | `test_account_center`, `test_mobile_rights`, `test_p2_wave2b_db`, `test_protocol`, `test_recharge_login` | **高风险**：替换类构造器本身（而 `.refresh`/`.from_credentials`/`.send_sms` 属于类属性 patch，自动生效） |
| `app.chat` | 2 | `test_account_center`, `test_lingxi_scheduler` | **高风险**：`features/lingxi/routes.py` 需感知该接缝 |
| `app.CouponClient.query` | 1 | [`tests/test_session_recovery.py:287`](../tests/test_session_recovery.py#L287) | **现存隐蔽假绿缺陷**：`R-M12` 移除 `app.py` 死导入 `CouponClient` 后，此处在 `exchange()` 内抛 `AttributeError`，被 `SessionMaintenance.tick()` 的 `except Exception` 吞掉，导致 L289–302 并发锁验证实际未执行！应在 Phase 1 同步修复为 `features.coupons.use.CouponClient.query` 并补断言 `self.saved.token == 'new-lingxi-token'` |

**零循环、零死导入的兼容解耦方案**：
- 在 `app.py` 中保留 `AppLoginSession`、`exchange_cookie`、`verify_token`、`chat` 4 个顶层引用，并通过轻量 `AuthRuntimeBindings`（4 个调用期查找 lambda，例如 `verify_token=lambda *a, **kw: verify_token(*a, **kw)`）在 `create_app()` 装配时注入给 `WorkspaceSessionCoordinator` 与 `register_lingxi`。
- 优势：
  1. **零循环导入**：`session_coordinator` 与 `features/lingxi/routes.py` 永远不导入 `app`。
  2. **零死导入**：`app.py` 实际使用了这 4 个符号，完全通过 [`tests/test_p2_wave2e_cleanup.py`](../tests/test_p2_wave2e_cleanup.py#L74-L87) 的 AST 零死导入断言。
  3. **Phase 1–2 全程零改动既有业务测试即可 100% 绿灯验证**，杜绝“边改代码边改测试导致真回归被掩盖”。（Phase 2 验收后，仅专项修复 `test_session_recovery.py:287` 的既成假绿 bug。）

#### (5) 多端打包与构建脚本隐式白名单风险（重大发现）
核查 [`Dockerfile`](../Dockerfile)、[`build_tools/build_windows.py`](../build_tools/build_windows.py) 与 [`build_tools/build_android.py`](../build_tools/build_android.py) 后发现：
- `Dockerfile` 拷贝整个 `workspace/`、`features/`、`recharge/`、`activities/` 目录及 `app.py`；
- `build_windows.py` 经 PyInstaller 自动静态追踪 import 依赖；
- **`build_tools/build_android.py:36-43,54-55` 使用非递归显式包白名单与 `recharge/` 文件名白名单**：
  - 仅复制 `('features', 'features/information', ..., 'features/coupons', 'workspace', 'workspace/accounts', 'workspace/clients')` 下的顶层 `*.py`；
  - `recharge/` 更是硬编码了 7 个文件名 `('__init__', 'app', 'accounts', 'cmcc', 'scheduler', 'checkin', 'device')`！
- **规避原则**：本专项新增的全部后端 `.py` 文件**全部落位在既有已列白名单包目录下**（`workspace/` 与 `features/{coupons,checkin,monthly_coupon,star_day,lingxi}/`），**不新建子包目录、不在 `recharge/` 新增文件**（周三充值挂载桥放在 `workspace/recharge_bridge.py`），从而确保 Docker / Windows / Android 三端打包脚本零遗漏风险。

---

### 2.2 前端模块边界、分包与潜在风险分析

| 风险类别 | 触发机制 | 涉及文件 / 历史修复 | 强制防线 |
| --- | --- | --- | --- |
| **Vite 产物分包污染与循环分包** | `web/vite.config.ts` 将 `/src/core/` 归入 `workspace-core`、`/src/shell/` 归入 `workspace-shell`。若新建共享文件误导入 `antd` 或反引页面模块，会污染 `/access` 匿名闭包或 `/feature-disabled` 零 `antd` 入口 | `R-M28`、`R-H03`、[`test_ui_assets.py`](../tests/test_ui_assets.py#L162-L207) | 新增 `web/src/core/format.ts` 必须 **0 `antd` / 0 React / 0 DOM**；各页面拆出的组件/Hook 严格留在各自目录（`pages/<domain>/`、`components/account-manager/`） |
| **父子回调不稳定导致 401 死循环** | `CouponsPage` 传给 `CouponUseModal` 的 5 个回调若在拆分后失去稳定引用，或 `CouponUseModal` 主初始化 `useEffect` 依赖列表重新扩大，会复发 401 无限刷接口并清空短信 | `R-C03`（P0 Critical） | `useCouponUseFlow` 保留 `callbacksRef`、`loadersRef` 与严格 `[mode]` 依赖；`CouponsPage` 保持 5 个 `useCallback` 与无变化原样返回 `prev` |
| **隐藏沙箱风控 iframe 安全边界松动** | `prepareExchangeRisk` 拆分迁移时若漏掉 `event.source === frameWindow`、`isSameOriginMessage`、`RISK_SERVER_RE` 白名单、`sandbox="allow-scripts allow-same-origin"` 或卸载 `AbortController` 清理 | `R-M16`（决策 C） | 原样迁移为独立纯模块 `couponRiskBridge.ts`，保持字节级校验逻辑并用 `p2Wave2cM16.test.tsx` 锁定 |
| **异步竞态、序号守卫与同步 Ref 滞后** | 把 `useState` 与 `useRef` 拆散到父子不同层级后，若恢复“render 期覆写 `ref.current = state`”或忘记在切号/关闭/卸载递增序号 | `R-H02`、`R-M06`、`R-M09`、`R-M10`、`R-L02` | 所有同步锁 ref 与其 state 由同一个自定义 Hook 成对封装对外只暴露 `setXxxSync` / `closeXxx`；绝不回退 render 期覆写 |
| **条件轮询退化为无条件高频轮询** | `PlatformsPage` 拆分 `NetworkTab` 后若把 5s 轮询放进始终挂载的 Hook 而忘记判断 `activeTab === 'network' && !netSaving` | `R-H20`（`p1Wave1d.test.tsx`） | 保持由页面容器根据 `activeTab === 'network'` 控制网络轮询与 focus 刷新 |
| **CSS 选择器与无障碍/测试锚点破坏** | `tokens.css` 强依赖 `.ws-acct-*`、`.ws-platform-*`、`.ws-coupon-mobile-item` 及 `data-embedded`/`data-active`/`data-selected`/`data-focused`；16 个 Vitest 文件按文案/`aria-label` 查询 DOM | 全量 Vitest（87 用例）与桌面/移动端样式 | 拆分只改变文件与组件边界，**零修改 CSS 类名、`data-*` 属性、`aria-label`、按钮文案与交互时序** |

---

### 2.3 必须遵守的反过度设计准则（防机械拆分）

结合 [`AGENTS.md`](../AGENTS.md) 第一条（“入口只校验一次，拒绝重复判空和滥用 `try/catch`；单次逻辑不乱抽函数，低概率防御先征求同意”）与专项要求 7、8，本方案确立以下硬约束：

1. **按业务内聚与状态所有权拆分，严禁按行数机械切刀**：
   - 不设定“单文件必须 < 200 行”的教条阈值；内聚的状态机（如 `useCouponUseFlow`、`useAccountLoginFlow`、`WorkspaceSessionCoordinator`）允许 250–380 行，避免为降行数把互相关联的状态强行切碎导致跨 Hook 循环引用或 Props 钻透（Prop Drilling）。
2. **禁止造抽象框架**：
   - 后端不引入 DI 容器、元类注册表、ORM 包装或事件总线；沿用项目原生 `register_<domain>(app, ...)` 显式装配风格（与 `net_age/_routes.py`、`member_benefits/_routes.py` 一致）。
   - 前端不引入 Redux/Zustand、泛型 `BaseModal`、配置驱动表生成器或通用 CRUD Hook 工厂；每个拆分文件仅服务其明确业务域。
3. **禁止无意义转发包装与单次逻辑乱抽**：
   - API 层（`web/src/api/*.ts`）已经按域拆分且体量合理（41–301 行），本轮**零重复封装**，不新建多余的 `services/` 中间层。
   - 仅当逻辑被 **≥ 2 处真实复用**或具备独立协议/渲染边界（如 `formatBeijingTime`、`couponConstants.ts`、`couponRiskBridge.ts`、`OffsetsEditor`）时才抽离。
4. **保持 `S-03` 全部 7 条边界原封不动**：
   - 不修改 `workspace/network_access.py` 的 `classify_access_host(host, *, allow_domains=True)` 与默认全网卡 `ipv4: True, ipv6: True` / `docker-compose.yaml` `0.0.0.0`；
   - 不修改 `workspace/access_security.py` 的非回环首次 `/api/access/password` 设密、`AccessSecurity._verify()` 全局冷却、`GET /api/access/status` 4 键集合 `{'configured', 'local', 'authenticated', 'retry_after'}`、`AccessGate` 仅对本机 `POST /_desktop/{open,quit}` 免会话及 `workspace.local_access` 注入逻辑。

---

## 三、后端 `app.py` 结构性拆分方案

### 3.1 目标分层架构（严格单向 DAG）

```mermaid
flowchart TD
    subgraph L3["Layer 3 · 入口与组装根 (Composition Root)"]
        APP["app.py (~185L)<br/>create_app / get_app / CLI"]
        DESK["desktop.py (仅替换启停循环)"]
        AND["workspace/clients/android_runtime.py (仅替换启停循环)"]
    end

    subgraph L2["Layer 2 · 业务域注册与路由层 (Domain Routes & Bridges)"]
        ACC_R["workspace/account_routes.py (~250L)"]
        REC_B["workspace/recharge_bridge.py (~165L)"]
        CPN_R["features/coupons/routes.py (~190L)"]
        CHK_R["features/checkin/routes.py (~180L)"]
        MC_R["features/monthly_coupon/routes.py (~95L)"]
        SD_R["features/star_day/routes.py (~125L)"]
        LX_R["features/lingxi/routes.py (~200L)"]
        EXIST_R["既有 register_*<br/>information / member_benefits / net_age / mobile_rights / platform_manager / navigation_status"]
    end

    subgraph L1["Layer 1 · 工作台核心服务层 (Workspace Services)"]
        SEC_MW["workspace/security_middleware.py (~100L)<br/>CSRF / Origin / JSON / CSP"]
        SESS["workspace/session_coordinator.py (~330L)<br/>共享账号协调 / 续期 / 退登 / 维护"]
        LIFE["workspace/lifecycle.py (~90L)<br/>统一启停编排 (三端复用)"]
    end

    subgraph L0["Layer 0 · 基础设施与领域实现 (保持既有实现不变)"]
        INFRA["workspace/accounts/* · feature_control · feature_runtime (共享16线程池)<br/>access_security (S-03不改) · network_access (S-03不改) · ui_assets · update_checker<br/>features/*/scheduler,client,use · recharge/* (封顶8不改)"]
    end

    APP --> ACC_R & REC_B & CPN_R & CHK_R & MC_R & SD_R & LX_R & EXIST_R
    APP --> SEC_MW & SESS & LIFE
    DESK --> LIFE
    AND --> LIFE
    ACC_R & REC_B & CPN_R & CHK_R & MC_R & SD_R & LX_R --> SESS
    SEC_MW & SESS & LIFE --> INFRA
```

### 3.2 后端各模块详细拆分清单

> **选型说明（为什么采用 `register_<domain>(app, ...)` 而非全面改写为 `Flask.Blueprint`）**：
> 1. 仓库内全部已拆分内置模块（`net_age/_routes.py`、`member_benefits/_routes.py`、`information/*`、`mobile_rights`、`access_security`、`network_access`、`update_checker`、`navigation_status`）均采用 `register_<domain>(app, ...)` 直接注册路由与 `@app.errorhandler`；
> 2. 保持原路由函数名作为 Flask endpoint，零改变 `app.url_map`、错误处理器作用域及 `FeatureControl.identify(request.path)`；
> 3. 避免在无 URL 前缀隔离诉求的内置模块上制造额外 Blueprint 包装层。

| 目标模块 | 预计行数 | 迁入自 `app.py` 的具体代码段 | 核心职责与对外接口 | 关键不变量守护 |
| --- | :---: | --- | --- | --- |
| [`workspace/security_middleware.py`](../workspace/)（新建） | ~100 | `L279-L356` | `register_security_middleware(app)`：注册模板全局 `workspace_csrf_token`/`csrf_token`、`GET /api/csrf`、`@app.before_request`（Origin 含协议校验 + 双命名空间 CSRF + 4 精确豁免 + JSON 对象校验）、`@app.after_request`（默认严格 CSP + 代理 `sandbox` CSP + `/static/coupon-risk.html` 哈希锁 CSP + `apply_ui_response_headers`） | `R-M17`、`R-M16`、`R-C04`；必须在 `FeatureControl(app, database)` 之后注册 |
| [`workspace/lifecycle.py`](../workspace/)（新建） | ~90 | `app.py:1639-1670` + `desktop.py:231-277` + `android_runtime.py:60-87` | `start_runtime_services(app)` 与 `stop_runtime_services(app, *, server=None, extra_steps=(), label='服务')`：统一 9 组件启动顺序与隔离式停机顺序（各调度器/管理器 → `recharge_scheduler` → `regular_executor` → `server` → `database` → 平台附加清理 `control_file`/`lock`） | `R-C02`（异常隔离停机）、`R-M21`（关闭持久连接）、`R-M27`（常规池在调度器之后关闭） |
| [`workspace/session_coordinator.py`](../workspace/)（新建） | ~330 | `L84-L278`, `L1029-L1149`, `L1321-L1372`, `L1538-L1560` | `AccountsView`（统一 `load_error` 透传，取代局部 `_AccountsView`）与 `WorkspaceSessionCoordinator`：管理临时对话态 `accounts`/`chat_states`/`login_flows` 与淘汰；提供 `shared_credentials`、`refresh_app_credentials`、`ensure_token`、`reuse_login`、`request_chat_account`、`login_operation_lock`、`activity_credentials`、`recover_activity_identity`、`accept_bill_credentials`、`forget_app_login`、`maintain_login`；提供轻量显式钩子注册方法供各域接入 `verification_busy`、`logout_busy`、`logout_cleanup`、`maintain_busy`、`login_restored` | `R-C05`、`R-H07`、`R-H09`、`R-H12`、`R-M05`、`R-M14`、`R-L07`；严格锁序与 4 个可注入调用期符号绑定（兼容测试 `patch('app.*')`） |
| [`workspace/account_routes.py`](../workspace/)（新建） | ~250 | `L357-L369`, `L582-L584`, `L793-L1028`, `L1150-L1180` | `register_account_routes(app, coordinator)`：注册 `/`、`/favicon.ico`、`/accounts`、`LoginStorageError` 503 处理器，以及 `/api/logins`、`/api/login/select`、`/api/logins/sms`（含 2 别名）、`/api/logins/login`（含 2 别名）、`/api/logins/rename`、`/api/logins/check`、`/api/logins/logout`、`/api/logout` | 保留全部 13 条路由路径、HTTP 状态码、`load_error` 写保护 503（`R-M21`）、`sms_request_id` 冲突 409、409/503 JSON 归一（`R-H09`） |
| [`workspace/recharge_bridge.py`](../workspace/)（新建） | ~165 | `L1236-L1320` + 退登/维护中的充值分支（`L1049-1052`, `L1113-1148`, `L1339-1344`, `L1365-1370`） | `register_recharge_bridge(app, coordinator, *, database, database_path, recharge_data_dir, recharge_manager, recharge_scheduler, regular_executor)`：创建并挂载 `/recharge` WSGI 子应用、配置 `SESSION_COOKIE_NAME`/`WORKSPACE_ACCESS_GUARDED`、安装 `features.install_gate(recharge, fixed_id='recharge')`、向 `coordinator` 注册充值侧退登锁序/清理与维护恢复回调 | `R-M27`（继续透传 `regular_executor`，**不改** `recharge/app.py` 封顶 8）、`R-M05` 锁序、`R-H09` 退登异常转 `ActivityError`；落位 `workspace/` 避免触碰 `build_android.py` `recharge/` 白名单 |
| [`features/coupons/routes.py`](../features/coupons/)（新建） | ~190 | `L425-L581` + `L60` | `register_coupons(app, coordinator, *, database, credential_cache)`：注册 `register_coupon_captcha(app)`、装配 `CouponNotices` / `NativeRechargeDevices` / `CouponUseManager`、注册 `CouponError` 处理器与 `/coupons` + 8 条 `/api/coupons/*` 路由（含纯 Python `SvgPathImage` 支付宝二维码生成），并向 `coordinator` 注册 `verification_busy` 与 `forget` 钩子 | `R-C03` 401 返回 `account`、`R-M16` 验证码 `coupon_captcha_app_ids`、`R-H12` 退登清理、`R-M30` 无 `Pillow` 纯 SVG |
| [`features/checkin/routes.py`](../features/checkin/)（新建） | ~180 | `L379-L389`, `L421-L424`, `L586-L635`, `L715-L734`, `L1436-L1501` | `register_checkin(app, coordinator, *, database, credential_cache, regular_executor)`：装配 `CheckinScheduler`（**保持独立 12 线程抢购池不变**）、`CheckinBeans`（透传 `regular_executor`）、`register_partner_logins`、`CheckinTeams`；注册 `/checkin`、`CheckinTaskError` 处理器与 9 条 `/api/checkin/*` 路由；注册 `checkin_scheduler`/`checkin_beans`/`partner_logins` 忙检与退登钩子 | `R-M27` 抢购池独立 + `CheckinBeans` 共享池、`R-H09` `CheckinBeans.busy_login()`、`R-H12` 传入 `phone=phone` 清理、`R-C05` `AccountsView` |
| [`features/monthly_coupon/routes.py`](../features/monthly_coupon/)（新建） | ~95 | `L390-L420`, `L1502-L1528` | `register_monthly_coupon(app, coordinator, *, database, credential_cache, regular_executor)`：装配 `MonthlyCouponScheduler`（透传 `regular_executor`）、注册 `/monthly-coupon`、错误处理器与 4 条 `/api/monthly-coupon/*` 路由；注册忙检与退登钩子 | `R-M27` 共享池、`R-C05` `AccountsView`、`R-H08`、`R-H12` |
| [`features/star_day/routes.py`](../features/star_day/)（新建） | ~125 | `L636-L714`, `L1529-L1537` | `register_star_day(app, coordinator, *, database)`：装配 `StarDayScheduler`（**保持独立 12 线程抢购池不变**）、注册 `/star-day`、`StarDayAuthError`/`StarDayError` 处理器与 14 条 `/api/star-day/*` 路由；注册忙检与退登钩子 | `R-M27` 抢购池独立、`R-C05` `AccountsView`、`R-H06`/`R-H10` |
| [`features/lingxi/routes.py`](../features/lingxi/)（新建） | ~200 | `L370-L378`, `L735-L792`, `L1181-L1235`, `L1374-L1435` | `register_lingxi(app, coordinator, *, database, chat_fn)`：装配 `LingxiScheduler`（**保持 1–1024 独立并发不变**）、注册 `/lingxi`、`/lingxi/tasks`、`TaskError` 处理器、10 条 `/api/lingxi/*` 路由及 `/api/status`、`/api/conversation/new`、`/api/chat`（SSE）；注册 `lingxi_scheduler` 维护忙检与退登 `cancel_login` 钩子 | `R-M27` 1–1024 独立并发、`R-M05` `chat_states` 清理、SSE 流式认证失败回写 `saved.token = ''` |
| [`app.py`](../app.py)（瘦身后组装根） | **~185** | 保留 `create_app` / `get_app` / `__getattr__` / `__main__` | 作为唯一组合根：按严格顺序装配核心基础设施 → `security_middleware` → `WorkspaceSessionCoordinator` → 10 个业务域 `register_*` → `PlatformManager` → `features.bind_scheduler` → `register_navigation_status` → `SessionMaintenance` → 最外层 `AccessGate`；`__main__` 委托 `workspace/lifecycle.py` | 100% 保持 `create_app(...)` 签名、`app.extensions` 全量键集合、`__getattr__('app')` 懒加载、`app.*` 测试补丁接缝 |

### 3.3 后端组装顺序与钩子注册契约（防时序回归）

`create_app()` 内强制按以下 **5 阶段顺序**装配，完全杜绝前向引用与中间件错序：
1. **Stage 1 · 基础设施**：`Flask` 配置 → `database` → `regular_executor`（16 线程共享池，不动）→ `FeatureControl`（**先装功能门禁 `before_request`**）→ `register_access` → `register_network` → `register_updates` → `install_ui_assets` → `CredentialCache` → `UnifiedLogins` → `register_security_middleware`（**后装 Origin/CSRF/JSON `before_request` 与 CSP `after_request`**）。
2. **Stage 2 · 会话协调与账号路由**：构造 `WorkspaceSessionCoordinator(app, unified, features, database, credential_cache, bindings=...)` → 注册 `app.extensions['app_identity_recover']` → `register_account_routes(app, coordinator)`。
3. **Stage 3 · 全业务域装配**：
   - `register_coupons` → `register_lingxi` → `register_checkin` → `register_monthly_coupon` → `register_star_day`
   - `register_information` → `register_member_benefits` → `with regular_executor_scope(regular_executor): register_net_age(...)` → `register_mobile_rights`
   - 若 `enable_recharge`: `register_recharge_bridge(...)`（安装 `DispatcherMiddleware`）
   - `PlatformManager(..., regular_executor=regular_executor)`
   - 为既有 `register_information`/`member_benefits`/`net_age`/`mobile_rights`/`platforms` 统一在组装根向 `coordinator` 注册对应的 `verification_busy`、`logout_busy`、`logout_cleanup`、`login_restored` 钩子（**无需改动这些既有已稳定业务模块的公共函数签名**）。
4. **Stage 4 · 调度门禁、导航统计与后台维护**：`features.bind_scheduler(...)`（7 组绑定原样保留）→ `register_navigation_status(...)` → `SessionMaintenance(unified, coordinator.maintain_login)`。
5. **Stage 5 · 最外层安全门**：`app.wsgi_app = AccessGate(app.wsgi_app, access_security, manifest_path_getter=...)`。

> **退登清理顺序精确对齐（`R-H12` / `R-M05` / `R-H09`）**：
> `coordinator.clear_login_states(phone)` 严格按既有语义执行：先逐一执行已注册的业务域 `forget(login_id, phone)`（其中 `mobile_rights`、`member_benefits(phone)`、`net_age(phone)`、`net_age_surprise_scheduler`、`services_queries.cancellations`、`partner_logins`、`platforms`、`star_scheduler`、`monthly_scheduler`、`checkin_scheduler`、`checkin_beans(phone)`、`lingxi_scheduler.cancel_login`、`coupon_uses`、`continuous_checkin`）→ `forget_device_state(database, phone, login_id=login_id)` → `credential_cache.forget(login_id)` → `unified.forget(phone)` → 锁内清理 `lingxi_auth_locks` 与 `chat_states` → 清理 `all_chat_accounts()`。且保留冷重启 `saved is None` 时调用 `forget_device_state(database, phone)` 的兜底分支。

---

## 四、前端 5 个超大 TSX 文件结构性拆分方案

### 4.1 公共基础层轻量化收敛（零 `antd` / 零循环）

仅抽取 **1 个** 真实跨 6 个页面重复的纯工具模块，解决反向依赖并严守 Vite 分包隔离：

| 文件路径 | 预计行数 | 依赖限制 | 职责说明 |
| --- | :---: | --- | --- |
| [`web/src/core/format.ts`](../web/src/core/)（新建） | ~55 | **0 `antd` · 0 React · 0 DOM** | 提供纯 TypeScript 北京时间格式化函数：`formatBeijingTime(value, preset)`，支持 4 种与现网逐字一致的输出格式（`locale`: `StarDayPage`、`dateTimeSeconds`: `RechargePage`/`PlatformsPage`、`dateTimeMinutes`: `CouponsPage`/`AccountManagerCore`、`dateTimeMillis`: `ExecutionDrawer`/`taskModel`）。同时将 `components/ExecutionDrawer.tsx` 改从 `../core/format` 导入，**消除 `components/ -> pages/lingxi-tasks/` 反向跨层依赖**。 |

> **刻意不抽离的项（反过度抽象）**：
> - `web/src/api/*.ts`（`starDay.ts`、`accounts.ts`、`recharge.ts`、`platforms.ts`、`coupons.ts`）与 `web/src/shell/hooks/*`（`useRefreshQueue`、`useVisibilityPoll`、`useSubmitGuard`、`useAccountEpoch`）边界已经清晰，**保持原样不增设多余代理层**。
> - 各页面的类型定义继续保留在对应 `web/src/api/<domain>.ts` 与页面目录内部类型文件中，不强行合并成巨型全局 `types.ts`。

---

### 4.2 拆分方案 #1：`StarDayPage.tsx`（1,568 行 → 页面容器 ~220 行）

**目标目录结构（`web/src/pages/star-day/`）**：

```
web/src/pages/star-day/
├── StarDayPage.tsx           (~220L)  页面容器（WorkspaceShell、顶部操作栏、Tabs、弹窗调度）
├── useStarDayData.ts         (~115L)  状态模型、refresh(openPage)、workingRef 同步锁、mutate、5s 轮询
├── starDayHelpers.tsx        (~85L)   LABELS、renderStarTag、DEFAULT_OFFSETS、OffsetsEditor
├── StarDayAccountsTab.tsx    (~265L)  账号搜索/筛选栏、accountColumns、行操作菜单
├── StarDayBenefitsTab.tsx    (~215L)  当期权益表 (productColumns) + 抢购预约任务表 (jobColumns)
├── StarDayClaimModal.tsx     (~210L)  立即领取 / 10:00 预约抢购弹窗（含 AbortController 目录拉取）
├── StarDayGiftModal.tsx      (~225L)  赠送权益弹窗（含亲友列表异步竞态保护 + OffsetsEditor）
├── StarDaySmsModal.tsx       (~145L)  星动日独立短信恢复弹窗（含 1s 倒计时，绝不自动发短信）
└── StarDayAuxOverlays.tsx    (~155L)  自动设置弹窗 (SettingsModal) + 执行记录抽屉 (RecordsDrawer)
```

- **状态所有权与数据流**：
  - `useStarDayData` 持有页面级 `model`、`loading`、`working`、`workingRef`/`setWorkingSync`、`feedback`、`refresh(openPage)`、`mutate`，并作为单一真相源控制全页并发互斥。
  - 4 个弹窗各自的表单草稿状态（如 `smsCode`、`selectedAccountIds`、`giftModal` 表单项、`signinTime`）全部**下沉至各自 Modal 组件内部**，彻底消除输入验证码或勾选账号时整张主表格重渲染。
  - `StarDayClaimModal` 内部自持 `catalogAbortRef`，关闭或卸载时立即 `abort()`（守护 `R-L02`）。
  - `StarDaySmsModal` 内部的 `setInterval` 严格以 `[open]` 为依赖，输入验证码绝不重建定时器，打开弹窗绝不自动调 `sendStarDayLoginSms`（守护 `F-03` + `R-L02`）。
  - `StarDayPage` 维持 `export function StarDayPage()` 签名不变，零改动 `entries/star-day.tsx` 与 `WorkspaceApp.tsx`。

---

### 4.3 拆分方案 #2：`AccountManagerCore.tsx`（1,480 行 → 门面容器 ~135 行）

**目标目录结构（`web/src/components/`）**：

```
web/src/components/
├── AccountManagerCore.tsx                 (~135L)  公共入口（保持 AccountManagerCore & AccountManagerCoreProps 导出不变）
└── account-manager/
    ├── types.ts                           (~80L)   PoolFilter、SmsAttempt、AccountTone、PHONE_RE/CODE_RE、getAccountTone、getPhoneTail
    ├── useAccountPool.ts                  (~190L)  账号池拉取、pendingReloadRef 延迟补刷、备注编辑(R-M09)、校验/退登、relogin/focus 请求响应
    ├── useAccountLoginFlow.ts             (~255L)  SMS 发送/冷却、滑块挑战(214100)、重登/新增登录完整错误码状态机、1s 倒计时
    ├── AccountStatsHeader.tsx             (~175L)  非嵌入模式标题栏 + 3 张可点击 KPI 统计筛选卡
    ├── AccountPoolList.tsx                (~285L)  共享账号池卡片（搜索/分段筛选、列表行、行内备注编辑、操作按钮、Popconfirm）
    └── AccountLoginForm.tsx               (~245L)  粘性登录/重登表单卡片（重登横幅、手机号/备注/验证码、LoginCaptchaFrame、安全提示）
```

- **状态所有权与关键边界**：
  - `useAccountPool` 与 `useAccountLoginFlow` 之间通过显式回调参数通信（`runAction`、`refreshPool`、`setFeedback`、`onLoginSuccessRef`、`onReloginCancelRef`），严禁互相导入。
  - `workingRef` 与 `editingRemarkRef`、`pendingReloadRef` 同驻 `useAccountPool`，`cancelEditRemark` 末尾保持同步调用 `flushPendingReload()`（守护 `R-M09`）。
  - `AccountPoolList` 与 `AccountStatsHeader` 完整保留 `.ws-acct-*` 类名与 `data-embedded` / `data-active` / `data-selected` / `data-focused` 属性，样式零回归。
  - `AccountManagerCore.tsx` 外部路径、Props 类型和导出名 100% 不变，`AccountsPage.tsx` 及所有测试无需调整 import。

---

### 4.4 拆分方案 #3：`RechargePage.tsx`（1,463 行 → 页面容器 ~175 行）

**目标目录结构（`web/src/pages/recharge/`）**：

```
web/src/pages/recharge/
├── RechargePage.tsx           (~175L)  页面容器（WorkspaceShell、顶部操作、AccountRail、Tabs、抽屉/弹窗挂载）
├── rechargeModel.ts           (~110L)  常量(ACTIVE_JOB_STATES/JOB_LABELS/PRIZE_LABELS)、日期/资格纯函数、TaskTableRow 构建
├── useRechargeWorkspace.ts    (~265L)  工作台数据轮询、CSRF 预热、prizesSeqRef/inviteSeqRef/mutationRef/mountedRef 全量竞态守卫、全部写操作
├── RechargeActivityTab.tsx    (~210L)  「周三领券」Tab 与 activityColumns
├── RechargeCheckinTab.tsx     (~225L)  「连续打卡」Tab、7 天连续进度条与 checkinColumns
├── RechargeTasksTab.tsx       (~215L)  「任务记录」Tab、筛选/搜索、多选停止栏与 taskColumns
├── RechargeDrawers.tsx        (~150L)  官方奖品记录抽屉 (PrizesDrawer) + 领取历史抽屉 (JobDetailDrawer)
└── RechargeModals.tsx         (~190L)  停止本周确认弹窗 + 连续打卡自动设置弹窗 + 好友助力邀请弹窗
```

- **状态所有权与关键边界**：
  - 全部异步竞态核心 ref（`prizesSeqRef`、`inviteSeqRef`、`mutationRef`、`mountedRef`、`prevSelectedLoginRef`）集中收敛在 `useRechargeWorkspace` 内，对外仅暴露原子动作（如 `openPrizesForLogin`、`closePrizesDrawer`、`openInviteForLogin`、`closeInviteModal`、`copyInviteText`、`handleSaveCheckinSettings`），彻底杜绝 UI 子组件绕过版本号守卫直接 `setState`（守护 `R-M06`）。
  - `RechargeTasksTab` 内部自持纯视图状态 `taskFilter`、`taskSearch`、`selectedTaskIds`，切换 `selectedLogin` 时同步重置勾选。
  - 保留 `handleTabChange` 的 URL `?tab=` 同步与 `F-09`（切至连续打卡先展示本地缓存进度，不自动刷上游）。
  - `web/src/api/recharge.ts` 的 `clearCsrfCache()` 与 403 `CSRF_REJECTED` 非幂等零重放机制（`R-H04`）完全不改动。

---

### 4.5 拆分方案 #4：`PlatformsPage.tsx`（1,341 行 → 页面容器 ~195 行）

**目标目录结构（`web/src/pages/platforms/`）**：

```
web/src/pages/platforms/
├── PlatformsPage.tsx          (~195L)  页面容器（Hero、3 张汇总 KPI 卡、Tabs、按 Tab 条件触发的 focus/5s 轮询）
├── usePlatformsFeatures.ts    (~190L)  功能/活动包状态、featuresWorkingRef 同步守卫(R-H02)、排序/开关/导入(R-M18)/移除
├── PlatformFeaturesTab.tsx    (~290L)  功能列表 Table、Ed25519 签名输入框与高信任提示、ZIP 导入、永久移除确认 Modal
├── usePlatformNetwork.ts      (~125L)  网络监听状态、netDirtyRef、refreshNetwork(?refresh=1)、保存与端口切换跳转
├── PlatformNetworkTab.tsx     (~235L)  IPv4/IPv6 开关、端口设置、自定义监听地址与网卡状态卡片
├── PlatformAccessTab.tsx      (~180L)  访问密码设置/修改表单、250ms 冷却倒计时、退出登录
└── PlatformUpdatesTab.tsx     (~115L)  版本检测状态、推荐包下载与 Release Notes 展示
```

- **状态所有权与关键边界**：
  - 4 个子管理域天然正交：仅将顶层 KPI 卡与“刷新”按钮所需的只读摘要（`enabledPlatformCount`/`activePlatformCount`、`network` 端口与监听态、`accessStatus`、`updates`）保留在各自 Hook 返回值或轻量状态中，由 `PlatformsPage` 汇聚展示。
  - `usePlatformsFeatures` 严格维持 `setFeaturesWorkingSync` 同步更新 `featuresWorkingRef.current` 并在 4 个写处理器 `finally` 中先清 ref 再 `await refreshPlatforms()`（守护 `R-H02`）。
  - `PlatformsPage` 严格维持 `activeTabRef.current === 'network'`（focus）与 `activeTab === 'network' && !netSaving`（5s 轮询）守卫，非网络 Tab 绝不发 `/api/network/status`，点击“刷新地址”发送 `?refresh=1`（守护 `R-H20`）。
  - `PlatformFeaturesTab` 完整保留 Ed25519 签名输入（`#platforms-package-signature`）、高信任进程内执行提示与 `window.confirm` 文本（守护 `R-M18`）。

---

### 4.6 拆分方案 #5：`CouponUseModal.tsx`（1,216 行 → 弹窗容器 ~180 行）及卡券共享层

**目标目录结构（`web/src/pages/coupons/`）**：

```
web/src/pages/coupons/
├── couponConstants.ts         (~55L)   【新增】CouponsPage 与 CouponUseModal 共享常量(LOGIN_REQUIRED_CODES/USE_NAMES/REDEMPTION_KINDS/ALIPAY_URL_RE/CATEGORIES/COUPON_STATES)与 CouponModalMode
├── couponRiskBridge.ts        (~165L)  【新增】纯浏览器安全风控 iframe 协议桥(prepareExchangeRisk/isSameOriginMessage/createRiskRequestId)，零 React 依赖
├── useCouponUseFlow.ts        (~370L)  【新增】多步用券/支付/锁单/取消/重登恢复核心状态机（统一 7 处重复 ApiError 处理，保留 callbacksRef/loadersRef/[mode]/generationRef/riskAbortRef）
├── CouponPreparePanel.tsx     (~95L)   【新增】准备阶段表单视图（充值档位 Select、短信验证码输入/发送、重登恢复提示 Alert）
├── CouponPaymentPanel.tsx     (~115L)  【新增】支付宝付款视图（实付/到账、QR 码、打开/复制/刷新链接、内联取消订单确认 Alert）
├── CouponUseModal.tsx         (~180L)  【瘦身】Modal 壳、基础信息 Descriptions、Footer 操作区、CouponCaptchaFrame、错误/提示 Alert 与使用说明 Collapse；原样重导出 CouponModalMode & CouponUseModalProps
└── CouponsPage.tsx            (~1000L 必做阶段仅切用 couponConstants + core/format；可选 Phase 4 进一步拆至 ~350L)
```

- **状态所有权与关键边界（P0 `R-C03` + `R-M16` 最高优先级保护）**：
  - `useCouponUseFlow` **刻意不强行拆为多个互相调用的子 Hook**：因为 `triggerRelogin`、`runPrepare`、`loadPaymentInternal`、`loadOrderStatusInternal`、`loadLockedInternal` 存在真实业务状态转换回路（例如 `locked` 查到待支付订单自动切入 `payment`；任意一步遇 401 切入 `relogin` 并在恢复后回到对应步骤）。保持在单一 `useCouponUseFlow` 内并收口 7 处重复的 `ApiError -> onApplyAccount -> triggerRelogin` 处理逻辑，既减少 ~70 行冗余，又避免循环 Hook 依赖。
  - `useCouponUseFlow` 内部**逐字保留** `callbacksRef`、`loadersRef`、`generationRef`、`riskAbortRef` 与 `useEffect(..., [mode])` 精确单依赖，确保 `R-C03` 3 项父子联动集成测试 100% 稳定。
  - `couponRiskBridge.ts` 完整保留 `RISK_FRAME_SRC = '/static/coupon-risk.html'`、`RISK_SERVER_RE`、`sandbox="allow-scripts allow-same-origin"`、`event.source === frameWindow`、`isSameOriginMessage`、`token`/`lid` 长度与换行/分号校验、40s 超时与 `AbortSignal` 立即移除 iframe（守护 `R-M16`）。
  - **关于 `CouponsPage.tsx`（1,041 行）的分层处理**：
    - **必做范围（Phase 3E）**：切用 `couponConstants.ts` 与 `core/format.ts` 消除重复常量/时间函数（零改动 `applyAccount`、5 个稳定 `useCallback` 及 `R-M10` 代数 ref）。
    - **可选扩展（Phase 4，执行前可二次确认）**：在不改动 `CouponsPage` 数据拉取与 `R-C03`/`R-M10` 回调稳定层的前提下，仅将纯展示区块拆为 `CouponFilterBar.tsx`（~115L）、`CouponGroupList.tsx`（~220L，含桌面 Table 与移动端卡片）与 `CouponDetailModal.tsx`（~65L），将 `CouponsPage.tsx` 降至 ~420 行。

---

## 五、既有修复成果回归保护矩阵

下表映射上一轮（62/62）中直接覆盖本专项重构文件的关键修复，作为代码评审与自动化门禁的强制核查项：

| 修复编号 | 受保护的不变量 | 涉及重构目标 | 强制回归测试套件 |
| :---: | --- | --- | --- |
| **R-C02** | 三端组件停机异常隔离，不中断后续组件与 SQLite 关闭 | `workspace/lifecycle.py`, `app.py`, `desktop.py`, `android_runtime.py` | `test_audit_regressions.py`, `test_desktop_runtime.py`, `test_android_runtime.py` |
| **R-C03** | `CouponUseModal` 遇 401 附 `account` 严格单次调用且父刷新不清空短信 | `useCouponUseFlow.ts`, `CouponUseModal.tsx`, `CouponsPage.tsx` | `auditRegressions.test.tsx`（3 项父子集成测试） |
| **R-C04** | Docker 伪造 `Host`+私网 IP 绝不获得本地插件管理权限 | `workspace/security_middleware.py`, `app.py`（`AccessGate` 层级） | `test_activity_plugins.py`, `test_audit_regressions.py` |
| **R-C05** | `unified.load_error` 经 `AccountsView` 透传全部 7 调度器，保护态零清库 | `workspace/session_coordinator.py`, 各 `features/*/routes.py` | `test_audit_regressions.py`, `test_wednesday_checkin.py` |
| **R-H02** | `PlatformsPage` 4 写操作同步 `featuresWorkingRef` 守卫 + `finally` 立即刷新 | `usePlatformsFeatures.ts`, `PlatformFeaturesTab.tsx` | `p1Wave1a.test.tsx`（4 项用例） |
| **R-H04** | `/recharge` 非幂等写遇 `403 CSRF_REJECTED` 清缓存并预热、永不自动重放 | `web/src/api/recharge.ts`（不改动）, `useRechargeWorkspace.ts` | `auditRegressions.test.tsx` |
| **R-H07** | `mobile_rights.verification_busy()`（不含 `pending`）接 `app_verification_busy` 防自锁；`busy_login()` 接维护与退登 | `workspace/session_coordinator.py`, `app.py` | `test_mobile_rights.py` |
| **R-H09** | `CheckinBeans.busy_login()` 纳入退登检查；双端退登 409/503 全返 JSON 零 500 | `workspace/session_coordinator.py`, `workspace/account_routes.py`, `workspace/recharge_bridge.py` | `test_account_center.py`, `test_recharge_activity.py` |
| **R-H12** | 账号退登彻底清理 14 域（含冷重启传 `phone`）与内存缓存 | `workspace/session_coordinator.py`, 各 `routes.py` 退登钩子 | `test_logout_and_delete_cleanup.py` |
| **R-H13 / R-M21** | `load_error` 下写登录接口返 503；三端停机关闭 `database.close()` | `workspace/account_routes.py`, `workspace/lifecycle.py` | `test_storage_resilience.py`, `test_p2_wave2b_db.py` |
| **R-H17** | 远端 `/_desktop/*` 全 403，本机仅白名单放行 `POST /_desktop/{open,quit}` | `workspace/security_middleware.py`, `app.py` | `test_access_security.py`, `test_desktop_runtime.py` |
| **R-H20** | `PlatformsPage` 非网络 Tab 禁轮询网络、`?refresh=1` 强制刷新 | `PlatformsPage.tsx`, `usePlatformNetwork.ts` | `p1Wave1d.test.tsx`, `test_network_live.py` |
| **R-M05 / R-M14** | 退登清 `chat_states`、锁序 `phone_lock -> operation_lock -> scheduler.lock`、无冗余调用与静默吞错 | `workspace/session_coordinator.py`, `workspace/recharge_bridge.py` | `test_account_center.py`, `test_recharge_scheduler.py` |
| **R-M06** | `RechargePage` 奖品抽屉/邀请弹窗序号与账号双校验 + 打卡设置防连击 | `useRechargeWorkspace.ts`, `RechargeDrawers.tsx`, `RechargeModals.tsx` | `p2Wave2dA.test.tsx` |
| **R-M09** | `AccountManagerCore.cancelEditRemark` 立即 `flushPendingReload()` | `account-manager/useAccountPool.ts` | `p2Wave2dA.test.tsx` |
| **R-M10** | `CouponsPage` 卸载中止在途提醒探测与 pending 定时器 | `CouponsPage.tsx` | `p2Wave2dB.test.tsx` |
| **R-M12** | 零死导入、零 `_s()`/`_u()` 反向循环、全模块可独立冷导入 | 全部新增后端模块与 `app.py` | `test_p2_wave2e_cleanup.py` + 新增冷导入与循环检查 |
| **R-M16** | 卡券风控 JS 严格隔离于哈希锁 CSP 隐藏沙箱 iframe，`postMessage` 严校 `origin`/`source` | `couponRiskBridge.ts`, `workspace/security_middleware.py` | `p2Wave2cM16.test.tsx`, `test_coupon_captcha.py`, `test_coupon_workflow.mjs` |
| **R-M17** | 主应用 `X-CSRF-Token` + 双端含协议精确 `Origin` 校验 + 精确 4 豁免 | `workspace/security_middleware.py` | `test_p2_wave2c_csrf.py`, `p2Wave2cCsrf.test.tsx` |
| **R-M18** | Ed25519 签名透传与高信任边界提示、默认 fail-closed | `usePlatformsFeatures.ts`, `PlatformFeaturesTab.tsx` | `p1Wave1a.test.tsx`, `test_activity_plugins.py` |
| **R-M27** | 常规 16 共享池 + 2 抢购独立池(12+12) + 灵犀 1–1024 + `recharge/app.py` 封顶 8 **原样保留** | `app.py`, `features/*/routes.py`, `workspace/recharge_bridge.py` | `test_p2_wave2e_pools.py` |
| **R-M28** | `/access` 与 `/feature-disabled` 零 `antd`、`vendor-antd` < 500 KB、无循环分包告警、`p0-sandbox` 默认不出包 | `web/src/core/format.ts`, 所有拆分 TSX | `vite build` + `manifest.json` 审计 + `test_ui_assets.py` + `p2Wave2eM28.test.tsx` |
| **R-L02 / R-L03** | `StarDayPage` 短信输入不重建 1s 定时器、卸载取消目录请求、设置防连击；Vitest stderr = 0 字节、Python `-W default` 0 警告 | `StarDaySmsModal.tsx`, `StarDayClaimModal.tsx`, 全仓 | `p2Wave2dB.test.tsx`, 全量 Vitest & Python |

---

## 六、分阶段迁移方案与每阶段门禁

遵循**小步可验证、单阶段可独立回滚、前后端解耦推进**原则，划分为 5 个清晰阶段（含 1 个可选扩展阶段）：

### Phase 0 · 基线锁定与契约快照（无业务变更）
- **任务**：
  1. 记录当前全量基线输出（Python 1,830 + 113、Node 311、Vitest 87、`tsc --noEmit`、`vite build` 产物体积与 `manifest.json` 闭环）。
  2. 导出 `app.py` 当前 `url_map`（路径 + HTTP 方法 + endpoint 名）与 `app.extensions` 键清单作为黄金对比基线（写入临时校验脚本或新增架构回归测试）。
- **门禁**：基线全绿，确认工作区洁净。

### Phase 1 · 后端基础设施、安全中间件、生命周期与会话协调器拆分
- **目标文件**：
  - 新建 `workspace/security_middleware.py`、`workspace/lifecycle.py`、`workspace/session_coordinator.py`、`workspace/account_routes.py`。
  - 瘦身 `app.py` 对应段落（先不拆 5 个业务域和 `recharge_bridge`，风险半径最小化）。
  - 将 `desktop.py` 与 `workspace/clients/android_runtime.py` 的重复启停循环切换至 `workspace/lifecycle.py`（保持平台差异步骤完全等价）。
  - 同步修复预发现的 `tests/test_session_recovery.py:287` 既成假绿补丁（`app.CouponClient.query` → `features.coupons.use.CouponClient.query` + 断言 `self.saved.token == 'new-lingxi-token'`）。
- **验证命令与退出门禁**：
  - `.venv/bin/python -W default -m unittest tests/test_p2_wave2c_csrf.py tests/test_access_security.py tests/test_account_center.py tests/test_session_recovery.py tests/test_app_refresh.py tests/test_app_login_captcha.py tests/test_protocol.py tests/test_desktop_runtime.py tests/test_android_runtime.py tests/test_logout_and_delete_cleanup.py tests/test_p2_wave2b_db.py tests/test_audit_regressions.py`
  - 冷导入校验：`for m in workspace.security_middleware workspace.lifecycle workspace.session_coordinator workspace.account_routes; do .venv/bin/python -c "import $m"; done`
  - 确认 `url_map`、`app.extensions` 键集合、`S-03` 边界 100% 一致。
- **回滚策略**：独立提交，若出现锁序或鉴权异常可直接 `git revert` 该阶段提交。

### Phase 2 · 后端业务域路由拆分与 `app.py` 组装根收口
- **分批顺序（由简到繁，每批均可独立跑对应单测）**：
  - **2A**：`features/monthly_coupon/routes.py` + `features/star_day/routes.py`
  - **2B**：`features/checkin/routes.py` + `features/coupons/routes.py`
  - **2C**：`features/lingxi/routes.py` + `workspace/recharge_bridge.py`
  - **2D**：整理 `app.py` 为最终 ~185 行薄组装根，补充架构回归测试（验证全量 `url_map`、全量 `app.extensions` 键、新增模块 AST 零死导入与零循环冷导入、`build_android.py --stage-only` 覆盖全部新增 `.py` 文件）。
- **验证命令与退出门禁**：
  - 全量 Python 主测试集（1,830+）+ 活动子测试集（113）+ Node 旧页测试（311）全部 `0 failed / 0 errors / 0 warnings`。
  - 重点通过 `test_p2_wave2e_pools.py`（证明 R-M27 线程池参数零变化）与 `test_p2_wave2e_cleanup.py`（证明零死导入）。
  - 执行 `.venv/bin/python build_tools/build_android.py --stage-only` 核验所有新文件均已自动进入 Android staging（验收后清理 `.build/android-python`）。

### Phase 3 · 前端共享格式化收敛与 5 个超大 TSX 文件逐一拆分
严格按**“先低耦合、后高风险”**顺序逐文件拆分与即时验收（每个子波次独立验证 `tsc` + 对应 Vitest + `vite build`）：

- **Wave 3A · 公共格式化收敛**：
  - 新建零 `antd` 的 `web/src/core/format.ts`；将 `ExecutionDrawer.tsx` 与 `taskModel.ts` 切换至 `core/format.ts`，消除反向依赖。
- **Wave 3B · `PlatformsPage.tsx`（1,341L → ~195L）**：
  - 4 个独立管理域拆分最清晰、耦合最低，适合打头阵。
  - 专项回归：`p1Wave1a.test.tsx`（`R-H02`/`R-M18`）、`p1Wave1d.test.tsx`（`R-H20`）、`p3DailyPages.test.tsx`、`p2CoverageGap.test.tsx`。
- **Wave 3C · `StarDayPage.tsx`（1,568L → ~220L）**：
  - 拆离 2 Tab + 3 核心弹窗 + 辅助浮层 + `useStarDayData`。
  - 专项回归：`p4AndP5Pages.test.tsx`（`F-02`/`F-03`）、`p2Wave2dB.test.tsx`（`R-L02`）、`p2CoverageGap.test.tsx`。
- **Wave 3D · `RechargePage.tsx`（1,463L → ~175L）**：
  - 拆离 3 Tab + 抽屉/弹窗 + `useRechargeWorkspace` + `rechargeModel`。
  - 专项回归：`p4AndP5Pages.test.tsx`（`F-09`）、`p2Wave2dA.test.tsx`（`R-M06`）、`auditRegressions.test.tsx`（`R-H04`）。
- **Wave 3E · `AccountManagerCore.tsx`（1,480L → ~135L）**：
  - 拆离 `useAccountPool` + `useAccountLoginFlow` + 3 UI 分区，保持外部导出零变化。
  - 专项回归：`p2AccountsAndInfo.test.tsx`、`p2Wave2dA.test.tsx`（`R-M09`）、`auditRegressions.test.tsx`。
- **Wave 3F · `CouponUseModal.tsx`（1,216L → ~180L）+ `couponConstants.ts` 共享**：
  - 放在最后执行（风险最高，直接涉及 `R-C03` 与 `R-M16` 安全风控 iframe）；先拆纯协议 `couponRiskBridge.ts` 和共享常量 `couponConstants.ts`（`CouponsPage` 同步切用常量与 `core/format.ts`），再拆 `useCouponUseFlow.ts` 与 `CouponPreparePanel`/`CouponPaymentPanel`。
  - 专项回归：`auditRegressions.test.tsx`（`B-03` + `R-C03` 3 项父子联动）、`p2Wave2cM16.test.tsx`（iframe 隔离与卸载清理）、`p4AndP5Pages.test.tsx`（`F-07`）、`p2Wave2dB.test.tsx`（`R-M10`）。

### Phase 4 · 可选扩展（`CouponsPage.tsx` 视图瘦身）与全栈终验
- **可选任务（执行前由用户确认是否一并纳入）**：若希望全仓所有非测试 TSX 文件均低于 1,000 行，可在 Wave 3F 完成后将 `CouponsPage.tsx`（1,041L）的纯展示区拆出 `CouponFilterBar.tsx`、`CouponGroupList.tsx`、`CouponDetailModal.tsx`（保留 `CouponsPage.tsx` 数据流与 `R-C03`/`R-M10` 守卫，行数降至 ~420L）。
- **全栈终验与产物审计**：执行第七节全部验收命令与结构门禁。

---

## 七、回归测试清单与最终验收标准

### 7.1 自动化验收套件（必须 100% 通过）

| 序号 | 验收维度 | 执行命令 | 强制通过标准 |
| :---: | --- | --- | --- |
| 1 | Python 主测试集 | `.venv/bin/python -W default -m unittest discover -s tests -p 'test_*.py'` | 0 failed，0 errors，0 warnings（保持 ≥ 1,830 项，仅允许原有 10 项平台/离线跳过） |
| 2 | Python 活动子测试集 | `.venv/bin/python -W default -m unittest discover -s activities -p 'test_*.py'` | 113/113 passed，0 warnings |
| 3 | Node 旧页/工作流测试 | `node --test tests/*.mjs activities/*/tests/*.mjs` | 311/311 passed，0 warnings |
| 4 | TypeScript 静态检查 | `cd web && npm run typecheck` | `tsc --noEmit` 0 errors |
| 5 | 前端 Vitest 单元测试 | `cd web && npx vitest run` | 16+/16+ 文件，≥ 87 用例全绿，**stderr = 0 字节** |
| 6 | 前端 Vite 构建与分包审计 | `cd web && npm run build` + `manifest.json` 校验 | 0 循环分包告警、0 空包告警、0 超 500 KB 告警；`/access` 与 `/feature-disabled` 零 `antd`；`p0-sandbox` 默认未输出 |
| 7 | 后端静态架构门禁（新增） | AST 零死导入 + 零循环冷导入 + `url_map`/`extensions` 契约比对 | 全部新增后端模块无死导入、无 `_s()`/`_u()` 反向循环、可独立冷导入；所有路由路径与 `app.extensions` 键与 Phase 0 基线完全一致 |
| 8 | 三端打包前置检查 | `build_tools/build_android.py --stage-only`（只检 staging）+ `docker build` + `build_tools/smoke_docker.py` | Android staging 包含全部新增 `.py` 且无私密数据；Docker 冒烟两轮重启持久化退出码 0 |

### 7.2 结构性重构量化验收标准

| 指标 | 重构前基线 | 验收目标 | 核验方式 |
| --- | :---: | :---: | --- |
| `app.py` 总行数 / `create_app` 圈复杂度 | 1,670 行 / CC 486 | **≤ 250 行 / CC ≤ 40** | `wc -l` + Python AST |
| 后端三端重复生命周期代码 | 3 处（`app.py` / `desktop.py` / `android_runtime.py`） | **收敛至 1 处（`workspace/lifecycle.py`）** | 源码核查 |
| 5 个 R-M27 核心 TSX 文件行数 | 1,216 – 1,568 行 | **各主文件 ≤ 260 行，所有拆出子文件 ≤ 400 行** | `wc -l` |
| 前端跨层反向依赖 | `ExecutionDrawer -> pages/lingxi-tasks/taskModel` | **0 处 `components/ -> pages/` 反向导入** | 静态 grep / TS 检查 |
| 循环依赖（Python & TypeScript/Rollup） | 0（须维持） | **严格 0 循环导入、0 Rollup circular chunk 警告** | 冷导入脚本 + `vite build` |
| R-M27 线程池配置（不重复修改核验） | 3 常驻池（16 共享 + 12 + 12 = 40），`recharge` 封顶 8，灵犀 1–1024 | **参数与 `workspace/feature_runtime.py`、`recharge/app.py` 零改动** | `git diff` + `test_p2_wave2e_pools.py` |
| `S-03` 边界核验 | 跳过（7 条边界原样） | **`workspace/network_access.py`、`workspace/access_security.py`、`docker-compose.yaml` 零改动** | `git diff` 核验 |
| 数据库结构与加密格式 | SQLite 既有表结构与跨端密钥 | **零 Schema 变更、零存储格式变更** | `git diff workspace/accounts/` + 实库重启测试 |
| API 契约与 UI 样式 | 既有 72 条根路由 + `/recharge` + `tokens.css` | **URL/方法/状态码/响应字段/CSS 类名 100% 保持不变** | `url_map` 快照 + 全量测试 |

### 7.3 实施前待确认项（仅 1 项范围边界）

- **`CouponsPage.tsx`（当前 1,041 行）**：Phase 3F 必做部分会将其公共常量与时间格式化迁至 `couponConstants.ts` / `core/format.ts`（降至 ~1,000 行，风险极低）。请确认是否在 Phase 4 一并对其展示层做轻量拆解（拆出筛选条、分组列表、详情弹窗，降至 ~420 行），还是严格限定仅拆分原 `R-M27` 指定的 5 个 TSX 文件。
