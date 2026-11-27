# 灵犀工作台（Lingxi Workspace）全项目审计报告（2026-11-27）

> **修复执行总览（2026-11-27）**：按用户要求已完成除 **`S-03`（暂不修复）** 以外的全部审计项修复，并补充回归测试与全量构建验证（Python 单元测试、Node 工作流测试、TypeScript 类型检查、Vitest 单元测、Vite 生产构建）。

## 审计范围与基线

- **代码范围**：`app.py`、`desktop.py`、`runtime_paths.py`、`activity_packages.py`、`workspace/`、`features/`、`recharge/`、`activities/`、`web/src/`、`static/`、`templates/`、`android/`、`build_tools/`、`Dockerfile`、`docker-compose.yaml` 及依赖清单（共约 7.5 万行代码）。
- **测试基线**：
  - Python 单元测试：`1,589 + 109 = 1,698` 项通过（9 项跳过）；运行期间触发 `activity_packages.py` Python 3.15 弃用警告与 `curl_cffi` 指纹修改警告。
  - 前端工程：`tsc --noEmit` 类型检查通过，Vitest `7` 个测试文件共 `26` 项用例通过（存在 `WorkspaceApp` 异步状态更新未包裹 `act(...)` 警告及 Vite `vendor-antd` > 1 MB 分包体积警告）。
- **审计维度**：功能逻辑 Bug、并发与状态机死锁、安全漏洞与权限边界、`AGENTS.md` 业务约定一致性、资源/内存/连接泄漏、构建打包与架构性能优化。

---

## 问题分级总览

| 分类 | Critical（阻断/损毁/死锁） | High（高危漏洞/核心功能异常） | Medium（边界缺陷/规范偏差/泄漏） | Low & Optimization（体验细节/工程优化） |
| --- | :---: | :---: | :---: | :---: |
| 1. 致命与高危功能 Bug | 8 | 14 | — | — |
| 2. 安全漏洞与权限边界 | 2 | 6 | 4 | — |
| 3. `AGENTS.md` 业务规范偏差 | 2（交叉） | 5 | 4 | — |
| 4. 并发锁、资源泄漏与边界细节 | — | 2 | 12 | 6 |
| 5. 构建体积、性能与架构优化 | — | — | — | 8 |

---

## 一、致命与高危功能 Bug（Critical / High）

