# 灵犀工作台（Lingxi Workspace）R-M27 超大文件结构性拆分专项重构验收报告

> **方案依据**：[`fix/R-M27_REFACTOR_PLAN.md`](./R-M27_REFACTOR_PLAN.md)、[`fix/REMEDIATION_RESULT.md`](./REMEDIATION_RESULT.md)、[`AGENTS.md`](../AGENTS.md)
> **执行日期**：2026-11-27
> **Git 分支**：`refactor/r-m27-modularization`（基线提交 `9fef118`）
> **最终核验结论**：**PASS（Independent Verifier 独立核验通过，0 缺陷）—— R-M27 剩余结构性拆分事项已完成**

---

## 一、执行总览与 Agent 团队分工

本次专项在独立分支 `refactor/r-m27-modularization` 上严格按 `fix/R-M27_REFACTOR_PLAN.md` 执行，完整保留既有 62/62 项审计修复成果、`R-M27` 线程池收敛与并发封顶、`S-03` 全部 7 条边界、API 契约、业务状态机、数据库结构与 UI 交互样式，不引入任何新第三方依赖，未覆盖任何已有未提交文件。

| 团队角色 | 职责与严格文件所有权边界 | 执行成果与状态 |
| --- | --- | --- |
| **Coordinator** | 分支创建、Phase 0 契约基线锁定（`url_map`/`extensions`/钩子顺序）、共享前端模块（`web/src/core/format.ts`、`web/src/pages/coupons/couponConstants.ts`、`ExecutionDrawer.tsx`、`taskModel.ts`）管理、冲突隔离、集成与报告收口 | 已完成（消除 `components/ -> pages/` 反向依赖） |
| **Backend Agent** | `app.py` 组合根瘦身、三端生命周期收敛（`desktop.py`/`android_runtime.py`）、10 个新增后端模块、修复既有 `test_session_recovery.py:287` 假绿补丁与 `test_p2_wave2b_db.py:212-215` 停机断言、新增架构门禁测试 `tests/test_r_m27_modularization.py` | 已完成（Phase 1 & 2A–2D 分阶段回归全绿） |
| **Frontend Agent #1** | 独占 `web/src/pages/platforms/*`（拆分 `PlatformsPage.tsx`） | 已完成（1,341 → 206 行，专项 Vitest 25/25） |
| **Frontend Agent #2** | 独占 `web/src/pages/star-day/*`（拆分 `StarDayPage.tsx`） | 已完成（1,568 → 235 行，专项 Vitest 25/25） |
| **Frontend Agent #3** | 独占 `web/src/pages/recharge/*`（拆分 `RechargePage.tsx`） | 已完成（1,463 → 200 行，专项 Vitest 20/20） |
| **Frontend Agent #4** | 独占 `web/src/components/AccountManagerCore.tsx` 及 `account-manager/*` | 已完成（1,480 → 168 行，专项 Vitest 18/18） |
| **Frontend Agent #5** | 独占 `web/src/pages/coupons/*`（拆分 `CouponUseModal.tsx`；`CouponsPage.tsx` 仅做 Phase 3F 共享常量与时间格式切换） | 已完成（1,216 → 202 行，专项 Vitest 27/27） |
| **QA Agent** | 全量 `tsc --noEmit`、Vite 生产构建 + `manifest.json` 分包审计、全量 Vitest、Node 旧页测试、全量 Python 主/活动测试、Android staging 核验与 Docker 构建 + Smoke Test | 7/7 套件全部通过 |
| **Independent Verifier** | **不参与任何代码编写（严格只读）**，独立审计 `git diff` 越界检查、源码安全/并发/UI 不变量、量化门禁、Phase 0 契约比对及全量测试复测 | **PASS（0 缺陷，0 文件改动）** |

---

## 二、重构前后文件行数与复杂度对比

### 2.1 核心目标文件汇总

