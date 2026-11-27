# 灵犀工作台（Lingxi Workspace）二次审计 62 项问题修复最终验收报告

> **基线依据**：[`fix/REMEDIATION_PLAN.md`](./REMEDIATION_PLAN.md)、[`fix/PROJECT_AUDIT_REPORT_ROUND2.md`](./PROJECT_AUDIT_REPORT_ROUND2.md)、[`AGENTS.md`](../AGENTS.md)
> **进度明细**：[`fix/REMEDIATION_PROGRESS.md`](./REMEDIATION_PROGRESS.md)
> **执行日期**：2026-11-27
> **团队组织**：Coordinator + Frontend Agent + Backend Agent + Database Agent + Security Agent + Performance Agent + Platform Agent + QA Agent + Independent Verifier（不参与业务代码编写，独立执行源码审计、边界核查与测试验收）

---

## 一、执行总览

| 阶段 | 波次 | 问题总数 | 已修复并独立核验（Verified） | Pending / Blocked | 阶段门禁结论 |
| --- | --- | :---: | :---: | :---: | :---: |
| **P0（阻断级）** | Wave 0 | 6 | **6** | 0 | **PASS（6/6）** |
| **P1（高优先级）** | Waves 1A–1D | 20 | **20** | 0 | **PASS（20/20）** |
| **P2（中低优先级）** | Waves 2A–2E | 36 | **36** | 0 | **PASS（36/36）** |
| **合计** | **全波次** | **62** | **62** | **0** | **ALL 62/62 VERIFIED** |

### 关键约束遵守核验
1. **原报告 `S-03` 保持跳过（全部 7 条边界零越界）**：
   - `workspace/network_access.py:16-39` 保持 `classify_access_host(host, *, allow_domains=True)`；
   - `workspace/network_access.py:310` 与 `docker-compose.yaml` 保持默认全网卡 `ipv4: True, ipv6: True` / `0.0.0.0` 监听未改动；
   - 非回环地址首次 `/api/access/password` 设密正常保留（配合 `/api/csrf` 兼容）；
   - `AccessSecurity._verify()` 全局共享错密冷却机制未改动；
   - `GET /api/access/status` 返回键集合严格保持 `{'configured', 'local', 'authenticated', 'retry_after'}`；
   - `R-C04` 仅移除 Docker `Host`+`peer.is_private` 提权；`R-H17` 仅收窄本机 `/_desktop/*` 免会话放行至 `POST /_desktop/{open,quit}`。
2. **已确认 5 项设计决策（A–E）100% 落地**：
   - **决策 A（`R-C04`）**：彻底移除 Docker 伪造 `Host`+`peer.is_private` 提权；
   - **决策 B（`R-M18`）**：Ed25519 插件验签默认 fail-closed（本地开发需 `LINGXI_ALLOW_UNSIGNED_PACKAGES=1`），任何情况下禁止未签名包覆盖内置活动 ID；
   - **决策 C（`R-M16`）**：`index-private-web_a54cc0c.js` 迁入哈希锁 CSP 隐藏沙箱 iframe `/static/coupon-risk.html` + 严格 MIME/`sandbox` CSP + 零本机 `Origin`/`Referer` 外泄 + 预留 `LINGXI_COUPON_RISK_JS_SHA256` 校验钩子；
   - **决策 D（`R-M27`）**：前期已完成 `recharge/app.py` 并发封顶 8 与 8 个常规调度器共享 16 线程池（抢购池 `checkin`/`star_day`/`flash` 与 `LingxiScheduler` 1–1024 并发保持完全独立）；**剩余的 `app.py` 与 5 个超过 1,000 行前端 TSX 文件结构性拆分已于 2026-11-27 在独立分支 `refactor/r-m27-modularization` 完成并通过 Independent Verifier 独立核验（详见 [`fix/R-M27_REFACTOR_REPORT.md`](./R-M27_REFACTOR_REPORT.md)）**；
   - **决策 E（`R-M30`）**：完整保留 `static/` 目录，仅移除服务端 `Pillow`（迁移至 `requirements-desktop.txt`，`partner_qr` 改纯 Python `SvgPathFillImage`）、Docker 侧排除 `desktop.py`/根 `package*.json`/`wheel-0.0.8/`（仓库侧 `wheel-0.0.8/` 与 `wheel_runtime.js` 完好保留）。
3. **无副作用与用户文件保护**：全程仅使用临时 SQLite 数据库与模拟凭据，未执行任何真实充值、支付、领券、权益领取或短信发送操作；用户原有未提交文件 `fix/PROJECT_AUDIT_REPORT_ROUND2.md` 与 `fix/REMEDIATION_PLAN.md` 保持零改动；原报告 `fix/PROJECT_AUDIT_REPORT.md` L34、L144、L291 三处勘误已完成更正。

---

## 二、全部 62 项问题修复与独立核验明细

### 2.1 P0 阻断级问题（6 项 · Wave 0）

