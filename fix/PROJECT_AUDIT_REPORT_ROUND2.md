# 灵犀工作台（Lingxi Workspace）二次全面审计与独立核验报告（2026-11-27）

> **审查说明**：本报告是对 [PROJECT_AUDIT_REPORT.md](./PROJECT_AUDIT_REPORT.md) 修复结果与当前代码库开展的**第二轮全面深度审计与独立核验**产物。本次审查采用「6 专项并行审计（前端 / 后端 / 数据库 / 安全 / 性能 / 代码质量）+ 2 独立验证官对抗式实证复核」两阶段模式，全程仅读源码与运行只读验证，**未修改任何业务代码**。原报告 **`S-03`** 按先前约定保持跳过，不计入漏修。

---

## 审计范围、核验基线与结论总览

- **审查范围**：全项目前端（`web/src/`、`static/`、`templates/`）、后端（`app.py`、`desktop.py`、`runtime_paths.py`、`activity_packages.py`、`workspace/`、`features/`、`recharge/`、`activities/`）、数据库与凭据加密、安全边界、Docker/桌面/Android 构建与打包配置（`Dockerfile`、`.dockerignore`、`docker-compose.yaml`、`build_tools/`、`android/`）及测试套件。
- **独立实证方式**：
  - 源码逐行复核精确行号与调用链；
  - `.venv/bin/python` 运行时复现崩溃/清库路径、全仓 AST 扫描（含 444 处 `_s()`/`_u()` 符号解析与重复方法检测）；
  - Node 实测前端 URL 归一化开放重定向；
  - 实查 `static/ui/.vite/manifest.json` 构建产物体积与 Vitest 实跑（8/8 文件、30/30 通过并复现 `act(...)` 警告）。
- **去重统计**：6 个专项 Agent 共提出 **74 条**候选发现，经 2 名独立验证官过滤误报、纠正降级与跨组去重，最终核定 **62 项已证实问题**。

### 问题分级总览（去重后共 62 项）

| 分类维度 | Critical（阻断/崩溃/RCE/清库） | High（高危漏洞/核心失效/数据风险） | Medium（边界缺陷/规范偏差/性能架构） | Low（轻微瑕疵/工程整洁） | 合计 |
| --- | :---: | :---: | :---: | :---: | :---: |
| 后端业务逻辑与并发状态机 | 3 | 6 | 6 | 1 | **16** |
| 前端组件、状态流与遗留页 JS | 1 | 5 | 6 | 1 | **13** |
| 数据库、持久化、加密与权限 | 0（交叉） | 5 | 5 | 1 | **11** |
| 安全漏洞与权限边界 | 1 | 1（另有交叉） | 4 | 2 | **8** |
| 性能、资源占用与构建打包 | 0（交叉） | 3 | 5 | 0 | **8** |
| 代码质量、契约一致性与测试 | 0 | 0 | 4 | 2 | **6** |
| **总计** | **5** | **20** | **30** | **7** | **62** |