| 维度 | 目标文件 | 重构前行数 | 重构后主文件行数 | 目标上限 | 拆出子模块数（行数区间） | 关键复杂度 / 指标变化 | 验收结论 |
| --- | --- | :---: | :---: | :---: | :---: | --- | :---: |
| **后端核心** | [`app.py`](../app.py) | 1,670 | **189** | ≤ 250 | 10 个模块（84–562 行） | `create_app()`：1,548 行 / CC 480 → **106 行 / CC 6**（目标 ≤ 40） | **PASS** |
| **三端生命周期** | `desktop.py` / `android_runtime.py` | 286 / 87 | **268 / 67** | 统一收口 | 收口至 `workspace/lifecycle.py`（88 行） | 3 处重复启停循环收敛为 **1 处** | **PASS** |
| **前端 TSX #1** | [`StarDayPage.tsx`](../web/src/pages/star-day/StarDayPage.tsx) | 1,568 | **235** | ≤ 260 | 8 个子模块（93–320 行，全部 ≤ 400） | 4 Modal 草稿状态与搜索筛选下沉 | **PASS** |
| **前端 TSX #2** | [`AccountManagerCore.tsx`](../web/src/components/AccountManagerCore.tsx) | 1,480 | **168** | ≤ 260 | 6 个子模块（89–396 行，全部 ≤ 400） | 账号池与登录状态机单向解耦 | **PASS** |
| **前端 TSX #3** | [`RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx) | 1,463 | **200** | ≤ 260 | 7 个子模块（128–388 行，全部 ≤ 400） | 全部竞态 ref 集中收敛于 Hook | **PASS** |
| **前端 TSX #4** | [`PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx) | 1,341 | **206** | ≤ 260 | 6 个子模块（118–381 行，全部 ≤ 400） | 4 个独立管理域彻底隔离 | **PASS** |
| **前端 TSX #5** | [`CouponUseModal.tsx`](../web/src/pages/coupons/CouponUseModal.tsx) | 1,216 | **202** | ≤ 260 | 5 个新建子模块 + 1 个共享常量（41–393 行，全部 ≤ 400） | 协议桥 0 React 依赖；统一 7 处 ApiError 恢复 | **PASS** |
| **关联清理** | [`CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx) | 1,041 | **1,009** | Phase 3F 仅切共享 | 复用 `couponConstants.ts` 与 `core/format.ts` | 保留 `R-C03`/`R-M10` 零风险；可选 Phase 4 延后 | **PASS** |
| **共享公共层** | [`web/src/core/format.ts`](../web/src/core/format.ts) | 新建 | **66** | 0 antd/React/DOM | `ExecutionDrawer.tsx` 改引 `../core/format` | `components/ -> pages/` 反向依赖 **1 → 0** | **PASS** |

---

## 三、模块结构与依赖关系

### 3.1 后端目标分层架构（严格单向 DAG）

```mermaid
flowchart TD
    subgraph L3["Layer 3 · 入口与组装根 (Composition Root)"]
        APP["app.py (189L)<br/>5阶段 create_app (106L, CC=6) / get_app / CLI"]
        DESK["desktop.py (268L)"]
        AND["workspace/clients/android_runtime.py (67L)"]
    end

    subgraph L2["Layer 2 · 业务域注册与路由层 (Domain Routes & Bridges)"]
        ACC_R["workspace/account_routes.py (320L)"]
        REC_B["workspace/recharge_bridge.py (208L)"]
        CPN_R["features/coupons/routes.py (204L)"]
        CHK_R["features/checkin/routes.py (204L)"]
        MC_R["features/monthly_coupon/routes.py (84L)"]
        SD_R["features/star_day/routes.py (112L)"]
        LX_R["features/lingxi/routes.py (242L)"]
        EXIST["既有 register_* 模块<br/>information / member_benefits / net_age / mobile_rights / platform_manager / navigation_status"]
    end

    subgraph L1["Layer 1 · 工作台核心服务层"]
        SEC["workspace/security_middleware.py (96L)<br/>Origin / CSRF / JSON / CSP"]
        SESS["workspace/session_coordinator.py (562L)<br/>AuthRuntimeBindings / AccountsView / 会话协调器"]
        LIFE["workspace/lifecycle.py (88L)<br/>统一 9 组件启动与异常隔离停机"]
    end

    subgraph L0["Layer 0 · 基础设施与既有领域实现（保持不变）"]
        INFRA["workspace/accounts/* · feature_runtime (16共享池不动) · feature_control<br/>access_security (S-03不动) · network_access (S-03不动) · recharge/* (封顶8不动)"]
    end

    APP --> ACC_R & REC_B & CPN_R & CHK_R & MC_R & SD_R & LX_R & EXIST
    APP --> SEC & SESS & LIFE
    DESK --> LIFE
    AND --> LIFE
    ACC_R & REC_B & CPN_R & CHK_R & MC_R & SD_R & LX_R --> SESS
    SEC & SESS & LIFE --> INFRA
```

**后端模块清单与依赖规则**：
- **零循环导入、零死导入、全部位于 Android 显式白名单目录**（`workspace/` 与 `features/{coupons,checkin,monthly_coupon,star_day,lingxi}/`，未在 `recharge/` 新增文件）：
  - [`workspace/security_middleware.py`](../workspace/security_middleware.py)（96 行）：`register_security_middleware(app)`，维护 `workspace_csrf_token`、`GET /api/csrf`、严格 `Origin` + 双命名空间 CSRF + 4 精确豁免、严格 CSP / 代理 `sandbox` CSP / `/static/coupon-risk.html` 哈希锁 CSP。
  - [`workspace/lifecycle.py`](../workspace/lifecycle.py)（88 行）：`start_runtime_services(app)` 与 `stop_runtime_services(app, *, server=None, extra_steps=(), label='服务')`，统一三端 9 组件启动与异常隔离停机序列（`R-C02`、`R-M21`）。
  - [`workspace/session_coordinator.py`](../workspace/session_coordinator.py)（562 行）：`AuthRuntimeBindings`、`AccountsView` 与 `WorkspaceSessionCoordinator`，通过显式钩子注册消除原 `create_app()` 内部后绑定闭包循环，并通过注入式延迟查找 lambda 保留 `app.AppLoginSession`/`exchange_cookie`/`verify_token`/`chat` 单测 monkeypatch 接缝（零 `import app`）。
  - [`workspace/account_routes.py`](../workspace/account_routes.py)（320 行）：共享账号管理 13 条路由与 `LoginStorageError` 503 处理器。
  - [`workspace/recharge_bridge.py`](../workspace/recharge_bridge.py)（208 行）：`/recharge` WSGI 子应用挂载、功能门禁与充值侧退登锁序/维护钩子。
  - [`features/coupons/routes.py`](../features/coupons/routes.py)（204 行）、[`features/checkin/routes.py`](../features/checkin/routes.py)（204 行）、[`features/monthly_coupon/routes.py`](../features/monthly_coupon/routes.py)（84 行）、[`features/star_day/routes.py`](../features/star_day/routes.py)（112 行）、[`features/lingxi/routes.py`](../features/lingxi/routes.py)（242 行）：各自领域装配、路由、错误处理器与协调器钩子注册。
  - [`tests/test_r_m27_modularization.py`](../tests/test_r_m27_modularization.py)（339 行）：6 项架构契约回归测试（行数与 CC 上限、159 条路由与 33 个扩展键基线、请求钩子序、AST 零死导入与零 `_s()`/`_u()`、10 模块子进程冷导入、Android 白名单覆盖）。

### 3.2 前端模块结构与单向依赖树

```mermaid
flowchart LR
    CORE["web/src/core/format.ts (66L)<br/>0 antd · 0 React · 0 DOM"]

    EXEC["components/ExecutionDrawer.tsx"] --> CORE
    TASKM["pages/lingxi-tasks/taskModel.ts"] --> CORE

    subgraph P1["pages/platforms/ (PlatformsPage 206L)"]
        PF_H["usePlatformsFeatures (245L) · usePlatformNetwork (190L)"]
        PF_UI["PlatformFeaturesTab (381L) · PlatformNetworkTab (195L)<br/>PlatformAccessTab (217L) · PlatformUpdatesTab (118L)"]
    end

    subgraph P2["pages/star-day/ (StarDayPage 235L)"]
        SD_H["useStarDayData (93L) · starDayHelpers (122L)"]
        SD_UI["StarDayAccountsTab (320L) · StarDayBenefitsTab (232L)<br/>ClaimModal (249L) · GiftModal (287L) · SmsModal (141L) · AuxOverlays (178L)"]
    end

    subgraph P3["pages/recharge/ (RechargePage 200L)"]
        RC_H["rechargeModel (234L) · useRechargeWorkspace (388L)"]
        RC_UI["ActivityTab (234L) · CheckinTab (235L) · TasksTab (228L)<br/>RechargeDrawers (128L) · RechargeModals (144L)"]
    end

    subgraph P4["components/account-manager/ (AccountManagerCore 168L)"]
        AM_H["types (89L) · useAccountPool (337L) · useAccountLoginFlow (396L)"]
        AM_UI["AccountStatsHeader (202L) · AccountPoolList (392L) · AccountLoginForm (301L)"]
    end

    subgraph P5["pages/coupons/ (CouponUseModal 202L + CouponsPage 1009L)"]
        CP_C["couponConstants (41L) · couponRiskBridge (161L, 0 React) · couponFlowHelpers (241L)"]
        CP_H["useCouponUseFlow (393L)"]
        CP_UI["CouponPreparePanel (121L) · CouponPaymentPanel (125L)"]
    end

    P1 & P2 & P3 & P4 & P5 --> CORE
```

- **单向依赖核查**：全仓 `web/src/` 运行时循环导入为 **0**；`web/src/components/` 对 `pages/` 反向导入为 **0**；`web/src/core/format.ts` 严格 `0 antd / 0 React / 0 DOM`，确保 Vite `workspace-core` 分包不污染 `/access` 与 `/feature-disabled`。

---

## 四、关键不变量与禁改边界核验

由 Independent Verifier 逐文件审计源码与 `git diff` 确认全部满足：

1. **零改动受保护/越界路径**：`workspace/network_access.py`、`workspace/access_security.py`、`docker-compose.yaml`（`S-03` 7 条边界）、`workspace/feature_runtime.py`、`recharge/*`（`R-M27` 线程池与封顶 8）、`workspace/accounts/*`（数据库结构与加密格式）、`web/src/api/*`、`web/src/core/styles/*`、`web/vite.config.ts`、`package*.json`、`requirements*.txt` 及 `fix/R-M27_REFACTOR_PLAN.md` 均 **0 字节改动**。
2. **后端契约与锁序**：
   - `url_map`（159 条路由规则/方法/endpoint）、`app.extensions`（33 键）、`before_request`（`['gate_feature', 'protect_vite_metadata', 'local_network_access']`）、`after_request`（`['headers']`）及 WSGI 包装顺序（`AccessGate -> DispatcherMiddleware -> Flask`，Android 外加 `AndroidMobileTokenGate`）与 Phase 0 基线 **100% 一致**。
   - 完整保留 `R-C02`、`R-C04`、`R-C05`、`R-H07`、`R-H09`、`R-H12`（14 域退登与冷重启 `forget_device_state`）、`R-H13`/`R-M21`、`R-H17`、`R-M05`/`R-M14`、`R-M12`、`R-M16`、`R-M17`、`R-M27` 独立抢购池（12+12）与灵犀 1–1024 并发。
   - 同步修复计划 Section 2.1(4) 预发现的 [`tests/test_session_recovery.py:287`](../tests/test_session_recovery.py#L287) 既成假绿补丁（`app.CouponClient.query` → `features.coupons.use.CouponClient.query` 并补断言 `self.saved.token == 'new-lingxi-token'`），以及 [`tests/test_p2_wave2b_db.py:212-215`](../tests/test_p2_wave2b_db.py#L212-L215) 中停机关闭数据库断言适配统一 `stop_runtime_services`。
3. **前端状态机与安全边界**：
   - **R-C03 & R-M16**：`useCouponUseFlow.ts` 保留 `callbacksRef`、`loadersRef` 与精确 `[mode]` 依赖；`CouponsPage.tsx` 的 `applyAccount`、5 个稳定 `useCallback` 与 `R-M10` 清理零改动；`couponRiskBridge.ts` 逐字保留沙箱 iframe、`event.source === frameWindow`、`isSameOriginMessage`、`RISK_SERVER_RE` 与 `AbortSignal` 清理。
   - **R-H02 / R-H20 / R-M18**：`usePlatformsFeatures.ts` 保留同步 `featuresWorkingRef` 与 `finally` 立即刷新；`PlatformsPage.tsx` 仅在 `activeTab === 'network'` 轮询网络；`PlatformFeaturesTab.tsx` 保留 `#platforms-package-signature` 与高信任边界提示。
   - **F-02 / F-03 / R-L02**：`StarDaySmsModal` 严禁打开自动发短信且 1s 倒计时严格依赖 `[open]`；`StarDayClaimModal` 卸载/关闭立即 `abort()`；`useStarDayData` 统一同步锁。
   - **R-M06 / F-09 / R-M09**：`useRechargeWorkspace` 集中持有全部序号/挂载/互斥 ref 并仅暴露原子动作；`useAccountPool` 同驻 `workingRef`/`editingRemarkRef`/`pendingReloadRef` 且 `cancelEditRemark` 同步 `flushPendingReload()`。

---

## 五、全栈测试、构建与独立核验结果

以下全部套件均由 **QA Agent** 与 **Independent Verifier** 各自独立完整执行并通过（总计 **2,347 项**自动化测试：**2,337 通过、10 项原有平台/离线合法跳过、0 失败、0 错误、0 警告**）：

| 验收维度 | 执行命令 | 退出码 | 实测结果（QA / Verifier 双重通过） | 警告 / 质量指标 |
| --- | --- | :---: | --- | --- |
| **Python 主测试集** | `.venv/bin/python -W default -m unittest discover -s tests -p 'test_*.py'` | `0` | **1,836 ran**（1,826 passed，10 skipped，0 failed，0 errors；含新增 6 项 `test_r_m27_modularization.py`） | **0 警告** |
| **Python 活动子测试集** | `.venv/bin/python -W default -m unittest discover -s activities -p 'test_*.py'` | `0` | **113 ran**（113 passed，0 failed，0 skipped） | **0 警告** |
| **Node 旧页/工作流测试** | `node --test tests/*.mjs activities/*/tests/*.mjs` | `0` | **311 ran**（311 passed，0 failed，0 skipped） | **0 警告，stderr = 0 B** |
| **TypeScript 静态检查** | `cd web && npm run typecheck` | `0` | `tsc --noEmit` **0 errors** | 洁净 |
| **前端 Vitest 单元测试** | `cd web && npx vitest run` | `0` | **16/16 文件，87/87 用例全部通过** | **stderr = 0 字节** |
| **前端 Vite 构建与分包审计** | `cd web && npm run build` + `static/ui/.vite/manifest.json` 审计 | `0` | `3,246` 模块（4.74s）；`vendor-antd` **`458.51 kB`**（`< 500 KB`，gzip `134.55 kB`）；`/access`（`4.82 kB`）与 `/feature-disabled`（`2.19 kB`）闭包均为 3 文件且 **零 `antd`**；`p0-sandbox` **未输出** | **0 循环分包告警、0 空包告警、0 超 500 KB 告警** |
| **静态架构与冷导入门禁** | AST 零死导入 + 11 模块 `-B -W default` 独立冷导入 + Phase 0 契约比对 | `0` | `11/11` 冷导入通过、`0` 死导入、`0` 循环导入、`159/159` 路由与 `33/33` 扩展键 100% 匹配、`0` `components/ -> pages/` 反向导入 | 全部指标达标 |
| **Android staging 预检** | `.venv/bin/python build_tools/build_android.py --stage-only` | `0` | 312 个 staged 文件，**10/10 新增后端 `.py` 模块全覆盖**，0 账号/私密文件（验收后已清理 `.build/`） | **stderr = 0 B** |
| **Docker 生产构建与冒烟** | `docker build -t lingxi-workspace:r-m27-qa .` + `.venv/bin/python build_tools/smoke_docker.py lingxi-workspace:r-m27-qa` | `0` | 非 root `10001:10001` 启动、页面、访问保护、纯 Python Wheel/V8、两轮重启持久化全通过；镜像内已核验 189 行 `app.py` 与 10/10 新增模块 | **stderr = 0 B** |

---

## 六、剩余风险与后续说明

1. **`CouponsPage.tsx`（1,009 行）可选 Phase 4 展示层拆解**：本次严格按计划与范围约定仅完成 Phase 3F 必做共享收敛（从 1,041 行降至 1,009 行，消除常量与时间格式重复，零改动 `R-C03`/`R-M10` 核心逻辑）；如需实现全仓非测试 TSX 全部低于 1,000 行，可按计划 Phase 4 单独拆分其纯展示区（筛选条/列表/详情弹窗）。
2. **部分前端子模块接近 400 行上限**：5 个高内聚子模块位于 381–396 行区间（`useAccountLoginFlow.ts` 396、`useCouponUseFlow.ts` 393、`AccountPoolList.tsx` 392、`useRechargeWorkspace.ts` 388、`PlatformFeaturesTab.tsx` 381），均满足本轮 `≤ 400` 门禁；后续如继续叠加业务逻辑，建议先抽取纯辅助函数或子区块。
3. **既有测试偶发临时端口碰撞（与本次重构无关）**：QA 首轮运行全量 Python 测试时，`test_network_live.py` 出现过一次 `OSError: [Errno 98] Address already in use`（源于未改动的 `S-03` 文件 `workspace/network_access.py:129` 在 `port=0` 绑定 IPv6 `::1` 后复用于 IPv4 `127.0.0.1` 的 Linux 临时端口极低概率随机碰撞）；隔离测试、QA 全量复跑及 Independent Verifier 全量复测均 100% 通过。
4. **原生平台真机实测范围**：与基线一致，Linux 与 Docker 生产环境已实机验证；Windows 桌面托盘/打包、macOS Keychain 与 Android Gradle/APK 真机仍需在对应原生平台发版前按既往清单实测（本次已静态并通过 `--stage-only` 确认全部 10 个新模块自动纳入 Android staging）。
5. **本地临时 Docker 镜像**：本次验证构建了 `lingxi-workspace:r-m27-qa`，后续可按需通过 `docker rmi lingxi-workspace:r-m27-qa` 清理。