| 编号 | 原始严重度 | 负责 Agent | 核心修改文件 | 修复概要 | 回归测试与结果 | 独立核验 | 状态 |
| :---: | :---: | --- | --- | --- | --- | :---: | :---: |
| **R-C01** | Critical | Backend | `features/net_age/service.py`, `tests/test_net_age.py`, `tests/test_audit_regressions.py` | 补齐 `NetAge._sanitize_exchange` `@staticmethod`，扩展 14 项敏感键集并递归脱敏 cookie dict `{name,value}` 与嵌套 JSON 字符串 | 真实临时 SQLite 端到端 `probe_flow`/`_submit` 与脱敏用例全通过 | PASS | Verified |
| **R-C02** | Critical | Backend | `recharge/checkin.py`, `recharge/scheduler.py`, `features/checkin/scheduler.py`, `features/star_day/{auth,sms,scheduler}.py`, `app.py`, `desktop.py`, `workspace/clients/android_runtime.py` | `self.shutdown` 改名 `self._shutdown_event`；`CheckinScheduler.shutdown` 调 `beans.shutdown()`；`StarDay` 缓存/短信会话补 `close()`；三端停机隔离防中断 | `create_app(enable_recharge=True)` 全量启停与 `android_runtime.stop()` 测试通过 | PASS | Verified |
| **R-C03** | Critical | Frontend | `web/src/pages/coupons/{CouponUseModal,CouponsPage}.tsx`, `web/src/test/auditRegressions.test.tsx` | `CouponUseModal` 用 `callbacksRef`/`loadersRef` 稳定回调并将初始化 `useEffect` 收窄为 `[mode]`；`CouponsPage` 稳定 5 回调且无变化不建新数组 | 3 项父子联动集成测试（401 附 `account` 严格单次请求 + 父刷新不打断短信）全通过 | PASS | Verified |
| **R-C04** | Critical | Security | `workspace/platform_manager.py`, `tests/test_activity_plugins.py`, `tests/test_audit_regressions.py` | 移除 Docker `Host`+`peer.is_private` 提权分支，仅信任 `AccessGate` 的 `workspace.local_access`（严守 `S-03`） | `LINGXI_DOCKER=1` + `172.17.0.1` 伪造 `Host/Origin` 访问上传/导出/删除全返 403 | PASS | Verified |
| **R-C05** | Critical | Backend | `workspace/accounts/pool.py`, `app.py`, 7 个调度器 | U1 `accounts_load_error()`，统一 `_AccountsView` 装配，7 处调度器全量接入 `load_error` 保护态守卫 | 真实 SQLite 7 调度器 `load_error` 多次 `tick`/同步 100% 保留任务与记录 | PASS | Verified |
| **R-H18** | High | Platform | `build_tools/smoke_docker.py` | 替换已移除的 `node`/`@napi-rs/canvas` 探针为纯 Python 离线校验（无 `node`、`encrypt_frame`、`_run_wheel_python`、`MiniRacer`） | `docker build` + `smoke_docker.py` 两轮容器启停持久化退出码 0 | PASS | Verified |

### 2.2 P1 高优先级问题（20 项 · Waves 1A–1D）