> **原审计报告批注准确性纠偏（2 处）**：
> 1. [PROJECT_AUDIT_REPORT.md](./PROJECT_AUDIT_REPORT.md#L34)（`B-01`）与 [PROJECT_AUDIT_REPORT.md](./PROJECT_AUDIT_REPORT.md#L144)（`S-01`）批注声称已实现「Windows ACL 收紧」，经全仓源码核查**实际为零实现**（所有权限收紧均以 `if os.name != 'nt':` 跳过，详见 **`R-H16`**）。
> 2. [PROJECT_AUDIT_REPORT.md](./PROJECT_AUDIT_REPORT.md#L291)（`O-02`）批注将门控变量写作 `LINGXI_ENABLE_SANDBOX`，代码实际读取的是 `LINGXI_UI_SANDBOX`（[ui_assets.py](../workspace/ui_assets.py#L321)，详见 **`R-M28`** / **`R-L03`**）。

---

## 一、`fix/PROJECT_AUDIT_REPORT.md` 全部 37 项逐条独立核定状态

汇总：**已彻底修复 13 项** ｜ **基本修复（仅轻度残留）1 项** ｜ **部分修复 17 项** ｜ **未彻底修复 / 严重回归（含 Critical）5 项** ｜ **按约定跳过 1 项（`S-03`）**。

| 历史编号 | 原报告标题概要 | 独立核定状态 | 核查实证与关联新编号 |
| --- | --- | --- | --- |
| **B-01** | Windows 便携客户端移除 `CMCC_NODE_PATH` 与实例文件原子写 | **部分修复** | 启动崩溃与原子写已修；但桌面正常退出被 `R-C02` 牵连崩溃且弹窗误报启动失败，原批注宣称的 Windows ACL 未实现（`R-C02`、`R-H16`、`R-M24`） |
| **B-02** | 卡券 H5 网关 HTTP 200 `returnCode="401"` 误判 `409` | **已彻底修复** | [cashier_h5.py](../features/coupons/cashier_h5.py#L140-L150) 已正确抛出 `CASHIER_SESSION_EXPIRED`（401） |
| **B-03** | `CouponUseModal` 遇 `LOGIN_REQUIRED` 死循环刷接口 | **未彻底修复（Critical）** | 仅组件内加了 `reloginResumeRef`；集成路径中父组件内联回调 + 后端 401 附带 `account` 仍 100% 死循环（**`R-C03`**） |
| **B-04** | `ChunkErrorBoundary` 无限整页刷新 | **部分修复** | 已限定 chunk 错误并加 30s 冷却与降级卡片；但「重试」未驱逐 `lazyComponents` 已 rejected 缓存（`R-M08`） |
| **B-05** | 内置活动永久移除崩溃与误删共享 COC 凭据 | **已彻底修复** | [platform_manager.py](../workspace/platform_manager.py#L443-L465) 仅删可写扩展包并保护 `COC_SCOPE`（活动专属残留域归入 `R-H12`） |
| **B-06** | 主账号表 `load_error` 异常时清空历史任务与防重记录 | **未彻底修复（Critical）** | 仅 `CheckinScheduler` 生效；`StarDayScheduler` 查 `_AccountsView.__self__` 恒 `False` 清空全部 10:00 任务，其余 4 个调度器全无守卫（**`R-C05`**） |
| **B-07** | 星动日非赠送盲盒/随机权益恒传 `isRandom='0'` | **已彻底修复** | [star_day/client.py](../features/star_day/client.py#L277-L313) 与 [star_day/scheduler.py](../features/star_day/scheduler.py#L451-L478) 已独立透传 |
| **B-08** | 每月话费券 `code == 902` 未清 `actions` 标记 | **已彻底修复** | [monthly_coupon/client.py](../features/monthly_coupon/client.py#L235-L298) 与 [monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L293-L327) 已闭环 |
| **B-09** | 签到有礼 `uncertain` 官方确认未签后未解除 | **已彻底修复** | [checkin/scheduler.py](../features/checkin/scheduler.py#L580-L585) 已清除 `uncertain` 与 `submitted` |
| **B-10** | 星动日清旧 `submitted` 与 `calibrate()` 选号 | **部分修复** | `calibrate()` 选号、`-800` 退避及前景登录已修；但 `sign_key` 清理放错 `elif` 且 `signin()`/`claim()` 先于清标记调 `before_submit`（`R-H06`） |
| **B-11** | `CheckinClient._session` `yield` 移出异常捕获 | **已彻底修复** | [checkin/client.py](../features/checkin/client.py#L239-L252) 及 `taobao`/`cainiao`/`migu` 已修（`cloud`/`baidu_map` 落地页见 `R-M02`） |
| **B-12** | 灵犀对话 401/403 清空 `app_phone` 与 `session_id` | **已彻底修复** | [lingxi/client.py](../features/lingxi/client.py#L205-L227) 仅清 `auth_code`/`verified` |
| **B-13** | 周三充值超时分类、10:00 省份锁释放、去高频落盘 | **已彻底修复** | [recharge/cmcc.py](../recharge/cmcc.py#L342-L422)、[recharge/scheduler.py](../recharge/scheduler.py#L108-L335)、[recharge/accounts.py](../recharge/accounts.py) 已完整落地 |
| **B-14** | 守护线程异常保护、安卓视频播放、构建脚本与懒加载 `app` | **部分修复** | 主体与视频统一、构建脚本、懒加载均已修；但停机路径因 `R-C02` 崩溃，另有 4 处后台主循环缺 `except Exception` 兜底（`R-C02`、`R-L01`） |
| **B-15** | 前端并发状态、CSP 样式、组件交互与 `mobile_rights` 独立 Session | **部分修复** | `useRefreshQueue`、CSP、`AccountManagerCore`、`mobile_rights._clone_session`、`member-benefit-counts-updated` 已修；`MobileRightsPage` 写处理器未同步 `busyRef`（`R-H01`），`WorkspaceShell` 漏发 `net-age-counts-updated`（`R-L02`） |
| **S-01** | 数据目录/库文件权限降级 + `access_security` 明文密钥 | **部分修复** | POSIX `0700`/`0600` 与 `access_security` 加密迁移已实现；但 Windows ACL 零实现（批注虚报），POSIX `-wal`/`-shm`、既有 `credentials.key`、`recharge/*.json` 未收紧（`R-H16`） |
| **S-02** | 活动插件 ZIP 无签名执行任意代码及穿透主凭据池 | **未彻底修复（Critical）** | 已补 `Origin` 校验、二次确认、可选 Ed25519 与收缩 `staging.extensions`；但 Docker `is_local_management()` 可伪造 `Host`+`Origin` 绕过上传未签名插件（**`R-C04`**），且 Ed25519 默认关闭、同进程隔离可穿透（`R-M18`） |
| **S-03** | 默认全网卡监听下首次设密抢注、DNS Rebinding 与全局冷却 DoS | **按约定跳过** | 核实相关代码保持原样未动，按用户明确要求暂不修复 |
| **S-04** | `/access?next=...` 协议相对路径开放重定向 | **已彻底修复** | `/access`（[access.tsx](../web/src/entries/access.tsx#L15-L33)、[access.js](../static/access.js#L7-L16)）已彻底修复；但发现 `/accounts?return=` 存在同类点段归一化漏洞（`R-H03`） |
| **S-05** | 活动 ZIP 解压未限算法导致 ZIP 炸弹 OOM | **已彻底修复** | [activity_packages.py](../activity_packages.py#L126-L173) 限制压缩算法、拒绝符号链接/路径穿越并按 64 KB 流式限额 48 MB |
| **S-06** | Android WebView 未校验端口与全局允许明文 HTTP | **基本修复** | `shouldOverrideUrlLoading` 协议+主机+端口校验、`network_security_config.xml` 与 `cryptography==50.0.0` 已落地；仅剩 `DownloadListener` 与 `android_runtime.py` 中间件顺序轻度残留（`R-L05`） |
| **S-07** | 签到直播 `ffmpeg` 与会员 `run_dfp` SSRF 风险 | **部分修复** | 已加 `https`+域名后缀、`-protocol_whitelist` 与默认桥禁重定向；残留媒体 URL 缺端口/控制字符校验与 302 跟随、`run_dfp` 任意 `server`、2 处外呼缺 `allow_redirects=False`（`R-M19`） |
| **S-08** | 卡券锁单跨账号 `hint` 与误取消非本平台订单 | **部分修复** | `login_id` 过滤与 `expected_amount` 透传已补；但引入折扣/满减券以实付比对面额误拒 `409` 回归（`R-M01`），无本地记录回退未比对目标 `coupon_id`（`R-L05`） |
| **S-09** | 活动移除缺本机校验、外链未过滤与构建密钥放源码树 | **部分修复** | `delete_platform` 本机校验受 Docker `Host` 绕过影响（`R-C04`）；旧页 `static/member-benefits.js` 漏校 `https:`（`R-M11`）；Android Keystore 已迁出但 Windows 缺 ACL（`R-H16`） |
| **C-01** | 微信渠道签到独立运行 | **部分修复** | 独立号码池、独立缓存、`busy_login=False`、`forget=no-op` 已实现；残留删活动未清 `wechat-checkin-accounts` 且错传 scope（`R-H12`）、兼容共享 ID 既被误删又报 404 且 `login_required` 共享账号无法作参考号（`R-M25`）、初始化未捕存储异常（`R-H13`） |
| **C-02** | 星动日 2h 复用、独立短信、`-800` 止损与已完成跳过 | **已彻底修复** | [star_day/auth.py](../features/star_day/auth.py#L128-L155)、[star_day/scheduler.py](../features/star_day/scheduler.py#L164-L639)、[flash.py](../features/checkin/flash.py#L214) 核实均合规 |
| **C-03** | 支付/滑块/验证码会话与后台维护隔离 | **部分修复** | 卡券滑块、新青年保留、会员 `busy_login`、网龄加锁、账单恢复、每月券复用已修；遗漏 `mobile_rights` 接入 `app_verification_busy`/`maintain_login`（`R-H07`） |
| **C-04** | 刷新中收到的登录完成通知接续补刷 | **部分修复** | 大部分模块已补齐；但 `monthly_coupon` 传 `manual=False` 被 `next_run_at` 拦截（`R-H08`）、`AccountManagerCore.cancelEditRemark` 漏补刷（`R-M09`）、`daily_gold` 关闭自动跳过 `restored`（`R-L01`） |
| **C-05** | 资格日上限、不自动发短信、清 ADB 死代码与 `.cache` | **已彻底修复** | 全部前后端约束、`usb_bridge.py` 删除与缓存外迁已核实（仅根目录残余无凭据空目录 `.local`，见 `R-L07`） |
| **L-01** | 移除卡券路由外层 `phone_lock` 及锁外单飞 | **已彻底修复** | [app.py](../app.py#L441-L522)、[notices.py](../features/coupons/notices.py)、[device.py](../features/coupons/device.py)、[teams.py](../features/checkin/teams.py) 均已锁外 HTTP + 单飞合并 |
| **L-02** | 会话/线程/字典/SQLite 动态键泄漏 | **未彻底修复（Critical）** | 临时会话 LRU、120s 隧道超时、`WeakKeyDictionary` 等已修；但引入 `ContinuousCheckin.shutdown` 属性遮蔽致停机必崩与线程池泄漏（**`R-C02`**），另 8 域动态键残留（`R-H12`）、多域历史无界增长（`R-M23`）、锁字典未清理（`R-L07`） |
| **L-03** | 账号退登清理不完整与原始 Cookie 落盘 | **未彻底修复（Critical）** | `NetAge._sanitize_exchange` 漏 `@staticmethod` 致生产必崩且未脱敏 `cookies[*].value`/`coc-aurora`（**`R-C01`**）；8 个持久化域退登残留（`R-H12`）；`chat_states`/TOCTOU/重复方法残留（`R-M05`） |
| **L-04** | 平台兼容、时间边界与前端细节 Bug | **部分修复** | 后端大部已修，但存储层 TOCTOU/漏捕异常与 11+ 模块启动崩溃（`R-H13`）；前端残留 `recharge.ts` 403 CSRF 卡死（`R-H04`）、`MemberBenefitsPage` 串号（`R-M07`）与 4 处卸载泄漏（`R-M10`） |
| **O-01** | 清理 Node.js 运行时与桌面版 OpenCV 瘦身镜像 | **部分修复** | 运行期 Node.js、`net_age_wheel` 与完整版 OpenCV 已清理；但 `smoke_docker.py` 仍调用 `node` 100% 失败（`R-H18`），镜像仍有 `Pillow`/`desktop.py`/旧静态/WASM 可瘦身（`R-M30`） |
| **O-02** | 前端 Vite `manualChunks` 拆分与沙箱门控 | **部分修复** | `account-bridge` 降至 2.00 KB、`/access` 零 `antd`、`/_ui/p0-sandbox` 默认 404 已门控；但 `vendor-antd` 仍 933.01 KB 且拖累 `feature-disabled`，`p0-sandbox` 产物仍输出生产目录且变量名文档笔误（`R-M28`） |
| **O-03** | 消除后台空转轮询、重复 V8 与冗余上游请求 | **部分修复** | `recharge` 降频、`const_id` 落盘、桌面纯 Python Wheel、减少 `prizeList`、`gateway.py` 缓存已修；遗漏 `daily_gold` 10Hz 空转（`R-H20`）、`member_benefits` 缺 V8 信号量与 Android WASM（`R-H15`）、`const_id` 缺失效刷新与无号碰撞（`R-M22`）、`beans.py` 重复请求（`R-M29`） |
| **O-04** | 收敛线程池与拆分超大单文件 | **部分修复** | 全调度器已切 `feature_runtime.ThreadPoolExecutor`、视频已统一、444 处 `_s()`/`_u()` 零缺符号；仍保留 11 个独立池且 `recharge/app.py:411` 无上限（`R-M27`），拆分遗留循环导入、docstring 损坏、35+ 死导入与未收全 `getBigNetToken`（`R-M12`） |

---

## 二、Critical 阻断级问题清单（5 项）

### [ ] R-C01 [Critical] `NetAge._sanitize_exchange` 漏写 `@staticmethod` 致网龄提交/探测 100% `TypeError` 崩溃，且仍泄露 `cookies[*].value` 与 `coc-aurora`
- **领域 / 历史关联**：后端 · 安全 · 代码质量 ｜ **`L-03` 严重回归**
- **位置**：[service.py](../features/net_age/service.py#L288-L303)、[service.py](../features/net_age/service.py#L663)、[service.py](../features/net_age/service.py#L691)、[service.py](../features/net_age/service.py#L748)、[service.py](../features/net_age/service.py#L815)、[coc_client.py](../activities/coc_client.py#L154-L160)、[coc_client.py](../activities/coc_client.py#L324-L327)、[coc_client.py](../activities/coc_client.py#L374-L378)、[test_net_age.py](../tests/test_net_age.py#L23)
- **独立实证**：Python 运行时复现 `NetAge(...)._sanitize_exchange({'cookie': 'secret'})` 必抛 `TypeError: NetAge._sanitize_exchange() takes 1 positional argument but 2 were given`。因调用位于 `probe_flow()`（L691）和 `_submit()`（L815）的 `finally:` 块且生产环境 `storage` 非空，所有真实网龄兑换提交后必定崩溃，直接覆盖正常返回并跳过 L817–L830 订单状态回查；此外即使静态调用，仍原样保留 `claim.cookies[*].value`（含原始 `User-Token`）与 `headers['coc-aurora']`。既有单测因 `storage=None` 绕过了该分支。
- **修复方案**：为 `_sanitize_exchange` 补 `@staticmethod`（或提为模块函数）；对含 `name`/`value` 结构的 cookie 列表项脱敏 `value`（仅保留名称/长度），将 `coc-aurora`、`coc-meteor`、`accesstoken`、`smscode`、`risktoken` 加入敏感键集；补充 `storage` 非空的真实持久化回归测试。

### [ ] R-C02 [Critical] `ContinuousCheckin.__init__` 属性 `self.shutdown` 遮蔽 `shutdown()` 方法，致全部形态停机必抛 `TypeError` 并泄漏线程池
- **领域 / 历史关联**：后端 · 性能 · 桌面/安卓生命周期 ｜ **`L-02` / `B-14` 严重回归（波及 `B-01`）**
- **位置**：[recharge/checkin.py](../recharge/checkin.py#L91)、[recharge/checkin.py](../recharge/checkin.py#L106-L107)、[recharge/checkin.py](../recharge/checkin.py#L218-L219)、[recharge/scheduler.py](../recharge/scheduler.py#L173-L174)、[app.py](../app.py#L1563-L1564)、[desktop.py](../desktop.py#L167-L179)、[android_runtime.py](../workspace/clients/android_runtime.py#L41)、[beans.py](../features/checkin/beans.py#L298-L299)、[star_day/scheduler.py](../features/star_day/scheduler.py#L769-L773)
- **独立实证**：`recharge/checkin.py:91` `self.shutdown = shutdown`（`Event`/`None`）覆盖了 L106 `def shutdown(self)`。Python 实测 `ContinuousCheckin(..., shutdown=Event()).shutdown()` 100% 抛 `TypeError: 'Event' object is not callable`。每次服务端/桌面端/安卓端退出执行 `ClaimScheduler.stop()` → `self.daily.shutdown()` 均直接崩溃，跳过 `server.close()`、`control_file.unlink()`、`lock.close()`，泄漏 4 线程 `wed-checkin` 池，并触发 `desktop.py:175-179` 正常退出时误弹「客户端启动失败」错误框。同时核实 `CheckinBeans.shutdown()` 全库 0 调用，`StarDayScheduler.shutdown()` 未关闭 `sessions.clients` / `sms.pending`。
- **修复方案**：将 `recharge/checkin.py:91,218-219` 属性改名为 `self._shutdown_event`；停机流程补充调用 `checkin_beans.shutdown()`；`StarDayScheduler.shutdown()` 遍历关闭缓存 `Session`；补充完整启停回归测试。

### [ ] R-C03 [Critical] `CouponsPage` 内联回调 + 后端 401 附带 `account` 导致 `CouponUseModal` 遇 `LOGIN_REQUIRED` 仍在生产复现无限死循环
- **领域 / 历史关联**：前端 · 前后端联动 ｜ **`B-03` 生产集成路径未彻底修复**
- **位置**：[CouponsPage.tsx](../web/src/pages/coupons/CouponsPage.tsx#L133-L151)、[CouponsPage.tsx](../web/src/pages/coupons/CouponsPage.tsx#L958-L982)、[CouponUseModal.tsx](../web/src/pages/coupons/CouponUseModal.tsx#L255-L550)、[app.py](../app.py#L377-L386)、[auditRegressions.test.tsx](../web/src/test/auditRegressions.test.tsx#L31-L77)
- **独立实证**：`app.py:377-386` 对带 `login_id` 的 `CouponError`（含 401）必然附带 `result['account']` → `CouponUseModal:482` 调用 `onApplyAccount` → `CouponsPage:136` `setAccounts(prev => prev.map(...))` 恒建新数组引用触发父组件重渲染 → L962–L981 重建 5 个内联箭头函数 → `CouponUseModal` 4 个 `useCallback` 重建 → L505–L550 主 `useEffect` 重跑、自增 `generationRef`、清 `reloginResume(null)` 并再次发起 `/api/coupons/use/prepare` 死循环；且父级任何提醒/订单状态更新也会重跑 L505 中断支付与短信输入。既有单测因孤立挂载且 401 mock 缺 `account` 字段而漏测。
- **修复方案**：在 `CouponUseModal` 内用 `callbacksRef` 收口全部 5 个外部回调 Props（不进入 `useCallback`/`useEffect` 依赖），初始化 `useEffect` 仅依赖 `[mode]`；`CouponsPage` 同步 `useCallback` 稳定回调；补充父子联动的 401 + `account` 集成回归测试。

### [ ] R-C04 [Critical] Docker 环境下 `is_local_management()` 信任可伪造 `Host` 头与 `peer.is_private`，导致已认证远端/局域网请求上传未签名 Python ZIP 插件实现 RCE
- **领域 / 历史关联**：安全 ｜ **`S-02` / `S-09` 高危绕过**
- **位置**：[platform_manager.py](../workspace/platform_manager.py#L238-L260)、[platform_manager.py](../workspace/platform_manager.py#L272-L295)、[app.py](../app.py#L268-L273)、[activity_packages.py](../activity_packages.py#L110-L112)、[docker-compose.yaml](../docker-compose.yaml#L14)
- **独立实证**：容器环境下 `is_local_management()`（L241–L249）仅凭可控 `Host` 头（`classify_access_host(request.host)` 返回 `local_name=True`）+ `peer.is_private`（Docker 桥接/SNAT 下恒成立）即放行本机管理。已通过访问密码的远端或局域网客户端只需伪造 `Host: 127.0.0.1:5500` 与 `Origin: http://127.0.0.1:5500`，即可同步绕过 `app.py:272` 与 `can_manage_packages()`，叠加默认不验签上传任意未签名 Python ZIP 插件（下次启动执行任意代码）或删除/导出活动。
- **修复方案**：移除 Docker 下信任 `Host` 头与 `peer.is_private` 提权的分支；容器部署默认禁用 Web 端插件上传/删除（改由宿主机挂载或 CLI 管理），或要求显式独立本机管理开关 + 强制 Ed25519 公钥验签。

### [ ] R-C05 [Critical] 主账号表 `unified.load_error` 异常时，`StarDayScheduler` 等 5 个活跃调度器仍清空持久化任务与历史记录
- **领域 / 历史关联**：后端 · 数据库 ｜ **`B-06` 部分失效**
- **位置**：[star_day/scheduler.py](../features/star_day/scheduler.py#L43)、[star_day/scheduler.py](../features/star_day/scheduler.py#L640-L663)、[app.py](../app.py#L1177)、[app.py](../app.py#L1441)、[app.py](../app.py#L1476)、[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py#L57-L67)、[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py#L353-L357)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L508-L511)、[recharge/scheduler.py](../recharge/scheduler.py#L62-L81)、[recharge/checkin.py](../recharge/checkin.py#L109-L114)（另 [checkin_common/scheduler.py](../activities/checkin_common/scheduler.py#L49) 存在潜在错配）
- **独立实证**：`app.py:1441` 传给 `StarDayScheduler` 的 `_AccountsView` 实例无 `__self__`，实测 `star_day/scheduler.py:43` 的 `getattr(getattr(..., '__self__', None), 'load_error', '')` 恒为 `False`，首次 `tick()`（L647–L663）命中 `elif not selected: changed['jobs'].pop(job_id)` 清空全部非立即 10:00 定时任务。同时 `app.py:1177,1476` 传入裸 `unified.public`，`DailyGoldScheduler`（`__init__` + `tick`）、`SevenDayScheduler.tick`、`ClaimScheduler._sync_automatic` 与 `ContinuousCheckin.snapshots` 均无 `load_error` 守卫，实测直接清空持久化记录与任务。
- **修复方案**：统一提取 `accounts_load_error(accounts)`（同时检查 `getattr(accounts, 'load_error', '')` 与 `getattr(getattr(accounts, '__self__', None), 'load_error', '')`），并以 `_AccountsView(unified.public)` 统一包装 `PlatformManager` 与 `recharge` 的 `accounts`；在全部调度器的 `__init__`/`tick()`/`_sync_automatic()`/`snapshots()` 裁剪前统一检查 `load_error`。

---

## 三、High 高危问题清单（20 项）

### [ ] R-H01 [High] `MobileRightsPage` 4 个写处理器调裸 `setBusy` 未同步 `busyRef`，领取权益/AI 豆后置刷新 100% 跳过
- **领域 / 历史关联**：前端 ｜ **`B-15` 未彻底修复**
- **位置**：[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L107-L123)、[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L155)、[MobileRightsPage.tsx](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L302-L473)
- **独立实证**：`busyRef.current = busy` 仅在 render 期更新，`handleClaimRights`（L336–L337）与 `handleClaimPoints`（L457–L460）等 4 个写处理器调裸 `setBusy(... '')` 后同步 `await queryKind(...)`，此时 `busyRef.current[kind]` 仍为 `'claim'`，被 L155 守卫 100% 拦截，导致权益列表不刷新、AI 豆余额被清空后永久显示 `—`；渲染前连击也可绕过防重守卫。
- **修复方案**：封装 `updateBusy(kind, value)` 同步写入 `busyRef.current` 与 `setBusy`，4 个写处理器入口统一改判 `busyRef.current[kind]`。

### [ ] R-H02 [High] `PlatformsPage` 4 个管理写操作 `finally` 中 `refreshPlatforms()` 因 `featuresWorkingRef` 滞后 100% 跳过
- **领域**：前端
- **位置**：[PlatformsPage.tsx](../web/src/pages/platforms/PlatformsPage.tsx#L159-L166)、[PlatformsPage.tsx](../web/src/pages/platforms/PlatformsPage.tsx#L293-L378)
- **独立实证**：`handleSaveOrder`、`handleToggleFeature`、`handleImportPackage`、`handleConfirmDelete` 均在 `finally` 同步执行 `setFeaturesWorking(false); await refreshPlatforms();`，此时 `featuresWorkingRef.current` 仍为 `true`，被 L163 守卫 100% 拦截。
- **修复方案**：封装 `setFeaturesWorkingSync(v)` 同步更新 `featuresWorkingRef.current = v` 与 `setFeaturesWorking(v)`，入口守卫改查 `featuresWorkingRef.current`。

### [ ] R-H03 [High] `/accounts?return=...` 存在点段/协议相对路径开放重定向漏洞
- **领域 / 历史关联**：前端 · 安全 ｜ **`S-04` 同类页面遗漏**
- **位置**：[AccountsPage.tsx](../web/src/pages/accounts/AccountsPage.tsx#L5-L16)、[AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx#L793-L797)
- **独立实证**：Node 实测 `parseSafeReturnUrl('/a/..//example.com')` 返回 `'//example.com'`，`parseSafeReturnUrl('/\\127.0.0.1:5500//evil.com/phish')` 返回 `'//evil.com/phish'`，绑定至 `<Button href={returnUrl}>返回原页面</Button>` 点击即跳往外部恶意站点。（注：单纯 `'/\\example.com'` 已被 `origin` 校验拦截。）
- **修复方案**：复用 [access.tsx](../web/src/entries/access.tsx#L15-L33) 的严格站内路径校验，拒绝 `raw.startsWith('/\\')`、控制字符与归一化后 `parsed.pathname.startsWith('//')`。

### [ ] R-H04 [High] `recharge.ts` 非幂等写请求遇 `403 CSRF_REJECTED` 未清过期令牌缓存，后续点击永久 403
- **领域 / 历史关联**：前端 ｜ **`L-04` 遗漏**
- **位置**：[recharge.ts](../web/src/api/recharge.ts#L105-L114)、[recharge.ts](../web/src/api/recharge.ts#L189-L211)、[recharge.ts](../web/src/api/recharge.ts#L244-L275)
- **独立实证**：`runRechargeNow`、`cancelRechargeSchedules`、`runRechargeCheckin(..., true)`、`saveRechargeCheckinSettings` 未开启 `retryCsrfOnIdempotent`，收到 `403 CSRF_REJECTED` 时 L200–L211 既不清空 `cachedCsrfToken` 也不清 `<meta name="csrf-token">`，后续点击永远携带失效令牌直至整页刷新。
- **修复方案**：凡收到 `403 && payload.code === 'CSRF_REJECTED'`，无论是否自动重放均立即清零 `cachedCsrfToken` 与 meta 并异步触发 `void refreshCsrfToken(base)`（仍不自动重放写请求）。

### [ ] R-H05 [High] `LingxiTasksPage` 2 秒轮询导致 `BatchAdjustModal` 用户输入每 2 秒被强制清屏
- **领域**：前端
- **位置**：[LingxiTasksPage.tsx](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx#L155-L157)、[LingxiTasksPage.tsx](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx#L220-L223)、[TaskModals.tsx](../web/src/pages/lingxi-tasks/TaskModals.tsx#L402-L418)
- **独立实证**：2 秒轮询更新 `tasks` → `selectedTasks` `useMemo` 每次生成新数组 → `TaskModals:402-418` 的 `useEffect([open, tasks])` 每 2 秒重置 `enableContent`/`content` 等表单状态。
- **修复方案**：仅在 `open` 由 `false` 变为 `true`（或所选任务 ID 稳定 key 变化）时初始化一次弹窗表单。

### [ ] R-H06 [High] 星动日清理旧 `sign_key` 错放入 `month_claimed is True` 后的 `elif`，且 `client.signin()`/`claim()` 先于清标记调 `before_submit`
- **领域 / 历史关联**：后端 ｜ **`B-10` 未彻底修复**
- **位置**：[star_day/scheduler.py](../features/star_day/scheduler.py#L405-L423)、[star_day/scheduler.py](../features/star_day/scheduler.py#L524-L535)、[star_day/client.py](../features/star_day/client.py#L264-L296)
- **独立实证**：`scheduler.py:524-535` 清除 `sign_key` 位于 `if result.get('month_claimed') is True ...` 后的 `elif`，本月已领权益的账号永远进不了该分支，当日签到超时后锁死全天；同时 `client.signin()`/`claim()` 在调度器清标记前调用 `before_submit`（L270、L294），导致首次重试直接被旧 `submitted` 拦截为 `unknown`。
- **修复方案**：将 `sign_key` 与 `benefit_key` 清理拆为独立 `if`；在 `client.signin()`/`claim()` 中 `_inspect` 确认未完成时先通过 `clear_submit` 回调清旧未确认标记再调 `before_submit`。

### [ ] R-H07 [High] `mobile_rights` 写/验证忙态未接入 `app_verification_busy` 与 `maintain_login`（含关键防自锁纠偏）
- **领域 / 历史关联**：后端 · `AGENTS.md` 合规 ｜ **`C-03` 未彻底修复**
- **位置**：[app.py](../app.py#L124-L132)、[app.py](../app.py#L794)、[app.py](../app.py#L857)、[app.py](../app.py#L1220-L1244)、[app.py](../app.py#L1455)、[mobile_rights/__init__.py](../features/mobile_rights/__init__.py#L92-L102)、[mobile_rights/__init__.py](../features/mobile_rights/__init__.py#L144-L147)
- **独立实证**：仅退登检查了 `mobile_rights.busy_login`，`maintain_login`、`refresh_app_credentials`、`recover_activity_identity` 与重登均未隔离新青年短信/权益领取。
- **修复方案（防自锁关键警示）**：`MobileRightsManager._context()`（L92）先将 `login_id` 加入 `self.pending`（令 `busy_login` 为 `True`），随后 L102 回调 `app.py:1450` `recover_activity_identity()`。**切勿**直接将 `mobile_rights.busy_login` 加入 `app_verification_busy()`，否则建连按需恢复将在 `app.py:1455` 自锁！应拆分 `verification_busy(login_id)`（仅检查 `context.writing or context.youth._selected is not None`，**不含 `self.pending`**）接入 `app_verification_busy()`；`maintain_login` 与退登同时检查 `mobile_rights.busy_login(login_id)`。

### [ ] R-H08 [High] `MonthlyCouponScheduler._perform()` `finally` 在 `_commit` 后才释放 `running`/`executing`，且补刷传 `manual=False` 被 `next_run_at` 拦截
- **领域 / 历史关联**：后端 ｜ **`C-04` 未彻底修复 + 永久锁死**
- **位置**：[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L192-L212)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L332-L352)
- **独立实证**：L334 直接下标 `self.data['accounts'][login_id]`、L341 先 `_commit(changed)` 再在 L342–L343 `discard`，落盘异常即永久锁死账号；执行失败设 `next_run_at` 后，L352 以 `manual=False` 补刷被 L200–L204 直接返回 `False` 丢弃。
- **修复方案**：`finally` 内以独立 `try...finally` 保证 `running.discard`/`executing.discard` 无条件执行；L352 改传 `manual=True`（或对 `execute=False` 放行 `next_run_at` 限制）。

### [ ] R-H09 [High] `recharge` 子应用退登接口遇到星动日/每月券/签到忙碌时返回未捕获 HTTP 500
- **领域**：后端
- **位置**：[app.py](../app.py#L1096-L1112)、[recharge/app.py](../recharge/app.py#L127-L129)、[recharge/app.py](../recharge/app.py#L377-L389)
- **独立实证**：`forget_locked_app_login` 在 L1106/L1108/L1110 抛 `StarDayError`/`MonthlyTaskError`/`CheckinTaskError`，但独立挂载的 `recharge/app.py` 仅注册 `@app.errorhandler(ActivityError)`，致 `POST /recharge/api/logout` 直接返回 HTTP 500。
- **修复方案**：将 `app.py:1106,1108,1110` 统一改为 `raise ActivityError(..., 'ACCOUNT_BUSY', 409)` 并统一转换子模块 `forget()` 的忙碌异常。

### [ ] R-H10 [High] `WebCheckinScheduler._perform` 与 `SevenDayScheduler._work` 在 `_commit` 后才释放 `running`，且 `SevenDayScheduler.tick` 调 `forget()` 未判 `busy_login`
- **领域**：后端并发
- **位置**：[checkin_common/scheduler.py](../activities/checkin_common/scheduler.py#L250-L265)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L119-L132)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L415-L426)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L510-L511)（附同类模式：[star_day/scheduler.py](../features/star_day/scheduler.py#L549-L550)）
- **独立实证**：两处均在 `_commit` 后才 `running.discard`，且 `SevenDayScheduler.forget()`/`tick:511` 未检查 `busy_login`，并发删号可触发 L419 `KeyError` 跳过释放导致账号永久锁死。
- **修复方案**：将 `running.discard(login_id)` 放入最内层 `finally` 无条件释放；`SevenDayScheduler.forget` 与 `tick:510-511` 增加 `not self.busy_login(login_id)` 守卫（`star_day:549-550` 同步调序）。

### [ ] R-H11 [High] macOS / Android 缺失主密钥时静默新建密钥导致库分裂加密，且 Android 解密缺长度校验与异常包装
- **领域 / 历史关联**：数据库 · 安全 ｜ **`S-01` / `L-04` 延伸**
- **位置**：[macos_keychain.py](../workspace/accounts/macos_keychain.py#L122-L131)、[CredentialVault.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/CredentialVault.java#L14-L37)、[storage.py](../workspace/accounts/storage.py#L22-L32)、[storage.py](../workspace/accounts/storage.py#L82-L94)、[credential_protection.py](../workspace/accounts/credential_protection.py#L45-L49)
- **独立实证**：`has_data` 防新建密钥仅覆盖非 Android Linux；macOS Keychain 丢失后任意写操作静默新建密钥致库分裂加密；Android `decrypt()` 调 `key()` 静默建新别名且未校验 `encrypted.length >= 28`；Python 调 Java Vault 未捕获异常转 `LoginStorageError`。
- **修复方案**：将 `create=not has_data` 扩至 macOS/Android；`CredentialVault` 拆分 `key(boolean create)` 并校验长度 `>= 28`；`storage.py`/`credential_protection.py` 捕获 Java 异常转 `LoginStorageError`。

### [ ] R-H12 [High] 账号退出或永久删除活动后 8 个持久化数据域仍残留孤儿记录
- **领域 / 历史关联**：数据库 · 后端 ｜ **`L-02` / `L-03` / `C-01` 残留**
- **位置**：[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L429-L436)、[partner_logins.py](../features/checkin/partner_logins.py#L21)、[partner_logins.py](../features/checkin/partner_logins.py#L279-L294)、[migu.py](../features/checkin/migu.py#L164-L169)、[net_age/service.py](../features/net_age/service.py#L249-L280)、[net_age_surprise_protocol.py](../activities/net_age_surprise_protocol.py#L108-L180)、[coupons/use.py](../features/coupons/use.py#L253-L271)、[recharge_device.py](../features/coupons/recharge_device.py#L208-L227)、[member_benefits/service.py](../features/member_benefits/service.py#L334-L361)、[member_benefits/protocol.py](../features/member_benefits/protocol.py#L31-L127)、[recharge/cmcc.py](../recharge/cmcc.py#L28-L29)、[app.py](../app.py#L1130-L1135)、[platform_manager.py](../workspace/platform_manager.py#L443-L449)、[wechat_checkin/plugin.py](../activities/wechat_checkin/plugin.py#L13-L180)、[sunday_drama/visits.py](../activities/sunday_drama/visits.py#L13-L146)
- **独立实证**：逐一核实 8 处退登或删活动后未清理的持久化残留：`monthly_coupon_data` 条目、`partner-login-profiles`、`checkin-migu-device:*`、`net-age-surprise-wheel-*`、`coupon_use_data` + 非默认 `coupon-recharge-device:<app_id>`、`member-campus-dfp-state`、`wednesday-recharge-{const-id,dfp-state}` + `wed-checkin`/无主 `activity_accounts`、删 `wechat-checkin` 遗留 `wechat-checkin-accounts` 且错传 `scope='wechat-checkin'`、删 `sunday-drama` 遗留 `global-tone:privileges`。
- **修复方案**：`storage.py` 新增按前缀删 `activity_state` 的接口；补齐各模块 `forget(login_id)` 清理；活动插件声明专属持久化键/scope 在 `PlatformManager.delete()` 一并清理。

### [ ] R-H13 [High] `storage.py` 权限收紧 TOCTOU 与约 26 个方法漏捕异常，叠加 11+ 模块 `__init__` 未捕 `LoginStorageError` 致启动崩溃
- **领域 / 历史关联**：数据库 · 后端 ｜ **`L-04` 部分修复**
- **位置**：[storage.py](../workspace/accounts/storage.py#L17-L19)、[storage.py](../workspace/accounts/storage.py#L100-L412)、[access_security.py](../workspace/access_security.py#L34)、[feature_control.py](../workspace/feature_control.py#L27-L31)、[platform_manager.py](../workspace/platform_manager.py#L58)、[wechat_checkin/plugin.py](../activities/wechat_checkin/plugin.py#L55)、[coupons/use.py](../features/coupons/use.py#L163)、[member_benefits/service.py](../features/member_benefits/service.py#L273-L283)、[net_age/service.py](../features/net_age/service.py#L184-L187)、[recharge/checkin.py](../recharge/checkin.py#L95)、[sunday_drama/scheduler.py](../activities/sunday_drama/scheduler.py#L46)、[partner_logins.py](../features/checkin/partner_logins.py#L75)、[notices.py](../features/coupons/notices.py#L43)
- **独立实证**：`_tighten_permissions` 先 `exists()` 后 `chmod()` 对 `-wal`/`-shm` 存在 TOCTOU `FileNotFoundError`；`storage.py` 约 26 个方法漏捕 `OSError`/`TypeError` 且在 `try` 外调用 `protect(json.dumps(...))`；11+ 模块 `__init__` 未捕获 `LoginStorageError`，任一异常直接击穿 `create_app()` 启动。
- **修复方案**：`_tighten_permissions` 忽略 `FileNotFoundError` 并将其余 `OSError` 转为 `LoginStorageError`；`storage.py` 全方法统一捕获 `(sqlite3.Error, OSError, ValueError, TypeError, UnicodeError)` 并保护序列化/加密；启动期模块统一降级只读保护态。

### [ ] R-H14 [High] `CredentialCache.forget()` 无 `_key_lock` / 代际号致并发回写已退登凭据，`CouponNotices.get()` 绕锁直写存储与缓存
- **领域**：数据库 · 后端并发
- **位置**：[credentials.py](../workspace/accounts/credentials.py#L91-L149)、[credentials.py](../workspace/accounts/credentials.py#L197-L203)、[notices.py](../features/coupons/notices.py#L95-L101)
- **独立实证**：`CredentialCache.forget()` 仅持 `self.lock` 未持 `_key_lock` 且无代际号，与在途 `connect()` 并发可将已退登凭据重新落盘回内存；`CouponNotices.get()`（L98–L101）绕过 `_key_lock` 直写 `storage.save_credentials` 与 `cache.entries`。
- **修复方案**：`CredentialCache` 按 `(scope, login_id)` / `login_id` 增 `forget_generation` 并在落盘前校验；新增受 `_key_lock` 保护的 `clone_scope()` 替代 `notices.py` 直写。

### [ ] R-H15 [High] `member_benefits/protocol.py` 无锁读写 `member-campus-dfp-state` 致并发丢更新，`run_dfp()` 缺全局 V8 并发信号量且 Android 仍走 WASM
- **领域 / 历史关联**：数据库 · 性能 ｜ **`O-03` 残留**
- **位置**：[member_benefits/protocol.py](../features/member_benefits/protocol.py#L100-L127)、[risk_runtime.py](../features/member_benefits/risk_runtime.py#L484)、[risk_runtime.py](../features/member_benefits/risk_runtime.py#L600-L706)、[recharge/cmcc.py](../recharge/cmcc.py#L30)
- **独立实证**：`protocol.py:100` 在慢 V8/HTTP 前读 `member-campus-dfp-state`，L127 无 `storage.lock` 直接覆盖回写致并发丢更新；`_DFP_SEMAPHORE=Semaphore(2)` 仅在 `recharge/cmcc.py:30`，`member_benefits` 直接调 `run_dfp()` 无并发上限可叠加多个 ~256 MB V8 Isolate；`risk_runtime.py:484` Android 仍走 WASM。
- **修复方案**：`protocol.py:108-109,126-127` 写回前在 `with self.storage.lock:` 内重读合并（切勿跨慢速 V8/HTTP 持锁）；将 `_DFP_SEMAPHORE` 提升至 `risk_runtime.py` 统一管控全部 `run_dfp()`；评估 Android 统一 `_run_wheel_python`。

### [ ] R-H16 [High] Windows ACL 实际为零实现（原报告批注虚报），且 POSIX `-wal`/`-shm`、既有 `credentials.key` 及 `recharge/*.json` 未收紧 `0600`
- **领域 / 历史关联**：安全 · 数据库 ｜ **`S-01` / `S-09` 部分修复（原报告批注失实）**
- **位置**：[storage.py](../workspace/accounts/storage.py#L17-L19)、[storage.py](../workspace/accounts/storage.py#L100-L105)、[credential_protection.py](../workspace/accounts/credential_protection.py#L22-L31)、[desktop.py](../desktop.py#L29-L68)、[data_directory.py](../workspace/data_directory.py#L49-L119)、[runtime_paths.py](../runtime_paths.py#L19-L20)、[recharge/accounts.py](../recharge/accounts.py#L14-L23)、[build_android.py](../build_tools/build_android.py#L70-L97)
- **独立实证**：全仓权限收紧均以 `if os.name != 'nt':` 跳过，Windows DACL 实际为零实现（自定义目录/多用户下 `desktop-instance.json` 明文 Bearer Token、库文件与 Android keystore/密码文件继承父目录宽松权限）；POSIX 下既有 `credentials.key` 未强制重设 `0600`、`recharge/*.json` 按默认 umask 创建、SQLite `-wal`/`-shm` 写窗口未收紧。
- **修复方案**：实现 Windows DACL 收紧辅助（`SetNamedSecurityInfoW` 或受控 `icacls` 移除继承仅授权当前用户 SID）；POSIX 下打开既有 `credentials.key` 强制 `0600`、`atomic_json` 用 `os.open(..., 0o600)`、写事务后/连接复用保障 `-wal`/`-shm` 为 `0600`；同步更正原报告批注。

### [ ] R-H17 [High] `AccessGate` 免认证放行全部本机 `/_desktop/*`，可耗尽 32 Waitress 线程并劫持托盘窗口路由
- **领域**：安全
- **位置**：[access_security.py](../workspace/access_security.py#L117-L122)、[desktop.py](../desktop.py#L93-L128)、[desktop_browser.py](../workspace/clients/desktop_browser.py#L53-L70)、[desktop-window.js](../static/desktop-window.js#L5-L17)
- **独立实证**：`AccessGate` 放行所有本机 `/_desktop/*`，但仅 `/_desktop/<command>` 验 Bearer：`/_desktop/info` 免认证泄版本与窗口状态；`/_desktop/window-closed` 免认证；`/_desktop/window-events` 无认证无上限，同机低权限进程（或跨站 `fetch(..., {mode:'no-cors'})` 流式挂起）可长期占满 32 个 Waitress 线程并向 `window.clients` 注入伪造窗口劫持托盘「打开工具台」。
- **修复方案**：`AccessGate` 仅白名单放行 `/_desktop/open` 与 `/_desktop/quit`；将 `/_desktop/info`、`/window-events`、`/window-closed` 纳入会话鉴权或独立窗口令牌，并限制 SSE 并发上限（如 `<= 8`）。

### [ ] R-H18 [High] `build_tools/smoke_docker.py` 仍调用已移除的 `node` 与 `@napi-rs/canvas`，Docker 冒烟测试 100% 失败
- **领域 / 历史关联**：构建 · 性能 ｜ **`O-01` 冒烟回归**
- **位置**：[smoke_docker.py](../build_tools/smoke_docker.py#L98-L101)、[Dockerfile](../Dockerfile#L1-L40)
- **独立实证**：`Dockerfile` 最终镜像已移除 `node` 与 `node_modules`，但 `smoke_docker.py:98-101` 仍执行 `node ... import { createCanvas } from "@napi-rs/canvas"`，Docker 冒烟必抛 `FileNotFoundError`。
- **修复方案**：将 `smoke_docker.py:98-101` 改为验证纯 Python `net_age_surprise_protocol` 与 `risk_runtime._run_wheel_python`。

### [ ] R-H19 [High] 6 处核心调度器与导航接口在 `RLock` 内对含完整历史的状态树执行高频全量 `deepcopy`
- **领域**：性能
- **位置**：[checkin/scheduler.py](../features/checkin/scheduler.py#L485-L490)、[star_day/scheduler.py](../features/star_day/scheduler.py#L596-L603)、[monthly_coupon/scheduler.py](../features/monthly_coupon/scheduler.py#L401-L446)、[navigation_status.py](../workspace/navigation_status.py#L68-L74)、[coupons/use.py](../features/coupons/use.py#L325-L386)、[recharge/checkin.py](../recharge/checkin.py#L109-L136)
- **独立实证**：`checkin`(2 Hz)、`star_day`(2 Hz)、`monthly_coupon`(1 Hz)、`/api/navigation/issues`（每 10s 串行深拷贝 8 模块整棵状态树）、`coupons/use.py`（每次 `query`/`bind_pending` 无条件深拷贝）、`recharge/checkin`（每 10s 深拷贝）均在持锁期做全量深拷贝，历史积累后放大 CPU 与锁停顿。
- **修复方案**：调度器 `tick()` 仅提取轻量调度字段（排除 `history`/`attempts`）；各模块提供 $O(\text{账号数})$ 只读 `issue_count()` 供 `navigation_status` 调用；`coupons/use.py` 延迟至有变更时再拷贝。

### [ ] R-H20 [High] `daily_gold` 10Hz 空转与多处高频后台/网卡轮询未收敛
- **领域 / 历史关联**：性能 ｜ **`O-03` 残留**
- **位置**：[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py#L331-L402)、[lingxi/scheduler.py](../features/lingxi/scheduler.py#L404)、[net_age_transport.py](../activities/net_age_transport.py#L55-L98)、[network_access.py](../workspace/network_access.py#L248-L249)、[network_access.py](../workspace/network_access.py#L423-L425)、[NetworkEndpoints.tsx](../web/src/shell/NetworkEndpoints.tsx#L78-L80)、[PlatformsPage.tsx](../web/src/pages/platforms/PlatformsPage.tsx#L266-L269)、[checkin/scheduler.py](../features/checkin/scheduler.py#L709)、[star_day/scheduler.py](../features/star_day/scheduler.py#L765)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L561)
- **独立实证**：`daily_gold` 有效期至 `2027-03-31` 当前活跃，仍以 `quit.wait(0.1)` 10 Hz 空转且单轮 3 次 `metadata()`（`deepcopy` + `fromisoformat`）；`lingxi`(0.2s)、`net_age_transport`(0.2s 且 `sendall` 无写超时)、`network_access`(0.25s + 每 3s 扫网卡，前端两处又各每 5s 实时扫网卡)、3 个 0.5s 调度器。
- **修复方案**：调度器按最近触发点动态 `wait(min(delta, 5~30s))` + `wake` Event 唤醒（临近精准窗口再切高精度，不削减定时精度）；`daily_gold` 单 tick 仅算 1 次 `metadata()`；`/api/network/status` 默认 `last_scan=True` 并去重 `PlatformsPage` 轮询；`_Tunnel.handle()` 补写超时。

---

## 四、Medium 中危问题清单（30 项）

### [ ] R-M01 [Medium] 卡券 H5 订单核对/取消在折扣/满减券上用实付 `charge_amount` 比对面额 `chargeChoseFee` 误返 `409`
- **领域 / 历史关联**：后端 ｜ **`S-08` 回归**
- **位置**：[coupons/_orders.py](../features/coupons/_orders.py#L68-L71)、[coupons/_orders.py](../features/coupons/_orders.py#L144-L148)、[_redemption.py](../features/coupons/_redemption.py#L333-L366)、[coupons/use.py](../features/coupons/use.py#L115-L135)、[cashier_h5.py](../features/coupons/cashier_h5.py#L239-L243)
- **实证与方案**：`_redemption.py` 提交面额 `choice['value']` 但落盘实付 `charge_amount=choice['payment']`，`cashier_h5` 将其与面额 `chargeChoseFee` 严格比对，折扣/满减券必误拒 `409 CASHIER_AMOUNT_MISMATCH`。应同步持久化 `chose_amount=choice['value']` 供 `cashier_h5` 核对（旧记录兼容回退）。

### [ ] R-M02 [Medium] 签到云盘与百度地图落地页 `GET` 未捕 `RequestsError` 致状态卡死 `'running'`
- **领域**：后端
- **位置**：[cloud.py](../features/checkin/cloud.py#L164)、[baidu_map.py](../features/checkin/baidu_map.py#L69-L70)、[beans.py](../features/checkin/beans.py#L670-L682)
- **实证与方案**：两处 `GET` 未包 `try/except requests.RequestsError`，异常穿透 `beans.py:670` 使账号状态滞留 `'running'` 且无 `retry_at`。两处均应捕获 `RequestsError` 转为 `CheckinError(..., 'UPSTREAM_NETWORK')`。

### [ ] R-M03 [Medium] `CocClient.post()` 会话恢复重试丢弃 `recover=False` 及 `wheel` 参数
- **领域**：后端
- **位置**：[coc_client.py](../activities/coc_client.py#L396-L398)
- **实证与方案**：L398 重试未透传 `recover=False, wheel_environment=wheel_environment, wheel_encrypt=wheel_encrypt, request_sender=request_sender`，应补齐透传上述 4 个关键字参数。

### [ ] R-M04 [Medium] `sunday_drama` 存在 `dict.get` 急切求值 `TypeError` 与缺失 Cookie 抛未捕获 `StopIteration`
- **领域**：后端
- **位置**：[sunday_drama/visits.py](../activities/sunday_drama/visits.py#L153-L156)、[sunday_drama/client.py](../activities/sunday_drama/client.py#L115-L124)
- **实证与方案**：`visits.py:155` `meta.get('identity_created_at', saved['created_at'])` 在 `saved is None` 时急切下标抛 `TypeError`；`client.py:115,124` 无默认值 `next(...)` 缺 `QWHD_SESSION_TOKEN` 抛 `StopIteration`。改为短路求值与 `next(..., '')` 判空抛 `CheckinError(..., 'ACTIVITY_LOGIN_REQUIRED', 401)`。

### [ ] R-M05 [Medium] 3 类 4 处重复方法遮蔽、`enable_recharge=False` 退登 TOCTOU、无锁关客户端与未清 `chat_states`
- **领域 / 历史关联**：后端 · 代码质量 ｜ **`L-02` / `L-03` 残留**
- **位置**：[member_benefits/service.py](../features/member_benefits/service.py#L285-L361)、[partner_logins.py](../features/checkin/partner_logins.py#L279-L294)、[information/services.py](../features/information/services.py#L283-L302)、[app.py](../app.py#L935-L1027)、[recharge/scheduler.py](../recharge/scheduler.py#L75-L80)
- **实证与方案**：AST 核实 3 类 4 处重复方法（`MemberBenefits` L320/L334 为正确生效版、L285–L318 为旧死代码）；`enable_recharge=False` 在 `phone_lock` 外调 `logout_busy_error` 构成 TOCTOU；`recharge/scheduler.py:75` 未查 `self.busy()`/`operation_lock` 关 `account.client`；`app.py:935-963` 未弹出 `chat_states`。删死代码、补弹 `chat_states`、将忙碌检查移入 `phone_lock` 并持 `operation_lock` 安全关客户端。

### [ ] R-M06 [Medium] `RechargePage` 奖品抽屉与邀请弹窗跨账号串号/关闭后复活，连续打卡设置弹窗缺防重提交
- **领域**：前端
- **位置**：[RechargePage.tsx](../web/src/pages/recharge/RechargePage.tsx#L270-L310)、[RechargePage.tsx](../web/src/pages/recharge/RechargePage.tsx#L395-L430)、[RechargePage.tsx](../web/src/pages/recharge/RechargePage.tsx#L1279-L1291)
- **实证与方案**：`handleQueryAccount` 与 `handleOpenInvite` 异步回包无版本/账号校验，L1279 `onOk` 无 `if (mutation) return;`。应增加递增版本号与 `login.id` 校验并补防重提交守卫。

### [ ] R-M07 [Medium] `MemberBenefitsPage` 资格核对缺请求版本守卫导致跨账号串号
- **领域 / 历史关联**：前端 ｜ **`L-04` 残留**
- **位置**：[MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L102-L108)、[MemberBenefitsPage.tsx](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L341-L377)
- **实证与方案**：`handleCheckEligibility` 未校验 `requestIdRef`/`currentIdRef` 且 `selectAccount` 未重置 `eligibilitySelection`。入口记录 `epoch` 与 `targetId` 校验后再写状态，并在切号时清空选择。

### [ ] R-M08 [Medium] `ChunkErrorBoundary`「重试」按钮未驱逐 `lazyComponents` 已 rejected 的 `React.lazy`
- **领域 / 历史关联**：前端 ｜ **`B-04` 残留**
- **位置**：[WorkspaceApp.tsx](../web/src/shell/WorkspaceApp.tsx#L192-L212)、[WorkspaceApp.tsx](../web/src/shell/WorkspaceApp.tsx#L286-L299)
- **实证与方案**：`lazyComponents` 缓存失败的 `React.lazy` 永不删除，点「重试」立即重抛同一错误死锁错误页。应在 `spec.loader().catch(err => { lazyComponents.delete(routeKey); throw err; })` 驱逐失败条目。

### [ ] R-M09 [Medium] `AccountManagerCore.cancelEditRemark` 漏调 `flushPendingReload()`
- **领域 / 历史关联**：前端 ｜ **`C-04` 残留**
- **位置**：[AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx#L594-L605)
- **实证与方案**：编辑备注期间收到的 `accounts-changed` 暂存在 `pendingReloadRef`，取消编辑时仅置 `editingRemarkRef.current = false` 未补刷。在 `cancelEditRemark` 末尾调用 `flushPendingReload()`。

### [ ] R-M10 [Medium] 4 处前端页面卸载/Tab 切换清理不完整致后台请求、服务端 QR 会话与定时器泄漏
- **领域 / 历史关联**：前端 ｜ **`L-04` 残留**
- **位置**：[PartnersTab.tsx](../web/src/pages/checkin/PartnersTab.tsx#L204-L229)、[NetAgePage.tsx](../web/src/pages/net-age/NetAgePage.tsx#L115-L267)、[CouponsPage.tsx](../web/src/pages/coupons/CouponsPage.tsx#L183-L203)、[BeansTab.tsx](../web/src/pages/checkin/BeansTab.tsx#L138-L177)
- **实证与方案**：4 处卸载/失活时未递增版本 Ref 或未在 `await` 后双检 `mountedRef`（`PartnersTab` 漏调 `cancelPartnerQr`）。统一在清理钩子递增版本 Ref 并在每次 `await` 后校验挂载与版本。

### [ ] R-M11 [Medium] 原生/旧版活动页 JS 存在非 JSON 崩溃、无效时间 `RangeError`、外链未校验及点击刷新传参错误
- **领域 / 历史关联**：前端 · 安全 ｜ **含 `S-09` 遗漏**
- **位置**：[sunday-drama.js](../activities/sunday_drama/static/sunday-drama.js#L22-L27)、[daily-gold.js](../activities/daily_gold/static/daily-gold.js#L37)、[static/member-benefits.js](../static/member-benefits.js#L34-L40)、[static/member-benefits.js](../static/member-benefits.js#L391)、[static/star-day.js](../static/star-day.js#L45-L153)
- **实证与方案**：`sunday-drama.js:24` 裸 `await r.json()`；`daily-gold.js:37` 漏判 `Number.isFinite`；`static/member-benefits.js:36,391` 直赋 `link.href` 缺 `https:` 校验；`static/star-day.js:153` 传 `refresh` 给 click 监听致首参为 `MouseEvent`。分别补安全 JSON 解析、回退 `Date.now()`、增加 `/^https:\/\//i` 校验、改为 `() => refresh(true)`。

### [ ] R-M12 [Medium] 大文件拆分遗留 `_s()`/`_u()` 循环导入、正则损坏 docstring、35+ 处死导入与未收全 `getBigNetToken`/`APP_TOKEN_PATH`
- **领域 / 历史关联**：代码质量 ｜ **`O-04` 重构遗留**
- **位置**：[net_age/_client.py](../features/net_age/_client.py#L3-L14)、[net_age/_client.py](../features/net_age/_client.py#L132)、[net_age/_surprise.py](../features/net_age/_surprise.py#L5-L10)、[net_age/service.py](../features/net_age/service.py)、[member_benefits/_starbucks.py](../features/member_benefits/_starbucks.py#L21-L42)、[member_benefits/_suixin.py](../features/member_benefits/_suixin.py)、[member_benefits/_campus.py](../features/member_benefits/_campus.py)、[member_benefits/_discount.py](../features/member_benefits/_discount.py)、[mobile_rights/auth.py](../features/mobile_rights/auth.py#L14)、[sunday_drama/video.py](../activities/sunday_drama/video.py#L2-L5)、[app.py](../app.py#L4-L12)
- **实证与方案**：AST 确认 444 处 `_s()`/`_u()` 零缺符号但存在双向循环导入；`_client.py:132` 留有 `Python's _s().HTTPSConnection` 正则污染；35+ 处未用导入；`_starbucks_ticket` 未接入 `fetch_big_net_token` 且 2 处跨业务导入 `monthly_coupon.auth.APP_TOKEN_PATH`。各拆分模块建无依赖 `_common.py` 消除循环导入、清理死导入与损坏文档、统一收口至 [tokens.py](../workspace/accounts/tokens.py)。

### [ ] R-M13 [Medium] 2 处前后端 TypeScript 接口契约不一致
- **领域**：代码质量 · 前端
- **位置**：[netAge.ts](../web/src/api/netAge.ts#L105-L107) vs [net_age/_routes.py](../features/net_age/_routes.py#L74-L82) & [surprise_scheduler.py](../features/net_age/surprise_scheduler.py#L201-L209)；[types.ts](../web/src/api/types.ts#L12) vs [pool.py](../workspace/accounts/pool.py#L21-L30)
- **实证与方案**：`runNetAgeSurpriseAuto` 声明返回 `NetAgeSurpriseStatusResponse` 而后端返回 `{'queued': bool, 'message': str}`；`AccountPublic.created_at` 声明 `string` 而后端返回 `float`。修正两处 TS 类型定义。

### [ ] R-M14 [Medium] 违背 `AGENTS.md` 第一条的静默吞异常、宽泛捕获、重复判空与冗余退登调用
- **领域**：代码质量（`AGENTS.md` 合规）
- **位置**：[recharge/scheduler.py](../recharge/scheduler.py#L339-L343)、[cainiao.py](../features/checkin/cainiao.py#L28-L35)、[app.py](../app.py#L953-L1012)、[coupons/_orders.py](../features/coupons/_orders.py#L49-L52)
- **实证与方案**：`recharge/scheduler.py:341` `except Exception: pass` 静默吞错；`cainiao.py:28,35` 重复判 `dict` 且用宽泛 `except Exception`；`app.py:953-955,989-990,1011-1012` 重复调用已内置的 `forget`/`busy_login`；`_orders.py` 轻微清理循环重复。补日志收窄异常、去重判空与重复调用。

### [ ] R-M15 [Medium] 关键审计修复回归测试大面积缺失与弱 Mock
- **领域**：代码质量 · 测试
- **位置**：[test_audit_regressions.py](../tests/test_audit_regressions.py#L1-L127)、[auditRegressions.test.tsx](../web/src/test/auditRegressions.test.tsx#L1-L120)
- **实证与方案**：上轮仅补 6 个后端与 4 个前端用例且存在弱 Mock，`B-05`/`B-06`/`B-07`/`B-13`/`B-15`/`S-05`(流式)/`S-07`/`S-09`/`L-02`/`L-03`/`L-04` 及 7 个主页面缺回归测试，直接放行了 `R-C01`~`R-C05`、`R-H01` 等回归。应补齐非空存储、真实停机与父子联动集成回归测试。

### [ ] R-M16 [Medium] 顶层工作台无哈希校验加载外部代理 JS、透传原始 `Content-Type` 并外泄本机 `Origin`/`Referer`
- **领域**：安全
- **位置**：[coupons/captcha.py](../features/coupons/captcha.py#L19-L90)、[CouponUseModal.tsx](../web/src/pages/coupons/CouponUseModal.tsx#L65-L75)、[app.py](../app.py#L275-L295)
- **实证与方案**：顶层工作台无 SRI/SHA-256 校验直引第三方代理 JS（命中主站 `script-src 'self'`）；原样透传 `Content-Type`（含可执行 `.svg`）；对外透传本机/局域网 `Origin`/`Referer`。应覆写安全 `Content-Type` 白名单并禁直接渲染 HTML/SVG、对外部脚本固定 SHA-256 或迁入 `sandbox` iframe、外发头改写为官方域。

### [ ] R-M17 [Medium] 主应用 POST 路由缺 `X-CSRF-Token`，`Origin` 校验可选且忽略 `scheme`
- **领域**：安全
- **位置**：[app.py](../app.py#L265-L280)、[recharge/app.py](../recharge/app.py#L98-L109)
- **实证与方案**：主应用全部 POST 路由缺少 `X-CSRF-Token`（对比 `/recharge/api/*` 已有）；`Origin` 允许缺省且仅核对 `netloc` 忽略协议。主应用写接口补会话绑定 `X-CSRF-Token`，`Origin` 升级为含协议精确匹配 `request.host_url.rstrip('/')`。

### [ ] R-M18 [Medium] 活动插件 Ed25519 验签默认关闭且同进程 `exec_module` 隔离可被穿透
- **领域 / 历史关联**：安全 ｜ **`S-02` 残留**
- **位置**：[activity_packages.py](../activity_packages.py#L108-L247)、[platform_manager.py](../workspace/platform_manager.py#L155-L204)
- **实证与方案**：未配 `LINGXI_PACKAGE_PUBLIC_KEY` 时 `verify_package_signature()` 直接放行且发行包未内置公钥；同进程下 `_ops` 闭包与 `current_app.extensions['unified_logins']` 可穿透，内置 ID 升级包仍获原始 `self.storage`。正式版内置官方 Ed25519 公钥并默认关闭未签名上传，文档明确同进程插件为高信任边界。

### [ ] R-M19 [Medium] 直播流 URL 缺端口/控制字符校验且跟随 302、`run_dfp` 信任任意 `server`、2 处外呼缺禁重定向
- **领域 / 历史关联**：安全 ｜ **`S-07` 残留**
- **位置**：[checkin/video.py](../features/checkin/video.py#L31-L105)、[risk_runtime.py](../features/member_benefits/risk_runtime.py#L627-L734)、[MemberBenefitsV8.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MemberBenefitsV8.java#L49)、[daily_gold/client.py](../activities/daily_gold/client.py#L110)、[recharge/cmcc.py](../recharge/cmcc.py#L446)
- **实证与方案**：`_valid_live_media_url` 漏拒控制字符与非 443 端口且 `ffmpeg`/Android 跟随 302（Android 可降级至 `http://127.0.0.1`）；`run_dfp` 无条件允许任意 `server` 且 Android V8 无内存硬上限；`daily_gold`/`recharge` 2 处外呼缺 `allow_redirects=False`。补端口/控制字符校验与 Python 侧逐跳校验（阻断私网/回环 IP）、限制官方 `server` 白名单与 V8 内存上限、2 处外呼补 `allow_redirects=False`。

### [ ] R-M20 [Medium] `data_directory.py` 迁移 `.migrating` 泄漏、跨分区 `EXDEV` 跳过剩余迁移与 `?mode=ro` 打不开只读 WAL 库
- **领域**：数据库
- **位置**：[data_directory.py](../workspace/data_directory.py#L51-L101)
- **实证与方案**：L51–L57 失败泄漏 `.migrating`；先就位 `accounts.sqlite3` 再跨目录 `rename()`，跨文件系统 `EXDEV` 失败后下次启动 L101 直接跳过 `recharge/`、`activity-plugins/` 等剩余迁移；`?mode=ro` 打不开只读目录 WAL 库。补临时文件清理、改为跨分区安全复制+摘要校验并在全部就位后再原子替换 `accounts.sqlite3`、备份目录加随机后缀。

### [ ] R-M21 [Medium] SQLite `DEFERRED` 锁竞争、每次操作建关连接缺 `synchronous=NORMAL`、`load_error` 下 `remember()` 静默丢新登录
- **领域**：数据库
- **位置**：[storage.py](../workspace/accounts/storage.py#L48-L386)、[pool.py](../workspace/accounts/pool.py#L66-L134)
- **实证与方案**：默认 `DEFERRED` 事务在 WAL 下读转写立即 `SQLITE_BUSY`；单条操作频繁建关连接且缺 `PRAGMA synchronous=NORMAL`；`UnifiedLogins.load_error` 置位后 `save()` 静默返回但 `remember()` 仍回报成功导致新登录重启丢失。写事务改为 `isolation_level=None` + `BEGIN IMMEDIATE` 并复用受锁连接，显式设 `busy_timeout=5000`/`synchronous=NORMAL`；`load_error` 保护态拒绝 `remember()` 静默成功并明确提示修复。

### [ ] R-M22 [Medium] `recharge/cmcc.py` 永不刷新已淘汰 `const_id`，且缺手机号时设备键哈希碰撞
- **领域 / 历史关联**：数据库 · 后端 ｜ **`O-03` 残留**
- **位置**：[recharge/cmcc.py](../recharge/cmcc.py#L242-L422)
- **实证与方案**：全库 0 处调用 `ensure_browser(force=True)`，服务端淘汰 `const_id` 后永不刷新；缺明文手机号时 `_device_account_key()` 全碰撞到 `sha256('|'+DEVICE_APP_ID)[:24]`。记录 `updated_at` 并在上游风控拒绝时触发单次 `ensure_browser(force=True)`；缺手机号回退稳定 `pool_login_id`/`account_id`。

### [ ] R-M23 [Medium] `coupon_use_data` 与多处按日记录/历史无上限导致加密 Blob 持续膨胀
- **领域 / 历史关联**：数据库 ｜ **`L-02` 残留**
- **位置**：[coupons/use.py](../features/coupons/use.py#L163)、[_redemption.py](../features/coupons/_redemption.py#L274-L360)、[net_age_surprise_protocol.py](../activities/net_age_surprise_protocol.py#L178-L180)、[surprise_scheduler.py](../features/net_age/surprise_scheduler.py#L86)、[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py)
- **实证与方案**：`coupon_use_data`（含 `previous_attempts`）、`net_age_surprise_protocol.history`、`net-age-surprise-scheduler`/`daily-gold`/`seven-day` 按日记录均无滚动裁剪。为各按日记录与 `coupon_use_data` 增保留天数/单账号条数上限，`history` 改固定滑窗。

### [ ] R-M24 [Medium] `atomic_json`、`_save_dfp_state` 与 `desktop.py:write_control` 缺 `fsync` 或异常未删 `.tmp`
- **领域**：数据库 · 持久化
- **位置**：[recharge/accounts.py](../recharge/accounts.py#L14-L23)、[desktop.py](../desktop.py#L33-L43)、[risk_runtime.py](../features/member_benefits/risk_runtime.py#L573-L575)
- **实证与方案**：`atomic_json` 与 `_save_dfp_state` 缺 `os.fsync` 且后者异常不删 `.tmp`；`desktop.py:write_control` 失败分支未删除含明文 Bearer Token 的临时文件。统一改为 `os.open(..., 0o600)` + `write/fsync` + `try/except unlink` + `os.replace`。

### [ ] R-M25 [Medium] `wechat_checkin` 兼容共享 ID 路径既会被共享退登误清又在 `logged_in` 抛 404，且 `login_required` 共享账号无法作参考号
- **领域 / 历史关联**：后端 · 数据库 ｜ **`C-01` 残留**
- **位置**：[wechat_checkin/plugin.py](../activities/wechat_checkin/plugin.py#L72-L253)、[app.py](../app.py#L956)、[app.py](../app.py#L1443-L1476)
- **实证与方案**：兼容传共享 `login_id` 登录微信时凭据以共享 ID 落库，随后 `logged_in` 在 `self.phones` 查无此号抛 404 留孤立凭据，且共享退登触发 `app.py:956` `credential_cache.forget(login_id)` 误删微信会话；`PlatformManager` 注入 `allow_cached=False` 导致 `login_required` 共享账号无法作为参考号。`_ensure_auth_account` 统一将兼容 `shared_id` 映射到独立 `wx-<sha256[:16]>` ID（或明确拒绝未加入独立列表的 ID）；参考号查询允许读 `allow_cached=True` 的共享账号手机号。

### [ ] R-M26 [Medium] 运行代码 57 处 `Session(` 创建，`AppLoginSession.refresh()` 等同域流程重复 TLS 握手
- **领域**：性能
- **位置**：全仓运行代码 57 处 `Session(`；核心：[login.py](../workspace/accounts/login.py#L210-L291)、[checkin/client.py](../features/checkin/client.py#L237-L252)、[coc_client.py](../activities/coc_client.py#L90)
- **实证与方案**：`AppLoginSession.call()` 在 `transport is None` 时每次 RPC 新建/关闭 `Session`，单次 `refresh()` 连续 2–3 次同域请求重复 TLS/HTTP2 握手。优先在 `AppLoginSession.refresh()` 等多步同域流程复用单一 `transport`，逐步按 `(account_id, auth_domain)` 建立严格隔离的有界 `Session` 池。

### [ ] R-M27 [Medium] 11 个常驻线程池（75 workers）、`recharge/app.py:411` 无上限并发及超大文件架构债
- **领域 / 历史关联**：性能 · 架构 ｜ **`O-04` 残留**
- **位置**：[recharge/app.py](../recharge/app.py#L411)、[lingxi/scheduler.py](../features/lingxi/scheduler.py#L62-L349)、[network_access.py](../workspace/network_access.py#L67-L111)、[app.py](../app.py#L51-L1502)、[activities/__init__.py](../activities/__init__.py#L11-L16)、5 个 >1000 行 TSX 文件（[StarDayPage.tsx](../web/src/pages/star-day/StarDayPage.tsx)、[RechargePage.tsx](../web/src/pages/recharge/RechargePage.tsx)、[PlatformsPage.tsx](../web/src/pages/platforms/PlatformsPage.tsx)、[CouponUseModal.tsx](../web/src/pages/coupons/CouponUseModal.tsx)、[AccountManagerCore.tsx](../web/src/components/AccountManagerCore.tsx)）
- **实证与方案**：全仓保留 11 个常驻业务池（合计 `max_workers=75`）+ Waitress 32 + `LingxiScheduler` 裸线程（默认 256 / 上限 1024）+ `recharge/app.py:411` `max_workers=len(ids)` 无上限；`create_app` 1,452 行、5 个 TSX 文件 1,078–1,549 行、内置活动依赖 `sys.modules` 猴子补丁。先将 `recharge/app.py:411` 封顶 `min(len(ids), 8)`、在 `feature_runtime.py` 拆分「常规后台共享有界池(12–16)」与「抢购专用池」、`LingxiScheduler` 改有界池；后续按域拆分超大文件并改显式 `workspace.*` 导入。

### [ ] R-M28 [Medium] `vendor-antd` 仍 933.01 KB（占 57.9%）且拖累 `feature-disabled`，`p0-sandbox` 产物仍输出生产目录
- **领域 / 历史关联**：性能 · 前端 ｜ **`O-02` 部分修复**
- **位置**：[vite.config.ts](../web/vite.config.ts#L19-L58)、[ui_assets.py](../workspace/ui_assets.py#L319-L322)、[WorkspaceShell.tsx](../web/src/shell/WorkspaceShell.tsx#L395-L401)、[LingxiTasksPage.tsx](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx#L155)
- **实证与方案**：实测 `vendor-antd` 为 933.01 KB raw / 293.03 KB gz（占 44 个产物 1612.69 KB 的 57.9%）且 `feature-disabled` 同步引入；`p0-sandbox`（3.94 KB）仍输出至生产目录（路由已默认 404 门控，但环境变量名 `LINGXI_UI_SANDBOX` 与原报告笔误不一致）；前端 4–5 条轮询叠加且 `LingxiTasksPage` 恒定 2s。细化 `antd` 分包并令 `feature-disabled` 零 `antd`；生产构建条件排除 `p0-sandbox`；降低低频轮询并为 `LingxiTasksPage` 增加空闲退避。

### [ ] R-M29 [Medium] `features/checkin/beans.py` 仍存在重复 `TASK_LIST` 与无用 `getExchangeList` 请求
- **领域 / 历史关联**：性能 ｜ **`O-03` 残留**
- **位置**：[checkin/beans.py](../features/checkin/beans.py#L582-L607)
- **实证与方案**：`_perform_tasks()` L600 调 `_state()` 已拉取 `TASK_LIST` + `EXCHANGE_LIST`，L607 立刻重复 POST `TASK_LIST`；`_browse()` L582 每条任务重调 `_state()` 多发无用 `getExchangeList`。L607 复用 L600 任务列表，`_browse()` 仅刷新 `TASK_LIST`。

### [ ] R-M30 [Medium] Docker 镜像仍含根 `package*.json`、`desktop.py`、55 个旧静态文件、停用 WASM 与服务端冗余 `Pillow`
- **领域 / 历史关联**：构建 · 性能 ｜ **`O-01` 延伸优化**
- **位置**：[Dockerfile](../Dockerfile#L27-L33)、[.dockerignore](../.dockerignore#L5-L6)、[requirements.txt](../requirements.txt#L6-L10)、[partner_qr.py](../features/checkin/partner_qr.py#L68)、`recharge/member_benefits_runtime/assets/wheel-0.0.8/`
- **实证与方案**：服务端仅 `partner_qr.py:68` 隐式依赖 `Pillow`（`app.py:502` 已用纯 Python `SvgPathImage`）；镜像仍含 Windows `desktop.py`、55 个旧静态文件（887.61 KB）与 Linux 停用的 `wheel-0.0.8` WASM（457.8 KB）。`partner_qr.py:68` 改用 `SvgPathImage` 并将 `Pillow` 移入 [requirements-desktop.txt](../requirements-desktop.txt)；`Dockerfile`/`.dockerignore` 剔除根 `package*.json`、`desktop.py` 与无用 WASM。

---

## 五、Low 低危与工程整洁项（7 项）

### [ ] R-L01 [Low] 4 处后台主循环缺通用 `except Exception` 兜底，`daily_gold` 关闭自动时积压 `restored` 通知
- **领域 / 历史关联**：后端 ｜ **`B-14` / `C-04` 边缘残留**
- **位置**：[daily_gold/scheduler.py](../activities/daily_gold/scheduler.py#L191-L402)、[seven_day/scheduler.py](../activities/seven_day/scheduler.py#L552-L561)、[checkin_common/scheduler.py](../activities/checkin_common/scheduler.py#L315-L321)、[platform_manager.py](../workspace/platform_manager.py#L388-L394)
- **实证与方案**：4 处主循环仅捕特定异常；`daily_gold:361` 提前返回跳过 `restored` 消费（L379 本意在 `enabled=False` 时触发一次 `refresh`）。补 `except Exception` 记日志不死线程；`daily_gold` 关闭自动时仍消费 `restored` 做一次只读 `refresh`。

### [ ] R-L02 [Low] 前端细粒度事件与组件健壮性瑕疵（含 `WorkspaceShell` 漏发 `net-age-counts-updated`）
- **领域 / 历史关联**：前端 ｜ **含 `B-15` 遗漏**
- **位置**：[WorkspaceShell.tsx](../web/src/shell/WorkspaceShell.tsx#L250-L393)、[NetAgePage.tsx](../web/src/pages/net-age/NetAgePage.tsx#L307)、[StarDayPage.tsx](../web/src/pages/star-day/StarDayPage.tsx#L238-L1169)、[LingxiChatPage.tsx](../web/src/pages/lingxi-chat/LingxiChatPage.tsx#L124-L260)、[UpdateNotifier.tsx](../web/src/shell/UpdateNotifier.tsx#L47-L139)、[CheckinPage.tsx](../web/src/pages/checkin/CheckinPage.tsx#L148-L221)、[seven-day.js](../activities/seven_day/static/seven-day.js#L212)、[web-checkin.js](../activities/wechat_checkin/static/web-checkin.js#L23-L81)
- **实证与方案**：`navigation_status.py:109` 返回 `net_age_counts` 但 `WorkspaceShell:314-318` 漏派发 `net-age-counts-updated` 致 `NetAgePage:307` 死监听；另有倒计时重建、卸载缺 abort、双发 `refreshIssues`、裸调 WebStorage 与旧页文案/无防连击瑕疵。逐项补发事件、收敛依赖、补安全 storage 包装与按钮守卫。

### [ ] R-L03 [Low] Vitest `act(...)` 警告、实网 `CurlCffiWarning`、`recharge.ts` 多余导出与原报告变量名笔误
- **领域**：代码质量 · 测试 · 文档
- **位置**：[p2AccountsAndInfo.test.tsx](../web/src/test/p2AccountsAndInfo.test.tsx)、[p0AndShell.test.tsx](../web/src/test/p0AndShell.test.tsx)、[auditRegressions.test.tsx](../web/src/test/auditRegressions.test.tsx)、[member_benefits/protocol.py](../features/member_benefits/protocol.py#L44)、[net_age_transport.py](../activities/net_age_transport.py#L124-L159)、[recharge.ts](../web/src/api/recharge.ts#L116-L167)、[PROJECT_AUDIT_REPORT.md](./PROJECT_AUDIT_REPORT.md#L291)
- **实证与方案**：Vitest 实跑输出 `not wrapped in act(...)` 警告；实网存在 `CurlCffiWarning`；`getRechargeBase`/`rechargeApiRequest` 仅文件内引用；原报告 L291 写作 `LINGXI_ENABLE_SANDBOX`（实际为 `LINGXI_UI_SANDBOX`）。测试补齐异步等待与 `act`、评估收敛警告、去除 2 处多余导出并更正报告文档。

### [ ] R-L04 [Low] `partner_logins.py:121` 在远程局域网请求中也返回宿主机绝对路径 `data_directory`
- **领域**：安全
- **位置**：[partner_logins.py](../features/checkin/partner_logins.py#L121)、[PartnersTab.tsx](../web/src/pages/checkin/PartnersTab.tsx#L414-L428)、[partner-logins.js](../static/partner-logins.js#L37)
- **实证与方案**：该字段用于本机数据目录指引且位于 `AccessGate` 之后，但在远程局域网访问时构成不必要宿主机路径/用户名暴露。仅在 `request.environ.get('workspace.local_access')` 为 `True` 时返回，远程返回 `None`。

### [ ] R-L05 [Low] 卡券无本地记录锁单回退未核对 `coupon_id`、Android `DownloadListener` 与 `android_runtime.py` 中间件顺序瑕疵
- **领域 / 历史关联**：安全 · 安卓 ｜ **`S-06` / `S-08` 轻度残留**
- **位置**：[coupons/_orders.py](../features/coupons/_orders.py#L94-L106)、[cashier_h5.py](../features/coupons/cashier_h5.py#L276-L294)、[MainActivity.java](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java#L58-L146)、[android_runtime.py](../workspace/clients/android_runtime.py#L22-L26)
- **实证与方案**：无本地记录回退锁单未比对目标 `coupon_id`；`MainActivity` `DownloadListener` 漏检 `local.getPort() > 0`、`getPath() != null` 及 L146 漏捕 `ActivityNotFoundException`；`android_runtime.py` 本地令牌校验在 `AccessGate` 之后。逐项补全校验并将 Android 令牌鉴权前置为 WSGI 中间件。

### [ ] R-L06 [Low] 3 处先原地修改内存对象再写库，写库失败致内存与数据库状态分裂
- **领域**：数据库
- **位置**：[wechat_checkin/plugin.py](../activities/wechat_checkin/plugin.py#L131-L150)、[recharge/checkin.py](../recharge/checkin.py#L102-L130)、[notices.py](../features/coupons/notices.py#L114-L116)
- **实证与方案**：三处均先原地修改内存数据结构再持久化，写库失败抛 `LoginStorageError` 时内存残留脏数据。改用 copy-on-write：拷贝并写库成功后再替换内存引用。

### [ ] R-L07 [Low] 根目录残余空 `.local` 目录、`SurpriseWheel` 持全局锁读库与退登未清闲置锁键
- **领域 / 历史关联**：代码整洁 · 并发 ｜ **`C-05` / `L-02` 轻度残留**
- **位置**：`../.local`、[net_age_surprise_protocol.py](../activities/net_age_surprise_protocol.py#L109-L125)、[app.py](../app.py#L752-L1275)、[pool.py](../workspace/accounts/pool.py#L40-L96)、[credentials.py](../workspace/accounts/credentials.py#L27-L36)
- **实证与方案**：根目录残余空目录 `.local`（0 文件无凭据）；`SurpriseWheel.__init__` 持全局锁读库；`app.py` 路由持 `phone_lock` 跨网；退登未清 `phone_locks`/`CredentialCache.locks` 闲置键。删除空目录 `.local`、锁外读库或按 key 分段锁、退登清理闲置锁键并逐步缩短 `phone_lock` 持锁窗口。

---

## 六、误报排除、降级与方案纠偏记录

| 候选来源 | 独立核验裁定 | 反证依据与纠偏说明 |
| --- | --- | --- |
| `perf-audit`：`ui_assets.py:92` 默认开放 `/_ui/p0-sandbox` | **误报排除** | [ui_assets.py](../workspace/ui_assets.py#L319-L322) 在路由入口强校验 `current_app.debug or os.environ.get('LINGXI_UI_SANDBOX') == '1'`，生产环境默认 404；实际问题为产物仍含 `p0-sandbox` 与报告变量名笔误（归入 `R-M28`/`R-L03`）。 |
| `perf-audit`：`wechat_checkin` `_accounts()` 逐账号查库 | **误报排除** | `CredentialCache.peek()`（[credentials.py](../workspace/accounts/credentials.py#L42-L43)）首次载入后均命中内存缓存，不会每次请求查询 SQLite。 |
| `quality-audit`：`net_age/_client.py:4` `HTTPException` 死导入 | **误报排除** | `HTTPException` 在 [net_age/_client.py](../features/net_age/_client.py#L155) `except (HTTPException, OSError)` 实际使用；真实死导入为 L3/L8/L14（已修正归入 `R-M12`）。 |
| `quality-audit`：`coupons/_orders.py:123-140` 重复查单冗余 | **过度批评纠偏** | 在持 `order_lock` 后重查 `record`/`locked_entry` 属必要双检锁，防止等锁期间订单被并发取消或过期（`R-M14` 仅保留实际轻微冗余）。 |
| `backend-audit` `BE-4` 原建议（将 `mobile_rights.busy_login` 直接加入 `app_verification_busy`） | **方案陷阱纠偏** | [mobile_rights/__init__.py](../features/mobile_rights/__init__.py#L92-L102) 先写入 `self.pending` 再回调 `recover_activity_identity()`，直接接入会导致自身建连按需恢复自锁！已在 `R-H07` 纠偏为拆分不含 `pending` 的 `verification_busy()`。 |
| `security-audit` `SEC-02`（跨站 `EventSource` 耗尽线程） | **触发向量纠偏（维持 High `R-H17`）** | `desktop.py` 无 CORS 头，跨站 `EventSource` 会断开；但本机免认证进程或跨站 `fetch(..., {mode:'no-cors'})` 挂起确可占满 32 线程并劫持窗口路由。 |
| `security-audit` `SEC-03`（`/\example.com` 绕过 `AccountsPage`） | **样例纠偏（维持 High `R-H03`）** | Node 实测 `new URL('/\\example.com', origin)` 已被 `origin` 校验拦截；但点段归一化 `/a/..//example.com` 与 `/\\127.0.0.1:5500//evil.com/phish` 100% 绕过。 |
| `SEC-04` / `SEC-07` / `PERF-03` / `PERF-05` / `QA-3` / `QA-4` | **合理降级与拆分** | `SEC-04`（硬编码官方 HTTPS 上游）与 `PERF-03`（仅延迟/握手，实际 57 处）降至 Medium（`R-M16`/`R-M26`）；`SEC-07`（本机指引功能）降至 Low（`R-L04`）；`PERF-05` 拆为 `smoke_docker.py` 必败 High（`R-H18`）+ 镜像瘦身 Medium（`R-M30`）；`QA-3`（生效版完整）与 `QA-4`（测试缺口非运行时故障）降至 Medium（`R-M05`/`R-M15`）。 |

---

## 七、建议分批修复路线图

1. **P0 — 阻断级回归与安全漏洞（6 项，建议立即修复）**：
   - **`R-C01`**（`NetAge._sanitize_exchange` 补 `@staticmethod` + 脱敏 `cookies[*].value`/`coc-aurora`）
   - **`R-C02`**（`ContinuousCheckin` 属性重命名修复全形态停机崩溃 + `CheckinBeans`/`StarDayScheduler` 停机清理）
   - **`R-C03`**（`CouponUseModal` + `CouponsPage` 彻底根治 401 死循环并补父子集成测试）
   - **`R-C04`**（移除 Docker `is_local_management()` `Host` 伪造提权绕过）
   - **`R-C05`**（统一 `accounts_load_error()` 与 `_AccountsView`，修复 5 个调度器异常清库）
   - **`R-H18`**（修复 `smoke_docker.py` 对接无 Node 镜像）
2. **P1 — 高危状态/并发/安全/权限与高频开销缺陷（20 项）**：
   - 前端交互与安全：`R-H01`、`R-H02`、`R-H03`、`R-H04`、`R-H05`
   - 后端调度、会话隔离与卡券回归：`R-H06`、`R-H07`（防自锁拆分）、`R-H08`、`R-H09`、`R-H10`、`R-M01`
   - 数据库、权限与本机服务边界：`R-H11`、`R-H12`、`R-H13`、`R-H14`、`R-H15`、`R-H16`（补齐 Windows DACL 与 POSIX 文件权限）、`R-H17`
   - 性能热路径：`R-H19`、`R-H20`
3. **P2 — 中低危架构、安全加固、代码整洁与回归测试补齐（36 项）**：
   - 优先补齐针对 P0/P1 的端到端回归测试（`R-M15`）并更正 [PROJECT_AUDIT_REPORT.md](./PROJECT_AUDIT_REPORT.md) 中两处不实/笔误批注；
   - 分批完成安全加固（`R-M16`~`R-M19`）、数据库/微信兼容/持久化（`R-M20`~`R-M25`）、前后端健壮性与架构瘦身（`R-M02`~`R-M14`、`R-M26`~`R-M30`、`R-L01`~`R-L07`）。