### [x] B-01 [Critical] Windows 便携客户端构建产物启动即崩溃（残留 `CMCC_NODE_PATH` 强校验）
- **位置**：[desktop.py](../desktop.py#L52-L54)、[build_windows.py](../build_tools/build_windows.py#L55-L64)
- **根因与触发**：`build_windows.py` 已切换至内嵌 V8（`py_mini_racer`，见第 94 行输出 `python-embedded-v8`），不再打包 `runtime/node/node.exe`；但 `desktop.py` 第 52–54 行仍无条件设置并强校验 `ROOT / 'runtime/node/node.exe'` 是否存在（且全项目已无任何代码读取 `CMCC_NODE_PATH`）。导致打包生成的 `.exe` 单文件版与 `.zip` 目录版启动 100% 抛出 `RuntimeError` 并弹窗报错退出。
- **关联竞态**：[desktop.py](../desktop.py#L42-L48) 在获取 `desktop.lock`（第 42 行）到写入 `desktop-instance.json`（第 118 行，且直接 `write_text` 未使用临时文件原子替换）之间隔着耗时的 `from app import app`；用户双击过快时第二个实例进入 `except OSError` 读取尚未创建或旧残留的 `desktop-instance.json`，会抛出 `FileNotFoundError` / `JSONDecodeError`。
- **修复建议**：移除 `desktop.py` 第 52–54 行；对 `desktop-instance.json` 统一使用 `.tmp` 原子替换写入，并在锁竞争分支捕获 `(OSError, ValueError)` 安全退出。
- **修复批注（2026-11-27；二次审计更正）**：首轮已在 [desktop.py](../desktop.py) 移除过时的 `CMCC_NODE_PATH` / `runtime/node/node.exe` 强校验、为 `desktop-instance.json` 补齐随机临时文件原子替换与 POSIX `0o600` 权限收紧，并在锁竞争读实例信息时捕获 `(OSError, ValueError)` 安全退出（首轮批注误称已实现 Windows ACL，实际当时为 `if os.name != 'nt':` 跳过）。二次审计 `R-H16` 已通过 [file_security.py](../workspace/file_security.py) 补齐 Windows 保护型 DACL（`SetNamedSecurityInfoW`）与 `atomic_write_json`（含 `fsync` 与失败清理临时文件），并同步收紧 `desktop.lock` / `desktop.log`。

### [x] B-02 [Critical] 卡券 H5 订单网关会话过期（HTTP 200 `returnCode="401"`）误判为 `409`，导致缓存会话永久锁死
- **位置**：[cashier_h5.py](../features/coupons/cashier_h5.py#L138-L154)、[cashier_h5.py](../features/coupons/cashier_h5.py#L185-L195)
- **根因与触发**：NR 订单网关在只读会话过期时返回 HTTP 200 明文 `{"returnCode": "401"}`（无加密 `body`）。第 140–141 行专门识别了该结构并赋值给 `result`，但第 149–154 行将所有 `returnCode != '0'` 统一抛出 `CouponCashierError(..., 'CASHIER_REJECTED', 409)`，漏判了 `'401'`。外层 `_with_bearer`（`#L186`）仅在 `error.code == 'CASHIER_SESSION_EXPIRED'` 时执行 `cache.recover()` / `cache.invalidate()`；由于不透明 Bearer 令牌在 SQLite `CredentialCache` 中 `expires_at=None`，一旦远端令牌过期，该账号的订单状态查询、锁定券核对、取消订单与继续支付将**永久报 409 错误（重启程序亦无法自愈）**。
- **修复建议**：在 `cashier_h5.py` 第 149 行前补充：`if not auth and str(result.get('returnCode')) == '401': raise CouponCashierError('官方订单会话已失效。', 'CASHIER_SESSION_EXPIRED', 401)`。
- **修复批注（2026-11-27）**：已在 [cashier_h5.py](../features/coupons/cashier_h5.py) 针对非认证接口返回 `returnCode == '401'` 显式抛出 `CASHIER_SESSION_EXPIRED`（HTTP 401），使外层 `_with_bearer` 正常触发一次性会话恢复，并已补充回归测试 [test_audit_regressions.py](../tests/test_audit_regressions.py)。

### [x] B-03 [Critical] 前端用券弹窗 `CouponUseModal` 遇到 `LOGIN_REQUIRED` 触发死循环重渲染与高频刷接口
- **位置**：[CouponUseModal.tsx](../web/src/pages/coupons/CouponUseModal.tsx#L256-L550)
- **根因与触发**：`loadOrderStatusInternal`（`#L299`）、`loadPaymentInternal`（`#L366`）、`loadLockedInternal`（`#L423`）和 `runPrepare`（`#L499`）均将 state `reloginResume` 列入 `useCallback` 依赖数组，而这四个回调又是弹窗初始化 `useEffect`（`#L549`）的依赖。当 `/api/coupons/use/*` 返回 `LOGIN_REQUIRED_CODES`（如 `APP_LOGIN_REQUIRED`）时，`triggerRelogin` 将 `reloginResume` 从 `null` 设为 `'prepare'`/`'payment'` -> 四个回调引用更新 -> 立即重跑 `useEffect` -> 第 520 行执行 `setReloginResume(null)` 并在第 532/541/547 行再次发起请求 -> 再次返回 401 -> **无限死循环重渲染并高频轰炸接口**（同时违反 `AGENTS.md`「恢复后仍失败时应明确提示，不循环重试」）。
- **修复建议**：使用 `reloginResumeRef` 同步保存 `reloginResume`，在回调内读取 `!reloginResumeRef.current`，并将 `reloginResume` 从上述四个 `useCallback` 的依赖数组中移除。
- **修复批注（2026-11-27）**：已在 [CouponUseModal.tsx](../web/src/pages/coupons/CouponUseModal.tsx) 引入 `reloginResumeRef` 并在四个回调中改读 `!reloginResumeRef.current`、移除依赖数组中的 `reloginResume`，并已补充 Vitest 回归测试 [auditRegressions.test.tsx](../web/src/test/auditRegressions.test.tsx)。

### [x] B-04 [Critical] 前端 `ChunkErrorBoundary` 捕获任意渲染异常均无上限触发整页重刷死循环
- **位置**：[WorkspaceApp.tsx](../web/src/shell/WorkspaceApp.tsx#L226-L250)
- **根因与触发**：`ChunkErrorBoundary.componentDidCatch` 未判断异常是否为动态分包加载失败（`ChunkLoadError` / `Failed to fetch dynamically imported module`），也没有 `sessionStorage` 刷新冷却保护，直接调用 `window.location.assign(window.location.href)`。任何业务组件因非预期数据触发渲染期 `TypeError`（或构建产物缺失），都会导致浏览器无限整页重刷，并不断重复触发挂载时的官方接口查询。
- **修复建议**：仅对动态脚本加载错误且同一路径 30 秒内未自动刷新过的场景执行一次刷新；其余渲染异常渲染带「重试」按钮的错误回退界面。
- **修复批注（2026-11-27）**：已在 [WorkspaceApp.tsx](../web/src/shell/WorkspaceApp.tsx) 限定仅匹配动态分包加载异常且同路径 30 秒内最多自动刷新一次（`sessionStorage` 冷却）；其余渲染异常展示带「重试」「刷新页面」按钮的错误回退卡片，并已补充 Vitest 回归测试 [auditRegressions.test.tsx](../web/src/test/auditRegressions.test.tsx)。

### [x] B-05 [Critical] Docker / 只读环境下「永久移除」内置活动导致容器永久重启崩溃循环，且误删共享 COC 凭据
- **位置**：[platform_manager.py](../workspace/platform_manager.py#L77-L81)、[platform_manager.py](../workspace/platform_manager.py#L209-L210)、[platform_manager.py](../workspace/platform_manager.py#L394-L428)、[Dockerfile](../Dockerfile#L41-L42)
- **根因与触发**：
  1. `PlatformManager.delete()` 先将删除墓碑写入 `/data/accounts.sqlite3`（`#L399`），再调用 `_remove_module()` 对内置目录 `/app/activities/<folder>` 执行 `shutil.rmtree()`（`#L425`）。在 Docker 容器（以 `10001:10001` 运行，而 `/app/activities` 属 `root:root`）或只读安装目录下必抛 `PermissionError`；**此后每次容器重启**，`PlatformManager.__init__()` -> `_activate()`（`#L79-L80`）检测到墓碑后无 `try/except` 再次调用 `_remove_module()`，未捕获的 `PlatformError` 直接令 `create_app()` 崩溃，使容器陷入永久重启死循环。而在源码开发环境下点击移除则会直接删掉 Git 跟踪源码目录。
  2. 删除临时活动 `seven-day` 时，`storage.delete_credentials(scope='seven-day')`（`#L394`）会误删常驻模块 `features/net_age` 共用的 `COC_SCOPE = 'seven-day'`（[coc_client.py](../activities/coc_client.py#L25)）持久化凭据。
  3. Docker 桥接网络下宿主机访问容器时 `incoming.remote_addr` 为网桥地址（如 `172.17.0.1`），`workspace.local_access` 恒为 `False`，导致宿主机本机浏览器也无法导入/导出活动包（`can_manage_packages()` 恒为 `False`）。
- **修复建议**：内置活动仅通过 `platform_registry` 墓碑屏蔽加载与展示，不对只读/内置源码目录强行 `rmtree`（或忽略只读文件系统的删除错误）；拆分或保护 `seven-day` 与 `net-age` 共用的 `COC_SCOPE` 凭据域。
- **修复批注（2026-11-27）**：已在 [platform_manager.py](../workspace/platform_manager.py) 中仅删除位于用户可写扩展目录的包文件，内置活动仅通过墓碑屏蔽且启动清理容错不阻断进程；删除活动时跳过受保护的共享凭据域（`seven-day` 与 `net-age` 共用的 `COC_SCOPE`），避免误删网龄会话。

### [x] B-06 [Critical] 主账号表读取异常时，`StarDayScheduler` 与 `CheckinScheduler` 启动过滤会清空全部历史任务与防重记录
- **位置**：[star_day/scheduler.py](../features/star_day/scheduler.py#L43-L73)、[checkin/scheduler.py](../features/checkin/scheduler.py#L76-L123)、[pool.py](../workspace/accounts/pool.py#L66-L67)
- **根因与触发**：当 `account_sessions` 因密钥不匹配或单行异常无法读取时，`UnifiedLogins.__init__` 捕获异常进入保护态（保留原数据库、`self.records = {}`、`self.load_error` 非空）。但随后初始化的 `CheckinScheduler` 与 `StarDayScheduler` 读取到 `known = set()`，立即将 `accounts`、`tasks`、`observations`、`actions`、`daily`、`jobs['login_ids']` 过滤为空字典并调用 `_commit()` 写回 SQLite，造成所有定时配置、历史记录和幂等防重标记不可逆丢失。
- **修复建议**：当 `unified.load_error` 非空（或 `known` 为空且原持久化集合非空）时，跳过 `__init__` 中的未知 `login_id` 裁剪。
- **修复批注（2026-11-27）**：已在 [app.py](../app.py)（为 `_AccountsView` 透传 `load_error`）、[star_day/scheduler.py](../features/star_day/scheduler.py) 与 [checkin/scheduler.py](../features/checkin/scheduler.py) 中，当主账号表存在 `load_error`（或 `known` 为空且历史持久化数据非空）时跳过未知 `login_id` 裁剪，防止历史配置和防重标记被清空。

### [x] B-07 [Critical] 星动日非赠送类盲盒/随机权益领取与 10:00 抢购恒传 `isRandom='0'`
- **位置**：[star_day/scheduler.py](../features/star_day/scheduler.py#L400-L402)、[star_day/scheduler.py](../features/star_day/scheduler.py#L422)、[star_day/client.py](../features/star_day/client.py#L277-L300)
- **根因与触发**：`schedule()` 已保存 `'is_random': product.get('is_random', False)`，但 `_perform()` 第 422 行写成了 `gift = {'recipient': job['recipient'], 'is_random': job.get('is_random', False)} if 'recipient' in job else {}`，且第 401 行的 `client.claim()` 根本未接收 `is_random` 参数（非赠送时硬编码 `random = '0'`）。导致所有本人立即领取或 10:00 抢购随机权益时均错传 `isRandom='0'`。
- **修复建议**：将 `is_random=job.get('is_random', False)` 从 `'recipient' in job` 条件中提出来独立传给 `client.claim()` 与 `client.rush()`，并在 `StarDayClient.claim()` 增加 `is_random: bool = False` 参数支持。
- **修复批注（2026-11-27）**：已在 [star_day/client.py](../features/star_day/client.py) 为 `claim()` 和 `rush()` 增加独立 `is_random` 参数，并在 [star_day/scheduler.py](../features/star_day/scheduler.py) 将 `is_random=bool(job.get('is_random', False))` 从赠送分支独立透传给立即领取与 10:00 抢购。

### [x] B-08 [Critical] 每月话费券库存领完（`code == 902`）未清除 `actions` 标记，导致当月后续永久被拦且每日空转重试
- **位置**：[monthly_coupon/client.py](../features/monthly_coupon/client.py#L254-L298)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L261-L275)
- **根因与触发**：`_get` 在请求前通过 `before_submit` 持久化 `actions[f'{login_id}:{action}:{period}'] = {'submitted': True}`。当 `receiveCoupon` / `receiveExpCoupon` 明确返回 `code == 902`（「官方奖品已领完，本次未参与」）时，第 295 行仅记录提示而未清除 `actions` 标记。导致月初某天无货后，该账号当月剩余所有天数均因「本周期已有提交记录」不再发包，同时因状态仍为 `unknown`（`daily_done=False`）每天继续空转重试 `max_retries` 次。
- **修复建议**：`value['code'] == 902` 时清除本次提交前的 `actions` 标记；同理若 `saveExpTask` 临时失败且后续官方 `initInfo`（`grcExpTask`）明确确认任务进度仍为 `0`，也应清除对应未完成标记。
- **修复批注（2026-11-27）**：已在 [monthly_coupon/client.py](../features/monthly_coupon/client.py) 与 [monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py) 中支持 `clear_submit` 回调，在收到 `code == 902` 以及官方 `initInfo` 确认 `grcExpTask` 仍未完成时清除旧 `actions` 标记，并已补充回归测试 [test_audit_regressions.py](../tests/test_audit_regressions.py)。

### [x] B-09 [High] 签到有礼 `uncertain` 状态在官方确认未签后未解除，全天无法补签
- **位置**：[checkin/scheduler.py](../features/checkin/scheduler.py#L340-L343)、[checkin/scheduler.py](../features/checkin/scheduler.py#L569-L573)
- **根因与触发**：`mark31/domark` 超时后标记 `daily[f'{login_id}:signin:{today}']['uncertain'] = True`，后续 `_refresh()` 调用 `client.inspect()` 核实官方状态：若已签会更新为 `already_signed`；但若官方明确返回当天 `today_state == 'unsigned'`，`_refresh()` 仅更新了 `next_run_at` 而未将 `uncertain` / `submitted` 置回 `False`，导致当天所有后续自动重试与手动签到均在第 341 行被永久跳过。
- **修复建议**：在 `_refresh()` 确认 `result.get('date') == today and result.get('today_state') == 'unsigned'` 时，同步清除当天 `signin` 的 `uncertain` 与 `submitted` 标志。
- **修复批注（2026-11-27）**：已在 [checkin/scheduler.py](../features/checkin/scheduler.py) `_refresh()` 中确认当天官方 `today_state == 'unsigned'` 时清除 `uncertain` 与 `submitted` 标志，允许正常补签，并已补充回归测试 [test_audit_regressions.py](../tests/test_audit_regressions.py)。

### [x] B-10 [High] 星动日 `signin()` / `claim()` 未清除官方已确认未完成的旧 `submitted` 标记，且 `calibrate()` 选号可能漏发整轮抢购
- **位置**：[star_day/client.py](../features/star_day/client.py#L264-L296)、[star_day/scheduler.py](../features/star_day/scheduler.py#L172-L209)
- **根因与触发**：
  1. 定时 `rush`（`scheduler.py#L408-L418`）会在 `inspect()` 确认 `month_claimed is False` 后清除旧 `actions` 标记，但 `client.signin()` 与立即领取 `client.claim()` 虽先调用了 `self._inspect(client)` 确认未签/未领，随后调用 `before_submit` 仍会被此前超时或 09:59:35 中断留下的 `submitted: True` 拦截整日/整月。
  2. `calibrate()`（`#L195`）与 `products(login_id=None)`（`#L173`）在 `allow_login=False` 下直接取首个活跃账号，既未过滤未过期的 `self._deferred(id)`（写成了 `not record.get('retry_at')`），也未检查 `self.sessions.load(...)` 是否存在有效活动会话。若排第一的账号无缓存会话（例如仅给第 2 个账号设了 10:00 抢购任务），09:59:30–10:02:00 校时将持续报 `409 CAMPAIGN_LOGIN_PENDING`，导致第 2 个账号的 10:00 抢购整轮漏触发；且 `calibrate()` 遇 `-800` 未写入 `retry_at`，会每 10 秒重复请求被限流账号。
- **修复建议**：`_inspect` 官方确认未完成时允许覆盖未确认的旧 `actions` 标记；`calibrate()` 仅从非 `_deferred` 且持有有效缓存会话的账号中选号，遇到 `-800` 同样记录当日退避；前景 `products(login_id)` / `gift_options(login_id)` 允许按需建立一次缺失会话。
- **修复批注（2026-11-27）**：已在 [star_day/client.py](../features/star_day/client.py) 与 [star_day/scheduler.py](../features/star_day/scheduler.py) 中：`_inspect` 确认未完成时清除旧 `submitted` 标记；`calibrate()` 仅选择未 `_deferred` 且已有有效缓存会话的账号，遇到 `-800` 写入当日退避；前景 `products(login_id)` 与 `gift_options(login_id)` 按需建立一次缺失会话。

### [x] B-11 [High] `CheckinClient._session()` 将 `yield` 包裹在 `try...except` 内，误将提交后异常归为 `uncertain=False`
- **位置**：[checkin/client.py](../features/checkin/client.py#L234-L251)、[checkin/beans.py](../features/checkin/beans.py#L367-L372)、[taobao.py](../features/checkin/taobao.py#L66)、[cainiao.py](../features/checkin/cainiao.py#L27)、[migu.py](../features/checkin/migu.py#L135-L163)
- **根因与触发**：`yield client, snapshot` 位于 `_session()` 的 `except (RequestsError, ValueError, TypeError, KeyError)` 内部，导致业务写入已发出后若解析响应抛错，均被转换为默认 `uncertain=False` 的 `CheckinError`；`CheckinBeans.run()` 见 `not error.uncertain` 便删除 `self.pending[login_id]`，破坏防重复兑换/领豆保护。
- **修复建议**：`_session()` 的 `try...except` 仅包裹会话准备阶段，`yield` 置于独立 `try...finally: client.close()` 中；同时补齐 `migu.py` / `taobao.py` / `cainiao.py` 的响应字典判空与异常包装。
- **修复批注（2026-11-27）**：已将 [checkin/client.py](../features/checkin/client.py) 的 `yield` 移出异常捕获块至独立 `try...finally: client.close()`，保留业务写入后的 `uncertain=True` 语义；同步补齐 [taobao.py](../features/checkin/taobao.py)、[cainiao.py](../features/checkin/cainiao.py)、[migu.py](../features/checkin/migu.py) 的响应判空与异常包装。

### [x] B-12 [High] 灵犀对话鉴权失效（401/403）调用 `account.clear()` 清空手机号与多轮会话 ID，破坏自动重连
- **位置**：[lingxi/client.py](../features/lingxi/client.py#L205-L207)、[lingxi/client.py](../features/lingxi/client.py#L223-L225)、[app.py](../app.py#L1003-L1031)
- **根因与触发**：`chat()` 收到 401/403 时调用 `account.clear()`，把 `app_phone` 置空并重置 `session_id`。尽管 `app.py#L1030` 提示「灵犀会话将在使用时重连」，但用户下一条消息到来时 `current.app_phone` 已为空，`unified.get(current.app_phone)` 返回 `None`，直接报 401 要求重新验证码登录，且丢失当前对话上下文。
- **修复建议**：鉴权失败仅清空 `account.auth_code = ""` 与 `account.verified = False`，保留 `app_phone`、`app_cookie`、`app_profile` 与 `session_id`。
- **修复批注（2026-11-27）**：已在 [lingxi/client.py](../features/lingxi/client.py) 鉴权失效分支仅清空 `auth_code` 与 `verified`，完整保留 `app_phone`、`app_cookie`、`app_profile` 与 `session_id`，确保后续消息无缝重连。

### [x] B-13 [High] 周三充值日（`recharge`）07:55 瞬时超时锁死全天、10:00 省份提前占锁 2 小时、抢购高频写盘锁竞争
- **位置**：[recharge/cmcc.py](../recharge/cmcc.py#L376)、[recharge/scheduler.py](../recharge/scheduler.py#L23)、[recharge/scheduler.py](../recharge/scheduler.py#L65)、[recharge/scheduler.py](../recharge/scheduler.py#L109)、[recharge/scheduler.py](../recharge/scheduler.py#L384-L401)、[recharge/accounts.py](../recharge/accounts.py#L14-L20)
- **根因与触发**：
  1. `udid/c1` 2 秒超时抛出的 `DEVICE_AUTH_FAILED` 虽标记 `retryable=True`，但 `scheduler.py` 将其放入 `ACTION_REQUIRED` 并在 `_sync_automatic` 硬编码拦截整周（连凭据更新也不恢复）。
  2. 西藏（`891`）/ 新疆（`991`）官方 10:00 开放，但 `_sync_automatic` 统一设 08:00，导致 07:55 启动 `_worker` 后持锁 sleep 到 10:00，阻塞该号刷新/查询/打卡长达 125 分钟且使预热会话在 10:00 前老化。
  3. `atomic_json` 固定使用 `.tmp` 后缀，且 08:00 并发抢购时每轮尝试 3～4 次在全局 `self.lock` 内同步 `os.replace` 整份 `schedules.json`，限制并发吞吐且在 Windows 上易触发 `[WinError 5]` 中断 worker。
- **修复建议**：区分设备网关瞬时网络超时与永久拒绝；10:00 省份释放 07:55 worker 并在 09:55 重新预热；使用随机唯一临时文件名并仅在提交前（`record_submission`）与结束时（`_finish`）落盘。
- **修复批注（2026-11-27）**：已在 [recharge/cmcc.py](../recharge/cmcc.py) 拆分瞬时超时错误码 `DEVICE_AUTH_TIMEOUT`（可重试、不进 `ACTION_REQUIRED`）；在 [recharge/scheduler.py](../recharge/scheduler.py) 为 10:00 开放省份释放 07:55 worker 改至 09:55 重新预热，并去掉抢购循环内逐轮高频落盘（仅在提交前和结束时落盘）；在 [recharge/accounts.py](../recharge/accounts.py) 改用随机临时文件名原子替换。

### [x] B-14 [High] 多个后台守护线程缺少异常保护、安卓视频播放进度回跳误判、构建脚本漏编前端与硬编码许可证依赖
- **位置**：[sunday_drama/scheduler.py](../activities/sunday_drama/scheduler.py#L480-L482)、[sunday_drama/video.py](../activities/sunday_drama/video.py#L24-L35)、[star_day/scheduler.py](../features/star_day/scheduler.py#L337)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L203)、[build_windows.py](../build_tools/build_windows.py#L34-L36)、[build_android.py](../build_tools/build_android.py#L35-L36)、[RuntimeSmokeTest.java](../android/app/src/androidTest/java/cn/pppyl/lingxiworkspace/RuntimeSmokeTest.java#L44)、[WorkspaceService.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/WorkspaceService.java#L28-L39)、[app.py](../app.py#L1427-L1443)
- **根因与触发**：
  1. `DramaScheduler` 主循环无 `try/except`；`StarDayScheduler._queue` 与 `MonthlyCouponScheduler._queue` 无默认值调用 `next(...)`，并发退登抛 `StopIteration` 永久杀死调度线程；`CheckinScheduler.start` 与 `MonthlyCouponScheduler.start` 中 `check_startup()` 未包裹异常保护。
  2. 安卓 `sunday_drama/video.py` 中 `MediaPlayer.prepare()` 同步阻塞无超时，且 `position < previous` 分支将解码器 1–5ms 负向抖动当作整段视频循环结束（直接累加 `player.getDuration()`）并缺少真实墙钟耗时校验，导致视频未播满即提前提交。
  3. `build_windows.py` 硬编码读取未安装的 `requests`/`urllib3` 等包许可证在干净 venv 必崩；`build_windows.py` 与 `build_android.py` 均未构建或校验 `.gitignore` 忽略的 `static/ui/.vite/manifest.json`；安卓 `RuntimeSmokeTest.java` 版本号仍写死 `'2.0.0'`；`WorkspaceService.java` 启动报错未释放 `WakeLock`。
  4. `app.py` 第 1427–1428 行在模块 import 时即执行 `prepare_runtime_data()` 并连接真实用户 `DATA_DIR/accounts.sqlite3`（运行单元测试导入 `create_app` 也会读写宿主机真实数据库），且 `__main__` 缺少 `SIGTERM` 与 `finally` 优雅停机。
- **修复建议**：补齐守护线程 `try/except` 与安全查找；修正安卓播放计时与异步超时准备；构建脚本自动执行 `npm --prefix web run build` 并按实际已安装依赖收集许可证；将默认 `app` 实例化改为懒加载或环境变量门控，并为 `app.py` 补齐 `SIGTERM`/`SIGINT` 优雅停机逻辑。
- **修复批注（2026-11-27）**：已全部修复：[sunday_drama/scheduler.py](../activities/sunday_drama/scheduler.py)、[star_day/scheduler.py](../features/star_day/scheduler.py)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py)、[checkin/scheduler.py](../features/checkin/scheduler.py) 补齐异常保护与安全查找；统一视频播放（[checkin/video.py](../features/checkin/video.py) / [sunday_drama/video.py](../activities/sunday_drama/video.py)）改为 `prepareAsync` 超时 + 500ms 抖动容忍 + 墙钟校验；[build_windows.py](../build_tools/build_windows.py) 与 [build_android.py](../build_tools/build_android.py) 自动执行前端构建并按实际已安装包收集许可证；[RuntimeSmokeTest.java](../android/app/src/androidTest/java/cn/pppyl/lingxiworkspace/RuntimeSmokeTest.java) 改用 `BuildConfig.VERSION_NAME`；[WorkspaceService.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/WorkspaceService.java) 异常释放 `WakeLock`；[app.py](../app.py) 改为模块级 `__getattr__` 懒加载 `app` 并补齐 `SIGTERM`/`SIGINT` 优雅停机。

### [x] B-15 [High] 前端并发状态、CSP 样式冲突与组件交互缺陷
- **位置**：
  - [useRefreshQueue.ts](../web/src/shell/hooks/useRefreshQueue.ts#L28-L41)：`finally` 中先置 `inFlightRef.current = false` 再裸调 `void taskRef.current(nextArg)`（后续执行期间丢失单飞保护且未捕获异常），且低优先级后台轮询参数（`''` / `false`）会直接覆盖排队中的手动切号/刷新参数（`'accB'` / `true`）。
  - [MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L145)、[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L219-L242)：切换账号时 `setBusy` 尚未重渲染便同步调用 `queryKind`，`busyRef.current` 仍为上一账号的 `'query'`，导致新账号三路查询全部直接退出白屏。
  - [ui_assets.py](../workspace/ui_assets.py#L329) 与 [LingxiChatPage.tsx](../web/src/pages/lingxi-chat/LingxiChatPage.tsx#L397)：CSP `style-src 'self' 'nonce-...'` 拦截 Ant Design `Input.TextArea autoSize` 的 `setAttribute("style", ...)`，页面底部暴露未隐藏的测量 `<textarea>`；`img-src 'self' data:` 同时拦截 `sunday-drama.js#L209` 的外链海报渲染。
  - [AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx#L473-L514)、[AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx#L796)：滑块登录返回 `SMS_FLOW_CHANGED` / `SMS_EXPIRED` 更新 `attempts` 后又被第 504 行旧闭包 `attempt` 覆盖；「共享账号总数」筛选卡写死 `data-active={false}`；`runAction`（`#L305`）未同步置 `workingRef.current = true`。
  - [WorkspaceShell.tsx](../web/src/shell/WorkspaceShell.tsx#L301-L311) 与 [MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L159)：壳层未派发 `'member-benefit-counts-updated'` 事件，会员领取页账号角标恒为 `0`。
  - [mobile_rights/__init__.py](../features/mobile_rights/__init__.py#L82-L89)：`rights`、`youth`、`points` 持不同锁并发共用同一个 `curl_cffi.Session` 与 `CookieJar`，存在非线程安全并发读写风险。
- **修复批注（2026-11-27）**：已全部修复：[useRefreshQueue.ts](../web/src/shell/hooks/useRefreshQueue.ts) 改为 `while` 循环持单飞保护、捕获任务异常且保护高优先级显式参数不被空/假值覆盖；[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx) 同步更新 `busyRef.current`；[ui_assets.py](../workspace/ui_assets.py) 放行 `img-src 'self' data: https:;` 同时保持严格无 `'unsafe-inline'` CSP（确认全项目已无 `autoSize` 属性）；[AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx) 修正 `SMS_FLOW_CHANGED`/`SMS_EXPIRED` 分支链与同步 `workingRef`、`data-active={poolFilter === 'all'}`；[WorkspaceShell.tsx](../web/src/shell/WorkspaceShell.tsx) 派发 `'member-benefit-counts-updated'` 事件；[mobile_rights/__init__.py](../features/mobile_rights/__init__.py) 为 `youth`/`points` 克隆独立 `curl_cffi.Session`。

---

## 二、安全漏洞与权限边界风险（Security Vulnerabilities）

### [x] S-01 [Critical] 数据目录 `0755` / `accounts.sqlite3` `0644` 权限降级 + `access_security` 签名密钥明文存储导致本机鉴权绕过
- **位置**：[data_directory.py](../workspace/data_directory.py#L49)、[data_directory.py](../workspace/data_directory.py#L115)、[runtime_paths.py](../runtime_paths.py#L19)、[storage.py](../workspace/accounts/storage.py#L37)、[storage.py](../workspace/accounts/storage.py#L102-L105)
- **风险详情**：`prepare_runtime_data()` 先以默认权限（`0755`）创建了 `DATA_DIR`，使后续 `DatabaseLoginStorage.__init__` 的 `mkdir(mode=0o700, exist_ok=True)` 对已存在目录不生效；SQLite 生成的 `accounts.sqlite3` 权限为 `0644`（全局可读）。尽管业务表通过 `0600` 的 `credentials.key` 加密，但 `access_security` 表**明文存储了 `secret` 与 `revision`**（Windows 下 `desktop-instance.json` 亦默认权限明文存储控制 `token`）。同机任何低权限用户或受限沙箱进程均可直接读取 `accounts.sqlite3` 中的 `secret`，伪造合法 `workspace_access` Cookie 接管工具台全部接口。
- **修复建议**：强制收紧 `DATA_DIR`（`0o700`）与 `accounts.sqlite3*` / `desktop-instance.json`（`0o600` 及 Windows 当前用户 ACL）权限，并对 `access_security` 中的 `secret` 同样使用 `self.protect` 加密存储。
- **修复批注（2026-11-27；二次审计更正）**：首轮已在 [data_directory.py](../workspace/data_directory.py)、[runtime_paths.py](../runtime_paths.py)、[storage.py](../workspace/accounts/storage.py) 与 [desktop.py](../desktop.py) 落地 POSIX `0o700` / `0o600` 权限收紧并对 `access_security` 表中的 `secret` 使用 `self.protect` / `self.unprotect` 加密存储（首轮批注误称已实现 Windows ACL，且遗漏既有 `credentials.key`、SQLite 写后 `-wal`/`-shm`、`recharge/*.json`、`dfp-state.json` 与 Android 签名文件）。二次审计 `R-H16` 已新增 [file_security.py](../workspace/file_security.py) 统一落地 Windows 保护型 DACL（`SetNamedSecurityInfoW`，仅授权当前用户 SID 与 `SY`）及全仓 POSIX `0o700` / `0o600` 无 TOCTOU 收紧与原子写。

### [x] S-02 [Critical] 活动插件 ZIP 包无签名验证执行任意 Python 代码且可穿透访问主凭据池
- **位置**：[activity_packages.py](../activity_packages.py#L166-L230)、[platform_manager.py](../workspace/platform_manager.py#L123-L154)、[app.py](../app.py#L247-L250)
- **风险详情**：ZIP 包仅验证文件后缀与语法 `compile()` 即在下次启动时于主进程 `exec_module`；`ActivityPackageStorage.database` 公开暴露底层 `DatabaseLoginStorage`（含 `unprotect` 解密函数），`staging.extensions` 亦包含 `unified_logins`。此外 `app.py#L248` 对不含 `Origin` 头的本地进程请求未做拦截。
- **修复建议**：增加公钥签名校验（或明确将其定义为受信任本地代码扩展并在上传确认时强提示），在 `PACKAGE_UPLOAD_PATH` 强制要求同源 `Origin` 头，并移除 `ActivityPackageStorage` 对主库句柄及 `unified_logins` 原始凭据的直接暴露。
- **修复批注（2026-11-27）**：已在 [app.py](../app.py) 对 `/api/platforms/packages` 强制要求同源 `Origin` 头（缺省返回 `403 ORIGIN_REQUIRED`）；在 [platform_manager.py](../workspace/platform_manager.py) 将 `ActivityPackageStorage` 的数据库句柄改为私有 `_database`、移除 `staging.extensions` 中 `unified_logins` 的直接暴露；在 [PlatformsPage.tsx](../web/src/pages/platforms/PlatformsPage.tsx) 与 [platforms.js](../static/platforms.js) 上传前增加明确信任风险二次确认弹窗；并已补充回归测试 [test_audit_regressions.py](../tests/test_audit_regressions.py)。

### [ ] S-03 [High] 默认全网卡监听（`0.0.0.0` / `::`）下的首次设密抢注、DNS Rebinding 与全局错误冷却 DoS
- **位置**：[network_access.py](../workspace/network_access.py#L15-L38)、[network_access.py](../workspace/network_access.py#L282)、[access_security.py](../workspace/access_security.py#L62-L75)、[access_security.py](../workspace/access_security.py#L127-L128)、[docker-compose.yaml](../docker-compose.yaml#L14)
- **风险详情**：
  1. 首次启动尚未设密前默认监听 `0.0.0.0:5500` 与 `[::]:5500` 且 `classify_access_host` 允许任意域名，局域网设备或通过 DNS Rebinding 可抢先调用 `/api/access/password` 设密夺权。
  2. `AccessSecurity._verify()` 全局共用单一错误冷却 `next_attempt_at`（最高 300s），局域网任意节点每 5 分钟发一次错密即可令本机 `127.0.0.1` 合法用户永久 `429` 无法登录与改密。
- **修复建议**：未配置密码前仅允许本机回环地址设置初始密码（Docker 默认绑定 `127.0.0.1` 或输出一次性初始化令牌）；按客户端 IP 独立计算错误退避；收敛 `Host` 校验白名单。
- **处理批注（2026-11-27）**：**按用户要求暂不修复。**

### [x] S-04 [High] `/access?next=...` 协议相对路径开放重定向（Open Redirect）
- **位置**：[access.tsx](../web/src/entries/access.tsx#L24-L35)、[access.js](../static/access.js#L7-L10)
- **风险详情**：传入 `?next=http://127.0.0.1:5500//evil.com/phish` 时，`target.origin === window.location.origin` 通过，返回的 `${target.pathname}${target.search}${target.hash}` 为 `'//evil.com/phish'`，登录成功后 `window.location.replace` 跳往外部站点；且 `static/access.js#L8` 未包裹 `try/catch`，非法 URL 会令旧版登录页白屏。
- **修复建议**：要求 `raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')` 且 `!target.pathname.startsWith('//')`。
- **修复批注（2026-11-27）**：已在 [access.tsx](../web/src/entries/access.tsx) 与 [access.js](../static/access.js) 严格校验单斜杠站内路径（拒绝 `//`、`/\\`、跨源绝对 URL 并包裹 `try/catch`），并已补充 Vitest 回归测试 [auditRegressions.test.tsx](../web/src/test/auditRegressions.test.tsx)。

### [x] S-05 [High] 活动 ZIP 解压未限制 `ZIP_LZMA` / `ZIP_BZIP2` 引发 ZIP 炸弹 OOM
- **位置**：[activity_packages.py](../activity_packages.py#L105-L137)
- **风险详情**：仅信任伪造的 ZIP 头部 `member.file_size` 且未限制压缩算法；Python `zipfile` 解压 `ZIP_LZMA`/`ZIP_BZIP2` 时单次调用不设解压上限，小体积恶意压缩包即可耗尽内存。
- **修复建议**：限制 `member.compress_type in (ZIP_STORED, ZIP_DEFLATED)`，并按固定块大小流式写入同时累计总解压字节数，超 `MAX_EXPANDED` 立即抛错中止。
- **修复批注（2026-11-27）**：已在 [activity_packages.py](../activity_packages.py) 限制仅允许 `ZIP_STORED` / `ZIP_DEFLATED`，并改为按固定块大小流式读取与实时累计总解压字节数（超 `MAX_EXPANDED` 立即中止），已补充回归测试 [test_audit_regressions.py](../tests/test_audit_regressions.py)。

### [x] S-06 [High] Android WebView 未校验本地端口导致 `lingxi_mobile` 鉴权 Cookie 泄露 & 全局允许明文 HTTP
- **位置**：[MainActivity.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java#L29)、[MainActivity.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java#L74-L81)、[AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml#L7)、[build.gradle](../android/app/build.gradle#L42)
- **风险详情**：`shouldOverrideUrlLoading` 仅判断 `"127.0.0.1".equals(uri.getHost())`，未校验协议与 `WorkspaceService` 端口，而 Cookie 不按端口隔离，同机恶意应用监听本地其他端口即可在跳转时截获 `lingxi_mobile` Cookie；`startActivity` 未捕获 `ActivityNotFoundException`；`AndroidManifest.xml` 全局开启 `usesCleartextTraffic="true"`；`build.gradle` 固定了含 CVE-2024-12797 / CVE-2026-26007 的 `cryptography==42.0.8`。
- **修复建议**：`shouldOverrideUrlLoading` 严格校验 `"http"` + `"127.0.0.1"` + `local.getPort()`；使用 `network_security_config.xml` 仅对 `127.0.0.1` 放行明文 HTTP；升级安卓依赖中的 `cryptography`。
- **修复批注（2026-11-27）**：已在 [MainActivity.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java) 严格校验 `"http"` + `"127.0.0.1"` + 本地服务端口并捕获 `ActivityNotFoundException`；新增 [network_security_config.xml](../android/app/src/main/res/xml/network_security_config.xml) 并在 [AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml) 改为仅对 `127.0.0.1` 放行明文；在 [build.gradle](../android/app/build.gradle) 升级 `cryptography>=44.0.1`。

### [x] S-07 [High] 签到直播任务 `ffmpeg` 媒体流与会员 `run_dfp` 兜底桥存在 SSRF 风险
- **位置**：[checkin/video.py](../features/checkin/video.py#L163-L168)、[risk_runtime.py](../features/member_benefits/risk_runtime.py#L449-L457)
- **风险详情**：`'看直播0元领会员'` 仅判断 `http://` 或 `https://` 前缀即交给 `ffmpeg -i`（可访问内网/本机端口并跟随 HLS 分片重定向）；`run_dfp` 默认 HTTP 桥未限制目标 URL 且允许重定向。
- **修复建议**：直播地址强制校验 `https` + 官方 CDN 域名白名单并向 `ffmpeg` 传入 `-protocol_whitelist https,tls,tcp,crypto`；`run_dfp` 限定 `DFP_DEFAULT_SERVER` 且 `allow_redirects=False`。
- **修复批注（2026-11-27）**：已在 [checkin/video.py](../features/checkin/video.py) 强制校验直播流为 `https` 且属官方受信任域名后缀并向 `ffmpeg` 传入 `-protocol_whitelist https,tls,tcp,crypto`；在 [risk_runtime.py](../features/member_benefits/risk_runtime.py) 限制兜底 DFP 桥仅允许 `DFP_DEFAULT_SERVER` 且设置 `allow_redirects=False`。

### [x] S-08 [High] 卡券锁定订单核对跨账号 `hint` 匹配与误取消非本平台创建订单风险
- **位置**：[coupons/use.py](../features/coupons/use.py#L441-L454)、[coupons/use.py](../features/coupons/use.py#L481-L488)、[cashier_h5.py](../features/coupons/cashier_h5.py#L273-L275)
- **风险详情**：`inspect_locked_coupon` 扫描 `self.data.values()` 时未过滤 `row.get('login_id') == login_id`；未命中 `hint` 时回退抓取该账号任意 `status == '17'` 待支付话费订单写入 `locked_orders` 允许取消，且 `order_status` / `cancel_order` 未向 `cashier_h5` 传递本地保存的 `expected_amount`。
- **修复建议**：补齐 `login_id` 过滤与 `expected_amount` 校验，仅允许取消与本地记录或已锁定卡券明确关联的订单。
- **修复批注（2026-11-27）**：已在 [coupons/_orders.py](../features/coupons/_orders.py)（原 `coupons/use.py`）与 [cashier_h5.py](../features/coupons/cashier_h5.py) 补齐 `login_id` 归属过滤与 `expected_amount` 透传校验，仅允许取消与本地记录或卡券明确关联的订单。

### [x] S-09 [Medium] 活动移除接口缺少本机校验、外链协议未统一过滤与构建密钥存放位置违规
- **位置**：[platform_manager.py](../workspace/platform_manager.py#L239-L245)（`delete_platform` 漏调 `can_manage_packages()`）；[sunday_drama/client.py](../activities/sunday_drama/client.py#L284)、[sunday-drama.js](../activities/sunday_drama/static/sunday-drama.js#L209) 及 [MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L576-L585) 等外链未统一校验 `https:` 协议；[build_android.py](../build_tools/build_android.py#L60-L64) 将签名密钥与 `0644` 明文密码文件写入项目目录内 `ROOT/.local`。
- **修复批注（2026-11-27）**：已在 [platform_manager.py](../workspace/platform_manager.py) 的 `delete_platform` 增加本机管理校验；在 [sunday_drama/client.py](../activities/sunday_drama/client.py)、[sunday-drama.js](../activities/sunday_drama/static/sunday-drama.js) 与 [MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx) 统一过滤外链与海报地址仅允许 `https://`；在 [build_android.py](../build_tools/build_android.py) 将签名密钥迁至项目目录外的 `DATA_DIR/android-signing` 并设 `0o600` 权限。

---

## 三、`AGENTS.md` 业务约定偏差清单（Spec Compliance）

### [x] C-01 [Critical] 微信渠道签到（`wechat_checkin`）未脱离共享 APP 账号池独立运行（违反第 27 行）
- **位置**：[wechat_checkin/plugin.py](../activities/wechat_checkin/plugin.py#L25-L46)、[checkin_common/scheduler.py](../activities/checkin_common/scheduler.py#L44-L71)、[checkin_common/client.py](../activities/checkin_common/client.py#L93-L97)、[web-checkin.js](../activities/wechat_checkin/static/web-checkin.js#L55-L78)、[app.py](../app.py#L920-L925)
- **偏差表现**：
  1. 无独立手机号管理，直接绑定 `unified.public`；未加入共享账号池的手机号无法使用微信签到。
  2. 共享 APP 登录过期（`status != 'active'`）时，`_account()` 与 `activity_credentials` 直接报 `401 请先恢复该共享账号登录`，连微信短信登录、已有有效微信会话的查询/签到和每日自动任务都被阻断。
  3. 退出共享 APP 账号时，`platforms.busy_login` 会阻塞退登，`platforms.forget` 与 `credential_cache.forget` 会直接清空微信签到记录与微信短信会话。
- **整改方向**：在 `wechat-checkin` 独立存储空间维护专属号码列表、短信凭据（按手机号独立域）和任务记录；共享账号池仅在前端添加号码时作为可选快捷填入参考，`Controller.busy_login` / `forget` 不与共享账号退登联动。
- **修复批注（2026-11-27）**：已在 [wechat_checkin/plugin.py](../activities/wechat_checkin/plugin.py)、[checkin_common/scheduler.py](../activities/checkin_common/scheduler.py)、[web_checkin.html](../activities/wechat_checkin/templates/web_checkin.html) 与 [web-checkin.js](../activities/wechat_checkin/static/web-checkin.js) 实现独立 `wechat-checkin-accounts` 号码池（`wx-<hash>` ID）及增删接口，共享账号仅作可选参考；`Controller.busy_login` 返回 `False`、`Controller.forget` 为空操作，共享账号退出或过期不再清除或阻断微信签到会话；并已补充回归测试 [test_audit_regressions.py](../tests/test_audit_regressions.py)。

### [x] C-02 [Critical] 星动日已完成账号仍重复获取凭据与查询、独立短信会话被共享 Cookie 校验阻断、`-800` 未止损（违反第 21、33、35、36、37 行）
- **位置**：[star_day/scheduler.py](../features/star_day/scheduler.py#L143-L153)、[star_day/scheduler.py](../features/star_day/scheduler.py#L385-L390)、[star_day/scheduler.py](../features/star_day/scheduler.py#L561-L571)、[star_day/auth.py](../features/star_day/auth.py#L115-L149)、[star_day/client.py](../features/star_day/client.py#L362-L391)
- **偏差表现**：
  1. 本地已确认「今日已签到 + 本月权益已领取」的账号，在打开页面、手动刷新、到达每日准备时间（09:30）时仍会建立活动登录并发起上游查询；且 `prepare` 完成后无条件调用 `signin()` / `inspect()` 重查已完成签到。
  2. `star_day_session` 在读取 `cache.load` 之前先强制要求共享 APP Cookie 含 `UID=` 和 `JSESSIONID=` 且与初始快照完全一致，导致独立星动日短信登录建立的会话无法被复用，且共享 APP Cookie 后台续期会把有效活动会话打成 `APP_CREDENTIALS_CHANGED`（甚至归入 `auth_failed` 锁定至次日）。
  3. 10:00 `rush()` 收到 `-800` 时被 `run_flash_burst` 转为 `state='skipped'` 并丢弃 `code`，未触发当日停止后台重试。
- **修复批注（2026-11-27）**：已在 [star_day/auth.py](../features/star_day/auth.py) 优先复用 2 小时内有效缓存会话（包括独立短信登录会话，不再因共享 APP Cookie 缺失或刷新而失效）；在 [star_day/scheduler.py](../features/star_day/scheduler.py) 跳过已确认「今日已签 + 本月已领」账号的打开页、定时准备与刷新查询，准备后不再重查已完成签到；在 [checkin/flash.py](../features/checkin/flash.py) 与 [star_day/scheduler.py](../features/star_day/scheduler.py) 保留 `-800` 错误码并立即停止当日后台重试。

### [x] C-03 [High] 支付、滑块与短信验证码会话未与后台维护及只读查询隔离（违反第 19、21 行）
- **位置**：[coupons/use.py](../features/coupons/use.py#L223-L244)、[coupons/use.py](../features/coupons/use.py#L550)、[coupons/alipay.py](../features/coupons/alipay.py#L178)、[youth.py](../features/mobile_rights/youth.py#L158)、[mobile_rights/__init__.py](../features/mobile_rights/__init__.py#L119-L122)、[member_benefits/service.py](../features/member_benefits/service.py#L523-L532)、[member_benefits/service.py](../features/member_benefits/service.py#L1322)、[net_age/service.py](../features/net_age/service.py#L1304)、[bills.py](../features/information/bills.py#L166-L183)、[app.py](../app.py#L1346-L1351)
- **偏差表现**：
  1. 卡券支付宝滑块 `payment_challenges` 未计入 `busy_login` 且强校验 `credential_revision`，后台刷新 APP Cookie 会直接作废用户正在操作的滑块验证。
  2. 新青年 `youth_query` 只读查询无条件清空 `_selected` 与 `cfmId` 并重置券映射键，导致已发短信后刷新页面即无法提交兑换；且未计入 `busy_login`。
  3. `MemberBenefits` 完全缺少 `busy_login` 方法；校园与铂金礼包共用 `campus_operations[login_id]` 互相覆盖；`NetAge` 只读状态查询未加账号锁。
  4. `BillQueries.query` 在共享 Cookie 为空时未按需恢复一次；`monthly_credentials` 在共享账号 `login_required` 时直接拒绝 `CredentialCache` 中仍有效的贵州活动会话。
- **修复批注（2026-11-27）**：已全部修复：[coupons/use.py](../features/coupons/use.py) 与 [coupons/alipay.py](../features/coupons/alipay.py) 将有效 `payment_challenges` 计入 `busy_login` 并去除 `credential_revision` 强失效；[mobile_rights/youth.py](../features/mobile_rights/youth.py) 与 [mobile_rights/__init__.py](../features/mobile_rights/__init__.py) 保留未变券的映射键及 `_selected`/`cfmId` 并计入 `busy_login`；[member_benefits/service.py](../features/member_benefits/service.py) 新增 `busy_login`（并接入 `app.py` `app_verification_busy`），按 `(login_id, member_id)` 隔离校园/铂金操作；[net_age/_routes.py](../features/net_age/_routes.py) 为 `/api/net-age/status` 加 `account_lock`；[bills.py](../features/information/bills.py) 空 Cookie 时按需恢复一次；[app.py](../app.py) `monthly_credentials` 允许复用缓存中仍有效的贵州会话。

### [x] C-04 [High] 刷新进行中收到的账号登录完成通知被直接丢弃（违反第 21 行）
- **位置**：
  - 后端：[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L76-L112)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L195-L199)（`inspect` 运行中丢弃 `execute=False` 刷新通知，且未监听 `credential_revision` 变化）、[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py#L359-L366)、[surprise_scheduler.py](../features/net_age/surprise_scheduler.py#L180-L183)。
  - 前端：[AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx#L206)、[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L248)、[LingxiChatPage.tsx](../web/src/pages/lingxi-chat/LingxiChatPage.tsx#L179) 以及 `static/star-day.js#L45`、`daily-gold.js#L85`、`seven-day.js#L183`、`sunday-drama.js#L162` 在忙碌状态直接 `return` 未设待补刷标记。
- **修复批注（2026-11-27）**：已在后端 [monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py)、[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py)、[surprise_scheduler.py](../features/net_age/surprise_scheduler.py) 与前端 [AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx)、[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx)、[LingxiChatPage.tsx](../web/src/pages/lingxi-chat/LingxiChatPage.tsx)、[star-day.js](../static/star-day.js)、[daily-gold.js](../activities/daily_gold/static/daily-gold.js)、[seven-day.js](../activities/seven_day/static/seven-day.js)、[sunday-drama.js](../activities/sunday_drama/static/sunday-drama.js) 全面补齐忙碌态待补刷标记并在当前请求结束后接续刷新。

### [x] C-05 [Medium] 不符资格每日检查上限缺失、弹窗自动发短信与项目内残留路径（违反第 9、13、21、23 行）
- **位置**：
  - 资格检查限频：[checkin/scheduler.py](../features/checkin/scheduler.py#L425) 对 `ACTIVITY_UNAVAILABLE` 每 5 分钟重试；[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L160-L167) 刷新覆盖 `ineligible` 且随 `credential_revision` 触发自动任务；[net_age/service.py](../features/net_age/service.py#L751) 在网络请求前写死当日 `attempt_day`，瞬时断网被当作全天已查。
  - 自动发短信：[web-checkin.js](../activities/wechat_checkin/static/web-checkin.js#L99)、[seven-day.js](../activities/seven_day/static/seven-day.js#L220)、[star-day.js](../static/star-day.js#L148) 打开弹窗即自动发验证码。
  - 目录与独立运行规范：[usb_bridge.py](../workspace/clients/usb_bridge.py#L155)（266 行未引用 ADB 死代码且写 `ROOT/data`）、[risk_runtime.py](../features/member_benefits/risk_runtime.py#L542)（默认缓存路径位于源码树 `.cache`）。
- **修复批注（2026-11-27）**：已全部修复：[checkin/scheduler.py](../features/checkin/scheduler.py) 对 `ACTIVITY_UNAVAILABLE` 限频至每日一次；[seven_day/scheduler.py](../activities/seven_day/scheduler.py) 保留非手动刷新的 `INELIGIBLE` 且不再因 `credential_revision` 变化触发自动执行；[net_age/_surprise.py](../features/net_age/_surprise.py) 改为收到官方响应后再写入 `attempt_day`；[web-checkin.js](../activities/wechat_checkin/static/web-checkin.js)、[seven-day.js](../activities/seven_day/static/seven-day.js) 与 [star-day.js](../static/star-day.js) 取消打开弹窗自动发送短信；已删除未引用的 ADB 死代码 `workspace/clients/usb_bridge.py`，并将 [risk_runtime.py](../features/member_benefits/risk_runtime.py) 默认缓存目录迁至项目外的 `DATA_DIR / 'member-benefits-cache'`。

---

## 四、并发锁竞争、资源泄漏与边界问题（Reliability & Leaks）

### [x] L-01 [High] 持锁跨慢速外部 HTTP 请求阻塞同手机号其他业务
- **位置**：[app.py](../app.py#L423-L502)（卡券接口外层包裹 `unified.phone_lock`）、[notices.py](../features/coupons/notices.py#L44-L110)、[coupons/device.py](../features/coupons/device.py#L158-L197)、[checkin/teams.py](../features/checkin/teams.py#L189-L258)
- **建议**：移除 `app.py` 卡券路由外层的 `unified.phone_lock`（仅保留 `recover_coupon_app` 按需加锁）；将 `CouponNotices.get`、`CouponDevice.prepare`、`CheckinTeams.preview` 改为锁外并发请求 / `Future` 单飞合并。
- **修复批注（2026-11-27）**：已移除 [app.py](../app.py) 卡券路由外层的 `unified.phone_lock`（仅 `recover_coupon_app` 按需加锁）；将 [notices.py](../features/coupons/notices.py)、[coupons/device.py](../features/coupons/device.py) 与 [checkin/teams.py](../features/checkin/teams.py) 全部改为锁外 HTTP + `Future` 单飞合并。

### [x] L-02 [High] HTTP 会话、代理线程、内存字典与 SQLite 动态键泄漏
- **位置**：
  1. `app.py`（`#L60-L65, #L232-L240`）：`accounts`、`chat_states`、`management_locks`、`login_flows` 对无 Cookie 请求无限创建且无 TTL/LRU 清理。
  2. `activities/net_age_transport.py#L55-L64`：本地隧道 `_Tunnel.handle()` `settimeout(None)` 无空闲超时永久占用线程与套接字。
  3. 未关闭的 `Session`：`features/net_age/service.py#L438`（放弃的 `pending` 验证会话）、`features/star_day/auth.py#L59-L66`（过期的 `clients`）、`features/star_day/sms.py#L48-L55`（过期的短信会话）、`features/information/services.py#L369-L371`（被覆盖的 `prepared` 退订会话）、`recharge/scheduler.py#L76`（移除账号残留的 `ActivityClient.http`）；`recharge/checkin.py#L94` 的 `ThreadPoolExecutor` 未随停机关闭。
  4. `activities/net_age_surprise_protocol.py#L71, #L107` 与 `features/member_benefits/protocol.py#L99-L126`：以每次登录都会变化的 36 位 `token` 哈希（以及 `id(storage)` 内存地址）作为缓存和 SQLite `activity_state` 键，每次重登泄漏新行且无法复用设备指纹；`coupons/use.py#L415` 在校验订单存在前无上限写入 `payment_locks`。
- **修复批注（2026-11-27）**：已全部修复：[app.py](../app.py) 增加 2 小时 TTL / 256 上限 LRU 清理临时会话字典；[net_age_transport.py](../activities/net_age_transport.py) 增加 120s 隧道空闲超时；[net_age/service.py](../features/net_age/service.py)、[star_day/auth.py](../features/star_day/auth.py)、[star_day/sms.py](../features/star_day/sms.py)、[services.py](../features/information/services.py)、[recharge/scheduler.py](../recharge/scheduler.py) 与 [recharge/checkin.py](../recharge/checkin.py) 全面补齐过期/覆盖会话关闭与线程池停机关闭；[net_age_surprise_protocol.py](../activities/net_age_surprise_protocol.py) 与 [member_benefits/protocol.py](../features/member_benefits/protocol.py) 改用 `WeakKeyDictionary` 及稳定 `account_id`/`account_key` 复用设备指纹状态；[coupons/_orders.py](../features/coupons/_orders.py) 先校验订单归属后再创建 `payment_locks`。

### [x] L-03 [Medium] 账号退出登录清理不完整与原始 Cookie 落盘
- **位置**：[app.py](../app.py#L915-L982)、[net_age/service.py](../features/net_age/service.py#L498-L504)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L402-L410)、[checkin/scheduler.py](../features/checkin/scheduler.py#L649-L672)
- **详情**：`net-age-crypto:<id>` 持久化了含原始 `Cookie`/`User-Token` 的抓包诊断数据；`clear_login_states` 未调用 `NetAge`、`SurpriseScheduler`、`MemberBenefits`、`CouponUseManager`、`ServiceCancellations`、`CheckinBeans`、`PartnerLogins` 的清理逻辑，也未清理 `chat_states` 与 `lingxi_auth_locks`；`enable_recharge=False` 分支退登漏查多个调度器的 `busy_login`。
- **修复批注（2026-11-27）**：已在 [net_age/service.py](../features/net_age/service.py) 对 `net-age-crypto:<id>` 写入前深度脱敏 `Cookie`/`User-Token`/`Authorization` 等凭据字段；补齐 `NetAge`、`SurpriseScheduler`、`MemberBenefits`、`CouponUseManager`、`ServiceCancellations`、`CheckinBeans`、`PartnerLogins` 的 `forget()` 并在 [app.py](../app.py) `clear_login_states` 与 `logout_busy_error` 中完整接入（同步清理 `lingxi_auth_locks` 并统一 `enable_recharge=False` 忙碌检查）。

### [x] L-04 [Medium] 平台兼容性、时间边界与前端组件细节 Bug
- [network_interfaces.py](../workspace/network_interfaces.py#L97-L110)：Windows `GetAdaptersAddresses` 未处理二次调用返回 `111`（`ERROR_BUFFER_OVERFLOW`），且 PPP 适配器 `value.friendly` 为 `None` 时字符串拼接抛 `TypeError` 阻断服务启动。
- [storage.py](../workspace/accounts/storage.py#L97-L126) / [ui_assets.py](../workspace/ui_assets.py#L117)：`access_security`、`update_check`、`network_settings` 读写未捕获 `sqlite3.Error`/`ValueError`；`ManifestResolver._load` 未捕获热编译瞬间的 `JSONDecodeError`/`OSError`。
- [youth.py](../features/mobile_rights/youth.py#L86-L88)：`_new_confirmation_id` 未使用北京时间 `SHANGHAI`，且毫秒补零误用 `.ljust(3, '0')`（5ms 变成 `'500'`）。
- [monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L268-L270)：跨零点完成任务时用本地当前时间而非官方会话日期写 `completed_date`，误跳过次日打卡。
- [checkin/beans.py](../features/checkin/beans.py#L257)、[checkin/beans.py](../features/checkin/beans.py#L436-L450)：关闭自动签到时仍自动触发云豆任务，且启动时未捕获 `LoginStorageError` 及重置中断的 `'running'` 状态。
- [lingxi/scheduler.py](../features/lingxi/scheduler.py#L317-L329)：`_worker` 的 `finally` 覆盖了 `prepare` 失败的具体错误原因；`cancel_login` 仅过滤 `j['enabled']` 漏掉运行中任务。
- [cashier_h5.py](../features/coupons/cashier_h5.py#L316)：`orderCancel` 成功提交后，若紧接着的 `_read_order` 网络超时，向用户抛出「没有付款/连接失败」而非提示「取消请求已提交、请核对订单状态」。
- [activity_packages.py](../activity_packages.py#L77)、[activity_packages.py](../activity_packages.py#L93)：`PureWindowsPath.is_reserved()` 在 Python 3.13 产生 `DeprecationWarning`（Python 3.15 移除，应换为 `os.path.isreserved`）。
- 前端细节：
  - [NetAgePage.tsx](../web/src/pages/net-age/NetAgePage.tsx#L113-L115)、[PartnersTab.tsx](../web/src/pages/checkin/PartnersTab.tsx#L116-L127)：SPA 卸载时未递增请求代数/挂载标志，在途请求返回后会继续续期后台轮询定时器。
  - [UpdateNotifier.tsx](../web/src/shell/UpdateNotifier.tsx#L73-L79)：当 60s 定时器触发时若标签页处于隐藏状态，直接跳过且不再重设下一次定时器，导致整次会话永久停止更新检查。
  - [CheckinPage.tsx](../web/src/pages/checkin/CheckinPage.tsx#L239-L254)（`openAutoModal` 读旧闭包 `model`）、[BeansTab.tsx](../web/src/pages/checkin/BeansTab.tsx#L93-L127)（A->B->A 快速切号缺单调计数器）、[MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L337-L373)（切号未清空 `eligibilityResult` 串号）、[CouponsPage.tsx](../web/src/pages/coupons/CouponsPage.tsx#L250)（非 `active` 状态跳过按需恢复查询）。
  - [api/platforms.ts](../web/src/api/platforms.ts#L89-L105)、[api/recharge.ts](../web/src/api/recharge.ts#L105-L187)、[api/lingxiChat.ts](../web/src/api/lingxiChat.ts#L39-L60)：自定义 `fetch` 漏检 `X-Workspace-Access` / `X-Workspace-Feature-Disabled` 或非 JSON 502 HTML 响应；`/recharge/` 并发初始化 CSRF 未做单飞去重。
  - [api/checkin.ts](../web/src/api/checkin.ts#L145)：将后端强校验为 `str` 的 `cost` 等金额字段声明为 `number`；[recharge/templates/react_page.html](../recharge/templates/react_page.html#L5-L8) 缺失 `color-scheme` 与 `viewport-fit=cover`；[WorkspaceApp.tsx](../web/src/shell/WorkspaceApp.tsx#L419-L433) 同路径切换 query 参数时未更新顶栏「共享账号」返回链接 `return=`。
- **修复批注（2026-11-27）**：以上全部后端与前端细节已逐项修复，涉及 [network_interfaces.py](../workspace/network_interfaces.py)、[storage.py](../workspace/accounts/storage.py)、[ui_assets.py](../workspace/ui_assets.py)、[youth.py](../features/mobile_rights/youth.py)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py)、[checkin/beans.py](../features/checkin/beans.py)、[lingxi/scheduler.py](../features/lingxi/scheduler.py)、[cashier_h5.py](../features/coupons/cashier_h5.py)、[activity_packages.py](../activity_packages.py)（零 `DeprecationWarning`）、[NetAgePage.tsx](../web/src/pages/net-age/NetAgePage.tsx)、[PartnersTab.tsx](../web/src/pages/checkin/PartnersTab.tsx)、[UpdateNotifier.tsx](../web/src/shell/UpdateNotifier.tsx)、[CheckinPage.tsx](../web/src/pages/checkin/CheckinPage.tsx)、[BeansTab.tsx](../web/src/pages/checkin/BeansTab.tsx)、[MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx)、[CouponsPage.tsx](../web/src/pages/coupons/CouponsPage.tsx)、[http.ts](../web/src/core/http.ts)、[platforms.ts](../web/src/api/platforms.ts)、[recharge.ts](../web/src/api/recharge.ts)、[lingxiChat.ts](../web/src/api/lingxiChat.ts)、[checkin.ts](../web/src/api/checkin.ts)、[react_page.html](../recharge/templates/react_page.html) 与 [WorkspaceApp.tsx](../web/src/shell/WorkspaceApp.tsx)。

---

## 五、构建体积、性能与架构优化建议（Optimizations）

### [x] O-01 清理约 210 MB+ 废弃 Node.js 运行时与桌面版 OpenCV（Docker 镜像瘦身 >250 MB）
- **分析**：当前生产业务已零处调用 `node` 子进程（网龄 Wheel 已由 `PythonWheel` 纯 Python 替代，会员风控使用 `py_mini_racer`；`features/net_age/service.py#L21` 仅从 `activities.net_age_wheel` 导入静态常量 `MOBILE_APP_HEADERS`）。但 [Dockerfile](../Dockerfile#L2-L5)、[Dockerfile](../Dockerfile#L32-L34) 仍拷贝 115 MB `/usr/local/bin/node` + 93 MB `node_modules`（`@napi-rs/canvas`、`jsdom`）+ 1.4 MB `activities/net_age_runtime/`；[requirements.txt](../requirements.txt#L8) 使用完整版 `opencv-python`（拉入 `libgl1`/`libglib2.0-0`）。
- **建议**：将 `MOBILE_APP_HEADERS` 迁入 `activities/net_age_protocol.py`，移除 `NodeWheel`、`.mjs`、`net_age_runtime/` 及 Dockerfile `node-deps` 阶段（`jsdom` 仅保留在开发测试依赖中）；将 `opencv-python` 替换为 `opencv-python-headless`，删除 `requirements-desktop.txt` 重复声明的 `Pillow`。
- **修复批注（2026-11-27）**：已将 `MOBILE_APP_HEADERS` 迁入 [net_age_protocol.py](../activities/net_age_protocol.py)，删除废弃的 `activities/net_age_wheel.{py,mjs}`、`activities/net_age_device.mjs`、`activities/net_age_runtime/`、`tests/test_net_age_wheel_runtime.mjs`；更新 [Dockerfile](../Dockerfile) 移除 `node-deps` 运行时拷贝，更新 [package.json](../package.json) 移至 `devDependencies`；将 [requirements.txt](../requirements.txt) 改为 `opencv-python-headless` 并移除 [requirements-desktop.txt](../requirements-desktop.txt) 中重复的 `Pillow`。

### [x] O-02 优化前端 Vite `manualChunks`：消除 `account-bridge` 与 `/access` 误加载的 1.3 MB 依赖包
- **分析**：
  1. [account-bridge.tsx](../web/src/entries/account-bridge.tsx#L4) 仅 75 行原生 DOM 代码，因导入 `../shell/events` 命中 [vite.config.ts](../web/vite.config.ts#L58-L60) `/src/shell/` 分包规则，连带静态引入 `_workspace-shell` + `_vendor-react`（222 KB）+ `_vendor-antd`（1,004 KB），使所有原生活动页额外加载 1.3 MB JS。
  2. `/access` 登录页仅需极简表单，却加载了包含 `Table`/`Drawer`/`Steps` 的整块 `vendor-antd`。
  3. [AccountBridgeModal.tsx](../web/src/shell/AccountBridgeModal.tsx)（183 行）与 `tokens.css#L1348-L1390` 当前零引用；[ui_assets.py](../workspace/ui_assets.py#L312-L320) 在生产环境无条件暴露了调试路由 `/_ui/p0-sandbox`。
- **建议**：将 `events.ts` 下沉至 `src/core/` 使 `account-bridge` 独立为 ~2 KB 脚本；细化 `antd` 分包（拆开图标、cssinjs 与重型数据组件）并轻量化 `/access`；门控 `/_ui/p0-sandbox`；视用券会话保持需求决定恢复内嵌重登弹窗或清理 `AccountBridgeModal.tsx`。
- **修复批注（2026-11-27）**：已将 `events.ts` 下沉至 [core/events.ts](../web/src/core/events.ts) 并拆分 [core/themeBase.ts](../web/src/core/themeBase.ts) 与 [vite.config.ts](../web/vite.config.ts) 无环分包（`workspace-events` / `workspace-core` / `workspace-providers` / `vendor-icons-svg` / `vendor-react` / `vendor-antd`），`account-bridge` 降为约 **2.0 KB** 独立纯 DOM 脚本，[access.tsx](../web/src/entries/access.tsx) 彻底移除 `antd` 依赖（`5.06 KB` + `workspace-core` + `vendor-react`）；清理零引用的 `AccountBridgeModal.tsx` 与旧弹窗暗色 CSS；在 [ui_assets.py](../workspace/ui_assets.py) 门控 `/_ui/p0-sandbox`（仅 `LINGXI_UI_SANDBOX=1` 或测试/调试模式启用）。

### [x] O-03 消除后台高频空转轮询、重复 V8 实例与冗余上游请求
- **周三充值空闲轮询降频 & 持久化 `const_id`**：[recharge/scheduler.py](../recharge/scheduler.py#L324) 主循环全天候每 `0.1s`（每天 86.4 万次）调用 `_sync_automatic()` 加锁扫描账号池（08:00 精准发包已在 `_worker` 内独立完成），空闲态将同步间隔调至 5s 即可；在 [recharge/cmcc.py](../recharge/cmcc.py#L229-L239) 持久化 `const_id` 避免每次重启重跑 V8，并为 07:55 V8 并发加上信号量上限（注：`recharge/device.py` 与 `features/coupons/device.py` 为尚未全量接入的纯 Python 原型，保留时应注明边界）。
- **复用纯 Python Wheel 0.0.8 省去第二个 256 MB V8 实例**：[member_benefits/risk_runtime.py](../features/member_benefits/risk_runtime.py#L231-L279) 每次领取启动两个 256 MB V8 实例，其中 `wheel_bg-0.0.8.wasm` 在 [net_age_surprise_protocol.py](../activities/net_age_surprise_protocol.py#L1-L60) 已有同版本纯 Python 实现，直接复用可节省约 256 MB 峰值内存与数百毫秒耗时。
- **合并上游重复查询与本地配置缓存**：[checkin/beans.py](../features/checkin/beans.py#L582) 自动任务循环复用已建立的 `(client, session)` 并在末尾统一查一次 `_state()`（可减少约 70% 请求）；[monthly_coupon/client.py](../features/monthly_coupon/client.py#L299) 去掉每步重复请求的 `prizeList`；[mobile_rights/gateway.py](../features/mobile_rights/gateway.py#L80-L125) 缓存 `gateway.json` 与 `page_signature`（避免每次请求重算 56-bit PC1 置换与 6 轮 3DES）。
- **修复批注（2026-11-27）**：已全部落地：[recharge/scheduler.py](../recharge/scheduler.py) 空闲同步降频至 5s，[recharge/cmcc.py](../recharge/cmcc.py) 在独立域持久化 `const_id` 并增加 V8 并发信号量上限；[risk_runtime.py](../features/member_benefits/risk_runtime.py) 复用 [net_age_surprise_protocol.py](../activities/net_age_surprise_protocol.py) 纯 Python Wheel 0.0.8 省去第二个 V8 实例；[checkin/beans.py](../features/checkin/beans.py) 复用单次会话末尾统一拉取状态；[monthly_coupon/client.py](../features/monthly_coupon/client.py) 仅末尾按需查询 `prizeList`；[mobile_rights/gateway.py](../features/mobile_rights/gateway.py) 为配置加载与 `page_signature` 增加 `lru_cache`。

### [x] O-04 收敛多套重复调度器线程池与拆分超大单文件
- **统一线程池与 `FeatureLease` 传播**：8 个业务与插件调度器各自创建轮询线程与独立 `ThreadPoolExecutor`（单进程总计 >100 个最大线程，且 `StarDayScheduler` 与 `MonthlyCouponScheduler` 误用标准库 `ThreadPoolExecutor` 而非 `workspace.feature_runtime.ThreadPoolExecutor`，丢失 `ContextVar` 功能开关代数传递），建议抽取统一调度基类与共享执行池，并统一 `features/checkin/video.py` 与 `activities/sunday_drama/video.py` 的媒体播放实现。
- **收敛公共协议与拆分大文件**：抽取共享的 `getBigNetToken` 换票辅助函数与 `features/information/_gateway.py` 原生网关调用层；按子域拆分 [member_benefits/service.py](../features/member_benefits/service.py)（1,953 行）、[net_age/service.py](../features/net_age/service.py)（1,377 行）与 [coupons/use.py](../features/coupons/use.py)（1,234 行）。
- **修复批注（2026-11-27）**：已全部收敛与拆分：全项目调度器（含 `star_day`、`monthly_coupon`、`seven_day`、`checkin_common` 及 `recharge/app.py`）统一使用 `workspace.feature_runtime.ThreadPoolExecutor` 传播 `FeatureLease` 并收紧并发上限；统一 [checkin/video.py](../features/checkin/video.py) 与 [sunday_drama/video.py](../activities/sunday_drama/video.py) 媒体播放逻辑；抽取共享换票模块 [workspace/accounts/tokens.py](../workspace/accounts/tokens.py)（覆盖 6 个业务模块）与原生网关公共层 [features/information/_gateway.py](../features/information/_gateway.py)；将三大超长模块按子域拆分并保持向后兼容导出：[member_benefits/service.py](../features/member_benefits/service.py)（2,035 -> 729 行 + `_starbucks`/`_suixin`/`_campus`/`_discount`/`_routes`）、[net_age/service.py](../features/net_age/service.py)（1,440 -> 844 行 + `_client`/`_surprise`/`_routes`）、[coupons/use.py](../features/coupons/use.py)（1,284 -> 618 行 + `_orders`/`_redemption`）。