| 编号 | 原始严重度 | 负责 Agent | 核心修改文件 | 修复概要 | 回归测试与结果 | 独立核验 | 状态 |
| :---: | :---: | --- | --- | --- | --- | :---: | :---: |
| **R-H01** | High | Frontend | `web/src/pages/mobile-rights/MobileRightsPage.tsx` | 同步 `setBusyKind`/`resetBusy`/`claimedAmountRef`，4 写处理器统一改判 `busyRef.current` | `p1Wave1a.test.tsx` 4 项用例（立即刷新 + 连击单 POST）通过 | PASS | Verified |
| **R-H02** | High | Frontend | `web/src/pages/platforms/PlatformsPage.tsx` | 同步 `setFeaturesWorkingSync`，4 管理写处理器 `finally` 立即刷新并防连击 | `p1Wave1a.test.tsx` 4 项用例通过 | PASS | Verified |
| **R-H03** | High | Frontend | `web/src/core/url.ts`, `AccountsPage.tsx`, `entries/access.tsx`, `static/access.js` | U8 零 `antd` `parseSafeInternalPath` 拦截反斜杠、控制字符与点段归一化 `//host` | `auditRegressions.test.tsx` + `test_access_workflow.mjs` + `/access` 零 `antd` 通过 | PASS | Verified |
| **R-H04** | High | Frontend | `web/src/api/recharge.ts` | 新增 `clearCsrfCache()`；非幂等写遇 `403 CSRF_REJECTED` 清缓存并后台预热，永不自动重放 | `auditRegressions.test.tsx` 验证首击单 POST、二次点击成功 | PASS | Verified |
| **R-H05** | High | Frontend | `web/src/pages/lingxi-tasks/TaskModals.tsx` | `BatchAdjustModal` 使用 `tasksRef` 并将初始化 `useEffect` 依赖收敛为 `[open]` | `p1Wave1a.test.tsx` 3 次克隆数组重渲染零清屏通过 | PASS | Verified |
| **R-H06** | High | Backend | `features/star_day/{scheduler,client}.py` | `benefit_key`/`sign_key` 拆为独立 `if` 块；注入 `client.clear_submit` 在 `_inspect` 确认未完成后清除未确认旧标记 | `test_star_day.py` + `test_star_day_recurring.py` 通过 | PASS | Verified |
| **R-H07** | High | Backend | `features/mobile_rights/__init__.py`, `app.py` | 严格拆分不含 `pending` 的 `verification_busy()` 接入 `app_verification_busy` 防自锁，保留 `busy_login()` 接入 `maintain_login` 与退登 | `test_mobile_rights.py` 防自锁与写入/新青年短信阻断用例通过 | PASS | Verified |
| **R-H08** | High | Backend | `features/monthly_coupon/scheduler.py` | 删除死代码、内层 `try...finally` 无条件释放 `running`/`executing`、护航 `submit`；无未到期 `retry_at` 时 `manual=True` 补刷 | `test_monthly_coupon_scheduler.py` 5 项新用例通过 | PASS | Verified |
| **R-H09** | High | Backend | `features/checkin/beans.py`, `app.py` | `CheckinBeans` 增 `busy_login()`；统一退登管道与异常转换为 `ActivityError`（409/503），主应用与 `/recharge` 零 500 | `test_account_center.py` + `test_recharge_activity.py`（`testing=False`）全通过 | PASS | Verified |
| **R-H10** | High | Backend | `activities/{checkin_common,seven_day}/scheduler.py`, `features/star_day/scheduler.py` | 3 调度器最内层 `finally` 无条件释放 `running`；`SevenDayScheduler.forget` 忙时抛 409、`tick` 跳过忙号 | 3 调度器 `_commit`/`close`/`submit` 异常释放测试全通过 | PASS | Verified |
| **R-M01** | Medium | Backend | `features/coupons/{_redemption,_orders}.py` | 持久化增 `chose_amount=choice['value']` 供收银台面额比对，保留 `charge_amount` 供支付宝应付校验 | `test_coupon_order_ownership.py` + `test_coupon_use.py` 折扣/满减/旧记录全通过 | PASS | Verified |
| **R-H16** | High | Security | `workspace/file_security.py`, 8 处调用点, `fix/PROJECT_AUDIT_REPORT.md` | U2 纯标准库跨平台权限（Windows `ctypes` 保护型 DACL + POSIX 无 TOCTOU `0700`/`0600`）与原子写；更正原报告 L34/L144 | `test_file_security.py` POSIX 实测 + Windows `ctypes` mock 通过（Windows 真机待验） | PASS | Verified |
| **R-H11** | High | Platform | `workspace/accounts/{macos_keychain,credential_protection,storage}.py`, `android/.../CredentialVault.java` | 全端统一 `has_data` 防分裂加密；macOS/Android 延迟 `_allow_key_create`；`CredentialVault` 拆 `key(boolean create)` + `>=28` 校验；`_android_vault` 包装 Java 异常 | `test_credential_vault.py` 9 项 mock 与 Java 静态断言通过（macOS/Android 真机待验） | PASS | Verified |
| **R-H13** | High | Database | `workspace/accounts/storage.py`, `workspace/access_security.py`, 17 启动模块, `net_age_surprise_protocol.py` | 35 个公开存储方法统一收敛为 `LoginStorageError`；18 启动模块记录 `load_error` 与写入守卫；`AccessSecurity` 严格 Fail-Closed 503 | `test_storage_resilience.py` 35 方法、10+ 表损坏启动与 503 鉴权全通过 | PASS | Verified |
| **R-H14** | High | Database | `workspace/accounts/credentials.py`, `features/coupons/notices.py` | `CredentialCache` 四元代际计数防在途回写，严格锁序 `_key_lock -> self.lock -> storage.lock`；`clone_scope()` 替代绕锁直写 | `test_credential_cache.py` + `test_coupon_notices.py` 多线程竞态全通过 | PASS | Verified |
| **R-H12** | High | Database | `storage.py`, 6 退登域, `app.py`, `platform_manager.py`, `wechat_checkin`, `sunday_drama` | 新增 `activity_data_keys`/`delete_activity_data_prefix`；6 退登域含冷重启传 `phone` 全清；删活动覆盖 `pending` 态并清缓存且严保 `COC_SCOPE` | `test_logout_and_delete_cleanup.py` 11 项实库用例全通过 | PASS | Verified |
| **R-H15** | High | Performance | `features/member_benefits/{protocol,risk_runtime}.py`, `recharge/cmcc.py` | 短持 `storage.lock` 合并 DFP 状态；全局 `_V8_SEMAPHORE` 取代局部信号量；Android 默认切 `_run_wheel_python` | `test_member_benefits_{protocol,risk_runtime}.py` 双线程 `Barrier` + 10 轮并发压测通过 | PASS | Verified |
| **R-H17** | High | Security | `workspace/access_security.py`, `desktop.py`, `static/desktop-window.js` | 远端 `/_desktop/*` 一律 403，本机仅白名单放行 `POST /_desktop/{open,quit}`；SSE 上限 8（429 JSON）且 `signal_quit` 立即唤醒；`fetch keepalive` + CSRF | `test_access_security.py` + `test_desktop_runtime.py` + Node VM 验证全通过 | PASS | Verified |
| **R-H19** | High | Performance | 4 调度器, `workspace/navigation_status.py`, `features/coupons/use.py` | 6 处热路径消除持锁全量 `deepcopy`；`star_day` 状态读移入锁内；`navigation_issues` 单锁原地计数；`coupons/use` 惰性 CoW | `test_performance_hotpaths.py` 验证 6 处 `deepcopy` 严格为 0 次 | PASS | Verified |
| **R-H20** | High | Performance | 5 调度器, `net_age_transport.py`, `network_access.py`, `NetworkEndpoints.tsx`, `PlatformsPage.tsx`, `api/platforms.ts` | 动态休眠 + `wake` Event（不损抢购精度），`daily_gold` 单 tick 1 次 `metadata()`；隧道 30s 超时；兼容 `server is None` 的 10s 网卡 TTL 缓存 + `?refresh=1`；前端降频 | `test_performance_hotpaths.py` + `test_network_live.py` + `p1Wave1d.test.tsx` 全通过 | PASS | Verified |

### 2.3 P2 中低优先级问题（36 项 · Waves 2A–2E）

| 编号 | 原始严重度 | 负责 Agent | 核心修改文件 | 修复概要 | 回归测试与结果 | 独立核验 | 状态 |
| :---: | :---: | --- | --- | --- | --- | :---: | :---: |
| **R-M02** | Medium | Backend | `features/checkin/{cloud,baidu_map}.py` | 落地页 `GET` 捕 `RequestsError` 转 `CheckinError(..., 'UPSTREAM_NETWORK')` 避免卡死 `'running'` | `test_checkin_beans.py` + `test_checkin_baidu_map.py` 通过 | PASS | Verified |
| **R-M03** | Medium | Backend | `activities/coc_client.py` | 会话恢复重试透传 `recover=False`, `wheel_environment`, `wheel_encrypt`, `request_sender` | `test_credential_cache.py` 连续 `'40'` 单次恢复测试通过 | PASS | Verified |
| **R-M04** | Medium | Backend | `activities/sunday_drama/{visits,client}.py` | 短路规避 `saved is None` `TypeError`；缺 `QWHD_SESSION_TOKEN` 失效缓存抛 401 | `test_sunday_drama.py` 通过 | PASS | Verified |
| **R-M05** | Medium | Backend | `features/information/services.py`, `app.py`, `recharge/scheduler.py` | 清除类内重名方法；退登清 `chat_states` 且 `enable_recharge=False` 锁内判忙；`_sync_automatic` 遵守锁序防 `KeyError` | AST 全仓零重名断言 + 并发锁序测试通过 | PASS | Verified |
| **R-M14** | Medium | Backend | `recharge/scheduler.py`, `features/checkin/cainiao.py`, `app.py`, `features/coupons/_orders.py` | 消除静默 `except: pass`、宽泛捕获、重复判空与冗余退登；提取 `_prune_locked_orders_locked` | `assertLogs` 与 4 领域回归全通过 | PASS | Verified |
| **R-L01** | Low | Backend | 6 处守护循环调度器/管理器 | 6 处守护循环补 `except Exception` 记日志与安全 `warning` 保线程不死；`daily_gold` 关闭自动仍消费 `restored` 只读补刷 | `test_p2_wave2a_backend.py` 6 守护线程存活测试通过 | PASS | Verified |
| **R-M20** | Medium | Database | `workspace/data_directory.py` | `_open_readonly_sqlite` 有 `-wal` 拷至 `0o600` 临时目录防丢页；`_move_path` 跨分区 SHA-256 搬移；`accounts.sqlite3` 为最后提交点；随机备份后缀 | `test_data_directory.py` 4 项新增用例通过 | PASS | Verified |
| **R-M21** | Medium | Database | `workspace/accounts/{storage,pool}.py`, `app.py`, `desktop.py`, `android_runtime.py` | 受锁持久连接 + `BEGIN IMMEDIATE` + `synchronous=NORMAL` + `busy_timeout=5000` + 三端 `close()`；`load_error` 下写登录路由返 503 | `test_p2_wave2b_db.py` + `test_session_recovery.py` 通过 | PASS | Verified |
| **R-M22** | Medium | Database | `recharge/{cmcc,accounts,app,checkin}.py` | 无号分层设备键、兼容新旧 `const_id` 存储；遇明确设备拒码有界刷新 1 次（`claim` 不重放 `drawPrize`，`getInviteCode` 只读重试 1 次） | `test_recharge_device.py` + `test_wednesday_checkin.py` 通过 | PASS | Verified |
| **R-M23** | Medium | Database | 7 处加密 Blob 持久化模块 | 补滑窗上限（10/20/60）与终态 180/370 天裁剪，严格永不裁剪 `submitted`/`unknown`/`payment_required` 与未确认标记 | `test_p2_wave2b_pruning.py` 11 项用例全通过 | PASS | Verified |
| **R-M24** | Medium | Database | `recharge/accounts.py`, `desktop.py`, `features/member_benefits/risk_runtime.py` | 三处统一委托 U2 `atomic_write_json`（`fsync` + 异常必删 `.tmp`） | `test_file_security.py` 三处 `fsync`/失败删临时文件通过 | PASS | Verified |
| **R-M25** | Medium | Database | `activities/wechat_checkin/plugin.py`, `test_wechat.py` | `inspect.signature` 探测 `allow_cached=True`；共享 ID 统一映射独立 `wx-<hash>` 完全脱离共享退登 | `activities/wechat_checkin/tests/test_wechat.py` 通过 | PASS | Verified |
| **R-L06** | Low | Database | 7 处持久化模块（含 `wechat_checkin`/`recharge`/`notices`/`mobile_rights`/`net_age`/`access_security`/`update_checker`） | 全部改造 Copy-on-Write，落库成功后再替换内存状态 | `test_p2_wave2b_cow.py` 7 处注入写库异常内存零撕裂 | PASS | Verified |
| **R-L07** | Low | Database | 删除 `.local`, `net_age_surprise_protocol.py`, `pool.py`, `credentials.py`, `app.py` | 删除空 `.local`；`SurpriseWheel` 锁外读库；`_WeakRLock` + `WeakValueDictionary` 自动回收锁；缩窄 `phone_lock` 窗口 | `test_p2_wave2b_{db,pruning}.py` 通过 | PASS | Verified |
| **R-M17** | Medium | Security | `app.py`, `recharge/app.py`, `access_security.py`, `templates/*`, `web/src/*`, `static/*`, `workspace_test_support.py`, `smoke_docker.py` | 双命名空间 `<meta name="workspace-csrf-token">` + `GET /api/csrf`、精确豁免 4 路由、双端含协议精确 `Origin` 校验、403 零自动重放（严守 `S-03`） | `test_p2_wave2c_csrf.py` + `p2Wave2cCsrf.test.tsx` + Docker 冒烟全通过 | PASS | Verified |
| **R-M16** | Medium | Security | `features/coupons/captcha.py`, `app.py`, `static/coupon-risk.html`, `CouponUseModal.tsx`, `CouponCaptchaFrame.tsx`, `LoginCaptchaFrame.tsx`, `static/coupons.js` | 严格静态 MIME 白名单（拒 `.svg`/`.html`）、按路由覆写 `Content-Type`、4MB 上限、SHA-256 钩子、官方 `Origin`/`Referer`、`sandbox` CSP、哈希锁隐藏 iframe 隔离 | `test_coupon_captcha.py` + `test_coupon_workflow.mjs` + `p2Wave2cM16.test.tsx` 通过 | PASS | Verified |
| **R-M18** | Medium | Security | `activity_packages.py`, `platform_manager.py`, `api/platforms.ts`, `PlatformsPage.tsx`, `static/platforms.js` | Ed25519 默认 fail-closed、CLI `--sign-key`、无条件禁止未签名包覆盖内置活动 ID、UI 可选签名与高信任边界提示 | `test_activity_plugins.py` + `test_activity_packaging.py` + `p1Wave1a.test.tsx` 通过 | PASS | Verified |
| **R-M19** | Medium | Security | `features/checkin/video.py`, `risk_runtime.py`, `MemberBenefitsV8.java`, `daily_gold/client.py`, `recharge/cmcc.py` | 直播 URL/公网 DNS/最多 3 跳 `allow_redirects=False`；`run_dfp` 白名单；Android V8 128MB 堆上限 + `terminateExecution`；2 处外呼禁重定向 | `test_p2_wave2c_ssrf.py` + `test_member_benefits_risk_runtime.py` 通过（Android 真机待验） | PASS | Verified |
| **R-L04** | Low | Security | `features/checkin/partner_logins.py`, `static/partner-logins.js` | 远端 4 接口隐藏宿主机 `data_directory`（返回 `None`）；旧页隐藏空目录区块并禁用复制 | `test_partner_logins.py` + Node VM 验证通过 | PASS | Verified |
| **R-L05** | Low | Platform | `features/coupons/{_orders,cashier_h5}.py`, `MainActivity.java`, `android_runtime.py` | 无本地记录锁单强校验目标券 `pCardNo`（默认 `cancellable=False`）；`MainActivity` 判空与 `ActivityNotFoundException` 保护；`android_runtime` 最外层 WSGI 令牌中间件 | `test_coupon_order_ownership.py` + `test_coupon_cashier_h5.py` + `test_android_runtime.py` 通过（Android 真机待验） | PASS | Verified |
| **R-M06** | Medium | Frontend | `web/src/pages/recharge/RechargePage.tsx` | `prizesSeqRef`/`inviteSeqRef`/`mutationRef`/`mountedRef` 防复活与跨号串号，`handleSaveCheckinSettings` 防连击 | `p2Wave2dA.test.tsx` 通过 | PASS | Verified |
| **R-M07** | Medium | Frontend | `web/src/pages/member-benefits/MemberBenefitsPage.tsx` | 切号清选择、资格核对三重守卫、切 SKU 失效在途请求 | `p2Wave2dA.test.tsx` 通过 | PASS | Verified |
| **R-M08** | Medium | Frontend | `web/src/shell/WorkspaceApp.tsx` | reject/resolve 驱逐 `lazyComponents` + `ChunkErrorBoundary` 可选 `onRetry` + `retryNonce` 强制重建 `React.lazy` | `p2Wave2dA.test.tsx` + `auditRegressions.test.tsx` 通过 | PASS | Verified |
| **R-M09** | Medium | Frontend | `web/src/components/AccountManagerCore.tsx` | `cancelEditRemark` 末尾调用 `flushPendingReload()` | `p2Wave2dA.test.tsx` 通过 | PASS | Verified |
| **R-M10** | Medium | Frontend | `PartnersTab.tsx`, `NetAgePage.tsx`, `CouponsPage.tsx`, `BeansTab.tsx` | 独立挂载 `mountedRef` + `activeRef` + 代数 ref + `PartnersTab` 失活主动 `cancelPartnerQr` | `p2Wave2dB.test.tsx` 4 项通过 | PASS | Verified |
| **R-M11** | Medium | Frontend | `sunday-drama.js`, `daily-gold.js`, `member-benefits.js`, `star-day.js` | 安全 JSON 解析、`Number.isFinite` 守护、外链 `/^https:\/\//i` 强校验、`star-day` 手动刷新调 `/open` | `tests/test_legacy_js_fixes.mjs` 4 项通过 | PASS | Verified |
| **R-M13** | Medium | Frontend | `web/src/api/{netAge,types}.ts` | 定义 `NetAgeSurpriseRunResponse`、`AccountPublic.created_at` 改为 `number` | `tsc --noEmit` 0 错 + `p2Wave2dA.test.tsx` 契约测试通过 | PASS | Verified |
| **R-L02** | Low | Frontend | `web/src/core/storage.ts`, `WorkspaceShell`, `NetAgePage`, `StarDayPage`, `LingxiChatPage`, `UpdateNotifier`, `CheckinPage`, `seven-day.js`, `web-checkin.js` | U8 零 `antd` `storage.ts`；补发 `net-age-counts-updated` + 500ms `focus` 去重；倒计时收敛与防连击；修复旧脚本按钮文案与防重 | `p2Wave2dB.test.tsx` + `test_legacy_js_fixes.mjs` 全通过 | PASS | Verified |
| **R-M28** | Medium | Performance | `web/vite.config.ts`, `feature-disabled.tsx`, `tokens.css`, `WorkspaceShell.tsx`, `LingxiTasksPage.tsx` | `feature-disabled` 零 `antd`（入口 2.19 KB）；`p0-sandbox` 门控；无循环分包使 `vendor-antd` 933→458.5 KB；空闲轮询退避 10s/30s/20s | `vite build` 0 告警 + `manifest.json` 审计 + `p2Wave2eM28.test.tsx` + `test_ui_assets.py` 全通过 | PASS | Verified |
| **R-M29** | Medium | Performance | `features/checkin/beans.py` | 消除 `_perform_tasks()` 重复 `TASK_LIST` 与 `_browse()` 无用 `CATALOG`，保留清空 `pending` | `test_checkin_beans.py` 精确请求序列断言通过 | PASS | Verified |
| **R-M26** | Medium | Performance | `workspace/accounts/login.py` | 单流程作用域 `_scoped_transport()` 复用 `Session`（不做全局池）并在 `initialize()` 末尾清空匿名 Cookie | `test_app_refresh.py` + 真实 `curl_cffi` 回环验证通过 | PASS | Verified |
| **R-M27** | Medium | Performance | `recharge/app.py`, `workspace/feature_runtime.py`, `app.py`, `desktop.py`, `android_runtime.py`, `platform_manager.py`, 8 常规调度器, `daily_gold`/`seven_day` | 封顶 `min(len(ids),8)`；`SharedBackgroundPool(16)` + `SharedExecutorLease` 收敛常规线程（51→16，常驻池 11→3）；抢购池与灵犀 1–1024 独立；显式导入 | `test_p2_wave2e_pools.py` + 209/209 + 274/274 通过 | PASS | Verified |
| **R-M12** | Medium | Backend | `features/{net_age,member_benefits,coupons}/_common.py` 及子模块, `mobile_rights/auth.py`, `sunday_drama/video.py`, `app.py` | 清零 85 处死导入、修复 docstring、`fetch_big_net_token`/`APP_TOKEN_PATH` 收口、3 组 `_common.py` 将 `_s()`/`_u()` 削减超 90% | `test_p2_wave2e_cleanup.py` AST 零死导入 + 19 模块冷导入 + 556/556 通过 | PASS | Verified |
| **R-M30** | Medium | Platform | `features/checkin/partner_qr.py`, `requirements*.txt`, `Dockerfile`, `.dockerignore` | `partner_qr` 切纯 Python `SvgPathFillImage`；`Pillow` 移至 `requirements-desktop.txt`；Docker 剔除 `desktop.py`/根 `package*.json`/`wheel-0.0.8/` 且完整保留 `static/` | `test_partner_qr.py` + 阻断 `PIL` 子进程 + Docker 镜像检视与 `smoke_docker.py` 通过 | PASS | Verified |
| **R-L03** | Low | QA | `web/src/test/{setup,p2AccountsAndInfo,p0AndShell,auditRegressions}.*`, `protocol.py`, `net_age_transport.py`, `api/recharge.ts`, `fix/PROJECT_AUDIT_REPORT.md` | 补 `scrollTo` stub 与 `act(...)`；保留 `impersonate='chrome150'` 仅精确过滤 `CurlCffiWarning`；移除多余 `export`；更正原报告 L291 | Vitest stderr = 0 字节；Python `-W default` 0 警告 | PASS | Verified |
| **R-M15** | Medium | QA | `web/src/test/p2CoverageGap.test.tsx`, `tests/test_audit_regressions.py` | 补齐全部 14/14 前端页面目录与 4/4 独立入口 Vitest 行为覆盖；补 4 子项流式/伪造头 ZIP 炸弹与实库 Round-2 烟测 | `p2CoverageGap.test.tsx` 10/10（0 警告）+ `test_audit_regressions.py` 12/12 通过 | PASS | Verified |

---

## 三、最终全量验收测试证据（由 Independent Verifier 独立执行）

| 验收套件 | 执行命令 | 退出码 | 实测结果 | 警告 / 质量核查 |
| --- | --- | :---: | --- | --- |
| Python 主测试集 | `.venv/bin/python -W default -m unittest discover -s tests -p 'test_*.py'` | `0` | **1,830 ran**（1,820 passed，10 platform/offline skipped，0 failed，0 errors；84.064s） | **0 警告**（0 `CurlCffiWarning`、0 `DeprecationWarning`、0 `ResourceWarning`） |
| Python 活动子测试集 | `.venv/bin/python -W default -m unittest discover -s activities -p 'test_*.py'` | `0` | **113 ran**（113 passed，0 failed，0 skipped；0.298s） | **0 警告** |
| Node 旧页/活动工作流测试 | `node --test tests/*.mjs activities/*/tests/*.mjs` | `0` | **311 ran**（311 passed，0 failed，0 skipped；1009.19ms） | **0 警告** |
| TypeScript 类型检查 | `cd web && npm run typecheck` | `0` | `tsc --noEmit` **0 errors** | 洁净 |
| 前端 Vitest 单元测试 | `cd web && npx vitest run` | `0` | **16/16 文件，87/87 用例全部通过** | **stderr = 0 字节**（0 `act(...)`、0 `scrollTo`、0 `navigation` 警告） |
| 前端 Vite 生产构建与产物审计 | `cd web && npm run build` + `manifest.json` 闭环校验 | `0` | 3,212 模块构建（4.83s）；`vendor-antd` `458.51 KB`（`134.56 KB` gz）；`feature-disabled` `2.19 KB`（零 `antd`）；`/access` 零 `antd`；`p0-sandbox` 未输出 | **0 循环分包告警、0 空包告警、0 超 500 KB 告警** |
| Docker 生产镜像构建与冒烟 | `docker build -t lingxi-workspace:final-verify . && python3 build_tools/smoke_docker.py lingxi-workspace:final-verify` | `0` | 镜像 `929 MB`，非 root `10001:10001` 两轮容器启停持久化、CSRF 校验、纯 Python Wheel/V8/SVG QR 全部通过 | 容器内确认：`PIL` 缺席、`node` 缺席、`desktop.py` 缺席、根 `package*.json` 缺席、`wheel-0.0.8/` 缺席、`static/` 与 `wheel_runtime.js` 完好 |

> **总计执行自动化测试**：**2,341 项**（**2,331 通过**，**10 项环境/离线条件跳过**，**0 失败**，**0 错误**）。
> 10 项合法跳过明细：5 项 Android `httpx` 传输测试（非 Android 环境无 `httpx`）、3 项依赖可选抓包目录 `analysis/coupons-cache` 的离线官方 JS 对比测试、1 项 Windows NTFS 真机 ACL 测试、1 项 Windows DPAPI 真机加解密测试。

---

## 四、五端平台兼容性验证状态（严格区分已实测与未验证）

| 目标平台 | 当前环境实测状态 | 已验证范围 | **未验证事项（须在对应原生平台补验）** |
| --- | :---: | --- | --- |
| **Linux**（服务端/桌面源码） | **已实机验证** | 全量 Python（1,830 + 113）、Node（311）、Vitest（87）、Vite 构建、POSIX `0700`/`0600` 含 `-wal`/`-shm` 与已有 `credentials.key` 收紧、跨分区 `EXDEV` 与只读 WAL 迁移、无 `PIL` 纯 Python SVG 二维码 | — |
| **Docker**（非 root `10001:10001`） | **已实机验证** | 生产镜像完整构建（`lingxi-workspace:final-verify`，929 MB）、`--network none --read-only --cap-drop ALL` 两轮重启持久化、`/api/csrf` 与 `X-CSRF-Token` 拦截、伪造 `Host` 插件上传拒 403、纯 Python Wheel/V8/SVG QR、无 `PIL`/`node`/`desktop.py`/`wheel-0.0.8/` 且保留 `static/` | 跨宿主机真实 bind-mount 到 Docker volume 的多卷 `EXDEV` 迁移建议在目标部署宿主机抽检 |
| **Windows**（桌面便携 `.exe`/`.zip` + 源码） | **未在 Windows 原生环境实机验证** | Linux 下通过 `ctypes` mock 验证 `SetNamedSecurityInfoW` 受保护 SDDL（`D:P` + `PROTECTED_DACL_SECURITY_INFORMATION`）、FAT32/exFAT 容错与句柄释放；跨平台验证 `desktop.py` 路由/SSE 上限 8/`signal_quit`/原子写 `write_control_file` 与 `storage.close()` | ① Windows 真机运行 `python -m unittest tests/test_file_security.py tests/test_session_recovery.py` 验证真实 NTFS `icacls` 去继承与 DPAPI；② Windows 托盘启停、双开唤醒与退出零弹窗实测；③ `requirements-desktop.txt` + `build_tools/build_windows.py` 打包及托盘图标（`Pillow`）验证 |
| **macOS**（源码运行） | **未在 macOS 原生环境实机验证** | Linux 下通过 Keychain mock 验证 `macos_keychain.crypt_credentials(..., create=False)` 在已有数据下绝不新建分裂密钥；POSIX `0700`/`0600` 权限与只读 WAL 迁移逻辑已覆盖 | macOS 真机 Keychain（`Security.framework`）加解密、删除 Keychain 项后拒新建分裂密钥实测及 `unittest` 全量运行 |
| **Android**（Chaquopy + Javet V8 + WebView APK） | **未在 Android 真机/Gradle 环境实机验证** | Linux 下通过 `LINGXI_ANDROID=1` 与 Java 桥 mock 验证 `_android_vault` 异常包装、`create=False` 透传、`_run_wheel_python` 路由、`_V8_SEMAPHORE(1)`、`AndroidMobileTokenGate` 最外层 WSGI 鉴权、无 `PIL` 淘宝二维码；静态核查 `CredentialVault.java`、`MemberBenefitsV8.java`、`MainActivity.java` 源码 | ① Android Gradle 编译与 `androidTest`（`RuntimeSmokeTest.java`）验证 `CredentialVault.java`（`key(boolean create)` / `<28` 拒绝）、`MemberBenefitsV8.java`（`V8_FLAGS.setMaxHeapSize(128)` + `nearHeapLimitCallback`）与 `MainActivity.java`（`DownloadListener` + `ActivityNotFoundException`）；② 真机 WebView 淘宝二维码、流媒体播放及前台服务启停实测 |

---

## 五、剩余风险与后续建议

1. **`R-M16` `index-private-web_a54cc0c.js` SHA-256 哈希固化（决策 C）**：当前已落实隐藏沙箱 iframe `/static/coupon-risk.html`（哈希锁 CSP）、严格 MIME/`sandbox` CSP、零本机 `Origin`/`Referer` 外泄，并预留 `RISK_SCRIPT_SHA256` 与 `LINGXI_COUPON_RISK_JS_SHA256` 校验钩子；待后续实网核对官方稳定哈希后，可将该常量固化以启用强完整性阻断。
2. **`R-M18` 官方插件验签公钥分发（决策 B）**：当前已切换默认 fail-closed（未配置公钥时默认拒绝 Web 上传未签名插件，本地开发调试需显式设置 `LINGXI_ALLOW_UNSIGNED_PACKAGES=1`）；后续发版如需支持官方签名插件在线安装，可配置 `LINGXI_PACKAGE_PUBLIC_KEY` 或内置 `workspace/package_signing_public.pem`。
3. ~~**`R-M27` 超大文件结构性拆分（决策 D）**~~（**已完成并独立核验**）：`app.py`（1,670 → 189 行，`create_app` CC 480 → 6，三端生命周期收口至 `workspace/lifecycle.py`）与 5 个超大前端 TSX 文件（`StarDayPage` 1,568 → 235 行、`AccountManagerCore` 1,480 → 168 行、`RechargePage` 1,463 → 200 行、`PlatformsPage` 1,341 → 206 行、`CouponUseModal` 1,216 → 202 行）已完成结构性拆分，且经 Independent Verifier 独立核验通过（2,347 项自动化测试、Vite 分包审计、Android staging 与 Docker Smoke 全部通过），详见 [`fix/R-M27_REFACTOR_REPORT.md`](./R-M27_REFACTOR_REPORT.md)。
4. **原生平台验证待补齐**：Windows、macOS、Android 真机及打包验证均已在第四节明确标记为未在原生环境实测，建议在各自平台发版前执行对应验证清单。
5. **本地临时验证 Docker 镜像**：验收期间本地构建了 `lingxi-workspace:smoke`、`lingxi-workspace:p0-verify`、`lingxi-workspace:final-verify`，可按需通过 `docker rmi` 清理。
