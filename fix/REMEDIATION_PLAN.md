# 灵犀工作台（Lingxi Workspace）二次审计 62 项问题完整修复实施计划

> **计划基线**：基于 [`fix/PROJECT_AUDIT_REPORT_ROUND2.md`](./PROJECT_AUDIT_REPORT_ROUND2.md)、[`fix/PROJECT_AUDIT_REPORT.md`](./PROJECT_AUDIT_REPORT.md)、[`AGENTS.md`](../AGENTS.md) 以及当前代码库 `HEAD`（`3764812`）逐行源码核实编制。
> **阶段边界**：本阶段**仅完成源码核实与实施计划编制，未修改任何业务代码**；原报告 **`S-03`** 按既有约定继续跳过，不纳入修复。
> **独立核实结论**：全部 **62 项**报告问题逐一对照当前源码核验完毕——**61 项完全证实**（其中 `R-H13`、`R-M08`、`R-M12`、`R-M23`、`R-H09`、`R-L01`、`R-L06` 检出额外耦合根因或扩展漏点）、**1 项部分证实并完成跨平台方案纠偏（`R-M30`）**、**0 项误报**；`S-03` 确认维持原样未动。

---

## 一、62 项问题修复追踪矩阵

> 优先级严格按 **P0（6 项）→ P1（20 项）→ P2（36 项）** 排序；「核实状态」全部基于当前源码实证。

| 序号 | 编号 | 原报告关联 | 严重度 | 修复优先级 | 源码核实状态 | 执行波次 | 统一方案 | 核心涉及文件 | 依赖 / 冲突项 | 跨平台影响 | 状态 |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- | --- | --- | :---: |
| 1 | **R-C01** | `L-03` | Critical | **P0** | 已证实 | Wave 0 | — | `features/net_age/service.py`, `activities/coc_client.py`, `tests/test_net_age.py` | 与 `R-M03`/`R-M12`/`R-H12` 共文件，先落 | 全平台 | [ ] |
| 2 | **R-C02** | `L-02`/`B-14`/`B-01` | Critical | **P0** | 已证实 | Wave 0 | — | `recharge/checkin.py`, `app.py`, `desktop.py`, `workspace/clients/android_runtime.py`, `features/star_day/scheduler.py`, `features/checkin/beans.py` | 与 `R-C05`/`R-H19`/`R-L06` 共 `recharge/checkin.py`，先落 | 全平台（桌面/安卓停机） | [ ] |
| 3 | **R-C03** | `B-03` | Critical | **P0** | 已证实 | Wave 0 | — | `web/src/pages/coupons/CouponUseModal.tsx`, `web/src/pages/coupons/CouponsPage.tsx`, `web/src/test/auditRegressions.test.tsx` | 与 `R-M10` 共 `CouponsPage.tsx`（不同行段） | 全平台 Web | [ ] |
| 4 | **R-C04** | `S-02`/`S-09` | Critical | **P0** | 已证实 | Wave 0 | — | `workspace/platform_manager.py` | 严守 `S-03` 边界；与 `R-M18` 纵深协同 | Docker 重点，全平台兼容 | [ ] |
| 5 | **R-C05** | `B-06` | Critical | **P0** | 已证实 | Wave 0 | **U1** | `app.py`, `features/star_day/scheduler.py`, `activities/daily_gold/scheduler.py`, `activities/seven_day/scheduler.py`, `recharge/scheduler.py`, `recharge/checkin.py`, `activities/checkin_common/scheduler.py` | 前置于 `R-H06`/`R-H10`/`R-H19`/`R-H20`/`R-M05` | 全平台 | [ ] |
| 6 | **R-H18** | `O-01` | High | **P0** | 已证实 | Wave 0 | — | `build_tools/smoke_docker.py` | 阻塞 Docker CI 冒烟；后续 `R-M17` 联动补 CSRF 头 | Docker | [ ] |
| 7 | **R-H01** | `B-15` | High | **P1** | 已证实 | Wave 1A | **U8** | `web/src/pages/mobile-rights/MobileRightsPage.tsx` | 独立文件，无冲突 | 全平台 Web | [ ] |
| 8 | **R-H02** | — | High | **P1** | 已证实 | Wave 1A | **U8** | `web/src/pages/platforms/PlatformsPage.tsx` | 与 `R-H20` 共文件（不同行段） | 全平台 Web | [ ] |
| 9 | **R-H03** | `S-04` | High | **P1** | 已证实 | Wave 1A | **U8** | `web/src/core/url.ts`(新), `web/src/pages/accounts/AccountsPage.tsx`, `web/src/entries/access.tsx`, `static/access.js` | 保持 `/access` 零 `antd` | 全平台 Web | [ ] |
| 10 | **R-H04** | `L-04` | High | **P1** | 已证实 | Wave 1A | **U7** | `web/src/api/recharge.ts` | 与 `R-L03` 同文件；模式复用于 `R-M17` | 全平台 Web | [ ] |
| 11 | **R-H05** | — | High | **P1** | 已证实 | Wave 1A | — | `web/src/pages/lingxi-tasks/TaskModals.tsx` | 与 `R-M28`（`LingxiTasksPage.tsx`）正交 | 全平台 Web | [ ] |
| 12 | **R-H06** | `B-10` | High | **P1** | 已证实 | Wave 1B | — | `features/star_day/scheduler.py`, `features/star_day/client.py` | 依赖 `R-C05`；与 `R-H10` 同批修改 `star_day/scheduler.py` | 全平台 | [ ] |
| 13 | **R-H07** | `C-03` | High | **P1** | 已证实（含防自锁） | Wave 1B | **U4** | `app.py`, `features/mobile_rights/__init__.py` | 与 `R-H09`/`R-M05`/`R-M14` 共 `app.py` 退登/忙碌逻辑 | 全平台 | [ ] |
| 14 | **R-H08** | `C-04` | High | **P1** | 已证实 | Wave 1B | **U5** | `features/monthly_coupon/scheduler.py` | 与 `R-H12`/`R-H19` 共文件 | 全平台 | [ ] |
| 15 | **R-H09** | — | High | **P1** | 已证实（范围扩展） | Wave 1B | **U4** | `app.py`, `features/checkin/beans.py`, `recharge/app.py` | 与 `R-H07`/`R-M05`/`R-M14` 共 `app.py` 退登管道 | 全平台 | [ ] |
| 16 | **R-H10** | — | High | **P1** | 已证实 | Wave 1B | **U5** | `activities/checkin_common/scheduler.py`, `activities/seven_day/scheduler.py`, `features/star_day/scheduler.py` | 依赖 `R-C05`；与 `R-H06`/`R-H09`/`R-L01` 协同 | 全平台 | [ ] |
| 17 | **R-M01** | `S-08` | Medium | **P1** | 已证实 | Wave 1B | — | `features/coupons/_redemption.py`, `features/coupons/_orders.py` | 与 `R-M14`/`R-L05` 共 `_orders.py` | 全平台 | [ ] |
| 18 | **R-H16** | `S-01`/`S-09` | High | **P1** | 已证实（批注虚报） | Wave 1C | **U2** | `workspace/file_security.py`(新), `storage.py`, `credential_protection.py`, `desktop.py`, `data_directory.py`, `runtime_paths.py`, `recharge/accounts.py`, `risk_runtime.py`, `build_android.py`, `fix/PROJECT_AUDIT_REPORT.md` | **U2 基座**，前置于 `R-H13`/`R-M20`/`R-M24` | Windows ACL + POSIX全端 | [ ] |
| 19 | **R-H11** | `S-01`/`L-04` | High | **P1** | 已证实 | Wave 1C | **U3** | `workspace/accounts/macos_keychain.py`, `android/.../CredentialVault.java`, `workspace/accounts/storage.py`, `workspace/accounts/credential_protection.py` | 与 `R-H13` 强耦合，前置于 `R-H13` | macOS + Android 重点 | [ ] |
| 20 | **R-H13** | `L-04` | High | **P1** | 已证实（扩至 18 模块） | Wave 1C | **U2/U3** | `workspace/accounts/storage.py` 及 18 个启动期调用存储的模块（含 `access_security.py` Fail-Closed） | 依赖 `R-H16`/`R-H11`；与 `R-M21` 共 `storage.py` | 全平台 | [ ] |
| 21 | **R-H14** | — | High | **P1** | 已证实 | Wave 1C | **U4** | `workspace/accounts/credentials.py`, `features/coupons/notices.py` | 前置于 `R-H12`；与 `R-L07` 共 `credentials.py` | 全平台 | [ ] |
| 22 | **R-H12** | `L-02`/`L-03`/`C-01` | High | **P1** | 已证实（含重启与缓存） | Wave 1C | **U4** | `storage.py`, `monthly_coupon/scheduler.py`, `partner_logins.py`, `beans.py`, `net_age/service.py`, `net_age_surprise_protocol.py`, `coupons/use.py`, `recharge_device.py`, `member_benefits/{service,protocol}.py`, `recharge/cmcc.py`, `app.py`, `platform_manager.py`, `wechat_checkin/plugin.py`, `sunday_drama/{plugin,scheduler,visits}.py` | 依赖 `R-H13`/`R-H14`；与 `R-M05`/`R-M22` 协同 | 全平台 | [ ] |
| 23 | **R-H15** | `O-03` | High | **P1** | 已证实 | Wave 1C | **U6** | `features/member_benefits/protocol.py`, `features/member_benefits/risk_runtime.py`, `recharge/cmcc.py` | 前置于 `R-M19`/`R-M30` | 全平台 + Android 省 V8 | [ ] |
| 24 | **R-H17** | — | High | **P1** | 已证实 | Wave 1C | **U7** | `workspace/access_security.py`, `desktop.py`, `static/desktop-window.js` | 严守 `S-03`；与 `R-M17` 协同（`/_desktop/open`,`/quit` 免 CSRF） | Windows 桌面重点，全平台 | [ ] |
| 25 | **R-H19** | — | High | **P1** | 已证实 | Wave 1D | **U5** | `checkin/scheduler.py`, `star_day/scheduler.py`, `monthly_coupon/scheduler.py`, `workspace/navigation_status.py`, `coupons/use.py`, `recharge/checkin.py` | 依赖 `R-C02`/`R-C05`/`R-H06`/`R-H08`/`R-H10`；与 `R-H20` 同批 | 全平台 | [ ] |
| 26 | **R-H20** | `O-03` | High | **P1** | 已证实（含 Docker/Android 纠偏） | Wave 1D | **U5** | `daily_gold/scheduler.py`, `lingxi/scheduler.py`, `net_age_transport.py`, `workspace/network_access.py`, `NetworkEndpoints.tsx`, `PlatformsPage.tsx`, `checkin/scheduler.py`, `star_day/scheduler.py`, `seven_day/scheduler.py` | 依赖 `R-H19`；严守定时精度；与 `R-M28`/`R-L01` 协同 | 全平台（含 Docker/Android） | [ ] |
| 27 | **R-M02** | — | Medium | **P2** | 已证实 | Wave 2A | — | `features/checkin/cloud.py`, `features/checkin/baidu_map.py` | 无冲突 | 全平台 | [ ] |
| 28 | **R-M03** | — | Medium | **P2** | 已证实 | Wave 2A | — | `activities/coc_client.py` | 依赖 `R-C01` 同文件先后顺序 | 全平台 | [ ] |
| 29 | **R-M04** | — | Medium | **P2** | 已证实 | Wave 2A | — | `activities/sunday_drama/visits.py`, `activities/sunday_drama/client.py` | 与 `R-H12` 共 `visits.py`（不同行段） | 全平台 | [ ] |
| 30 | **R-M05** | `L-02`/`L-03` | Medium | **P2** | 已证实（含锁序/KeyError陷阱） | Wave 2A | **U4** | `member_benefits/service.py`, `partner_logins.py`, `information/services.py`, `app.py`, `recharge/scheduler.py` | 依赖 `R-C05`/`R-H09`/`R-H12`；与 `R-M14` 合并落 `app.py` | 全平台 | [ ] |
| 31 | **R-M14** | — | Medium | **P2** | 已证实（扩检 `app.py` 冗余） | Wave 2A | **U4** | `recharge/scheduler.py`, `features/checkin/cainiao.py`, `app.py`, `features/coupons/_orders.py` | 与 `R-M05` 同批修改 `app.py` | 全平台 | [ ] |
| 32 | **R-L01** | `B-14`/`C-04` | Low | **P2** | 已证实（扩检 `star_day`/`monthly`） | Wave 2A | **U5** | `daily_gold/scheduler.py`, `seven_day/scheduler.py`, `checkin_common/scheduler.py`, `workspace/platform_manager.py`（+ `star_day`/`monthly_coupon`） | 依赖 `R-H20` 循环结构定型 | 全平台 | [ ] |
| 33 | **R-M20** | — | Medium | **P2** | 已证实（含 WAL 防丢页） | Wave 2B | **U2** | `workspace/data_directory.py` | 依赖 `R-H16`（U2） | Windows 跨盘 / Docker 跨卷 / Linux / macOS | [ ] |
| 34 | **R-M21** | — | Medium | **P2** | 已证实（含 Windows 句柄约束） | Wave 2B | **U3** | `workspace/accounts/storage.py`, `workspace/accounts/pool.py`, `app.py`, `desktop.py`, `android_runtime.py` | 依赖 `R-H11`/`R-H13`/`R-H16` | 全平台（Windows 文件锁重点） | [ ] |
| 35 | **R-M22** | `O-03` | Medium | **P2** | 已证实 | Wave 2B | — | `recharge/cmcc.py`, `recharge/accounts.py`, `recharge/app.py`, `recharge/checkin.py` | 与 `R-H12` 保持设备键一致 | 全平台 | [ ] |
| 36 | **R-M23** | `L-02` | Medium | **P2** | 已证实（扩检 `_surprise.py`/`star_day`） | Wave 2B | — | `coupons/use.py`, `coupons/_redemption.py`, `net_age_surprise_protocol.py`, `net_age/_surprise.py`, `surprise_scheduler.py`, `daily_gold/scheduler.py`, `seven_day/scheduler.py`, `star_day/scheduler.py` | 绝不裁剪未确认/待支付记录 | 全平台 | [ ] |
| 37 | **R-M24** | — | Medium | **P2** | 已证实 | Wave 2B | **U2** | `recharge/accounts.py`, `desktop.py`, `features/member_benefits/risk_runtime.py` | 直接复用 `R-H16` 的 `workspace/file_security.py` | 全平台 | [ ] |
| 38 | **R-M25** | `C-01` | Medium | **P2** | 已证实（含去重缺陷） | Wave 2B | — | `activities/wechat_checkin/plugin.py` | 依赖 `R-H12`/`R-H13`；需同步更新 `test_wechat.py:84-94` | 全平台 | [ ] |
| 39 | **R-L06** | — | Low | **P2** | 已证实（扩检 4 处同模式） | Wave 2B | — | `wechat_checkin/plugin.py`, `recharge/checkin.py`, `coupons/notices.py`（+ `mobile_rights`/`net_age`/`access_security`/`update_checker`） | 与 `R-H13`/`R-M25` 协同 | 全平台 | [ ] |
| 40 | **R-L07** | `C-05`/`L-02` | Low | **P2** | 已证实（含 `RLock` 弱引用陷阱） | Wave 2B | — | `.local`(删空目录), `net_age_surprise_protocol.py`, `pool.py`, `credentials.py`, `app.py` | 与 `R-H14` 共 `credentials.py` | 全平台 | [ ] |
| 41 | **R-M17** | — | Medium | **P2** | 已证实（含双 CSRF 隔离） | Wave 2C | **U7** | `app.py`, `recharge/app.py`, `access_security.py`, `templates/{react_page,theme_head}.html`, `web/src/core/http.ts`, `web/src/api/{platforms,lingxiChat}.ts`, `static/{workspace,access,desktop-window}.js`, `tests/workspace_test_support.py`, `build_tools/smoke_docker.py` | 依赖 `R-H04`/`R-H17`/`R-H18`；严守 `S-03` | 全平台 + 全前端 | [ ] |
| 42 | **R-M16** | — | Medium | **P2** | 已证实（含 MIME/iframe 约束） | Wave 2C | — | `features/coupons/captcha.py`, `app.py`, `static/coupon-risk.html`(新), `CouponUseModal.tsx`, `CouponCaptchaFrame.tsx`, `LoginCaptchaFrame.tsx`, `static/coupons.js` | 依赖 `R-C03`/`R-M17`（验证码代理豁免 CSRF） | 全平台 Web | [ ] |
| 43 | **R-M18** | `S-02` | Medium | **P2** | 已证实（含内置包升级约束） | Wave 2C | — | `activity_packages.py`, `workspace/platform_manager.py`, `web/src/api/platforms.ts`, `web/src/pages/platforms/PlatformsPage.tsx`, `static/platforms.js` | 依赖 `R-C04`/`R-M17`；已按决策 B 定稿 fail-closed | 全平台 | [ ] |
| 44 | **R-M19** | `S-07` | Medium | **P2** | 已证实 | Wave 2C | **U6** | `features/checkin/video.py`, `features/member_benefits/risk_runtime.py`, `android/.../MemberBenefitsV8.java`, `activities/daily_gold/client.py`, `recharge/cmcc.py` | 依赖 `R-H15`（共 `risk_runtime.py`） | 全平台 + Android Javet V8 | [ ] |
| 45 | **R-L04** | — | Low | **P2** | 已证实（含旧页 JS 修复） | Wave 2C | — | `features/checkin/partner_logins.py`, `static/partner-logins.js` | 无冲突 | 全平台（局域网访问） | [ ] |
| 46 | **R-L05** | `S-06`/`S-08` | Low | **P2** | 已证实（含 `pCardNo` 映射） | Wave 2C | — | `features/coupons/_orders.py`, `features/coupons/cashier_h5.py`, `android/.../MainActivity.java`, `workspace/clients/android_runtime.py` | 依赖 `R-M01`/`R-C02` | 全平台 + Android | [ ] |
| 47 | **R-M06** | — | Medium | **P2** | 已证实 | Wave 2D | — | `web/src/pages/recharge/RechargePage.tsx` | 依赖 `R-H04` | 全平台 Web | [ ] |
| 48 | **R-M07** | `L-04` | Medium | **P2** | 已证实 | Wave 2D | — | `web/src/pages/member-benefits/MemberBenefitsPage.tsx` | 独立文件 | 全平台 Web | [ ] |
| 49 | **R-M08** | `B-04` | Medium | **P2** | 已证实（发现父级未重渲染耦合缺陷） | Wave 2D | — | `web/src/shell/WorkspaceApp.tsx` | 独立文件，保持 `onRetry` 可选兼容旧测 | 全平台 Web | [ ] |
| 50 | **R-M09** | `C-04` | Medium | **P2** | 已证实 | Wave 2D | — | `web/src/components/AccountManagerCore.tsx` | 无冲突 | 全平台 Web | [ ] |
| 51 | **R-M10** | `L-04` | Medium | **P2** | 已证实（含 `PartnersTab` 失活细节） | Wave 2D | — | `PartnersTab.tsx`, `NetAgePage.tsx`, `CouponsPage.tsx`, `BeansTab.tsx` | 依赖 `R-C03`（`CouponsPage.tsx`）；与 `R-L02` 协同 | 全平台 Web | [ ] |
| 52 | **R-M11** | `S-09` | Medium | **P2** | 已证实 | Wave 2D | — | `activities/sunday_drama/static/sunday-drama.js`, `activities/daily_gold/static/daily-gold.js`, `static/member-benefits.js`, `static/star-day.js` | 与 `R-M17`（`workspace.js`）正交 | 全平台 Web | [ ] |
| 53 | **R-M13** | — | Medium | **P2** | 已证实 | Wave 2D | — | `web/src/api/netAge.ts`, `web/src/api/types.ts` | 无冲突 | 全平台 Web | [ ] |
| 54 | **R-L02** | `B-15` | Low | **P2** | 已证实 | Wave 2D | **U8** | `web/src/core/storage.ts`(新), `WorkspaceShell.tsx`, `NetAgePage.tsx`, `StarDayPage.tsx`, `LingxiChatPage.tsx`, `UpdateNotifier.tsx`, `CheckinPage.tsx`, `seven-day.js`, `web-checkin.js` | 与 `R-M10`/`R-M28` 协同 | 全平台 Web | [ ] |
| 55 | **R-M28** | `O-02` | Medium | **P2** | 已证实 | Wave 2E | — | `web/vite.config.ts`, `web/src/entries/feature-disabled.tsx`, `web/src/core/styles/tokens.css`, `WorkspaceShell.tsx`, `LingxiTasksPage.tsx` | 依赖 `R-H05`/`R-H20`/`R-L02` | 全平台 Web 构建 | [ ] |
| 56 | **R-M29** | `O-03` | Medium | **P2** | 已证实（含 `pending` 清理约束） | Wave 2E | — | `features/checkin/beans.py` | 依赖 `R-H09`/`R-H12`/`R-M02` | 全平台 | [ ] |
| 57 | **R-M26** | — | Medium | **P2** | 已证实（限定单流程作用域复用） | Wave 2E | — | `workspace/accounts/login.py` | 严守账号隔离，不做跨操作全局池 | 全平台 | [ ] |
| 58 | **R-M27** | `O-04` | Medium | **P2** | 已证实（保留灵犀并发与抢购独立池） | Wave 2E | **U5** | `recharge/app.py`, `workspace/feature_runtime.py`, 常规调度器初始化（大文件拆分为独立后续 PR） | 依赖 `R-C02`/`R-H19`/`R-H20`；已按决策 D 定稿范围 | 全平台 | [ ] |
| 59 | **R-M12** | `O-04` | Medium | **P2** | 已证实（67 死导入 + 单测 patch 接缝） | Wave 2E | — | `features/{net_age,member_benefits,coupons}/_common.py`(新) 及子模块, `features/mobile_rights/auth.py`, `activities/sunday_drama/video.py`, `app.py`, `workspace/accounts/tokens.py` | 必须在业务逻辑修改稳定后执行，防合并冲突 | 全平台 | [ ] |
| 60 | **R-M30** | `O-01` | Medium | **P2** | **部分证实（方案纠偏）** | Wave 2E | **U6** | `features/checkin/partner_qr.py`, `requirements.txt`, `requirements-desktop.txt`, `Dockerfile`, `.dockerignore`（保留 `static/`） | 依赖 `R-H18`/`R-H15`；顺带修复 Android 淘宝二维码缺 `PIL` Bug | Docker + Android + Windows | [ ] |
| 61 | **R-L03** | — | Low | **P2** | 已证实（保留 `impersonate` 指纹） | Wave 2E | — | `web/src/test/*.test.tsx`, `web/src/test/setup.ts`, `features/member_benefits/protocol.py`, `activities/net_age_transport.py`, `web/src/api/recharge.ts`, `fix/PROJECT_AUDIT_REPORT.md` | 依赖 `R-H04`/`R-H15`/`R-H20` | 全平台测试与文档 | [ ] |
| 62 | **R-M15** | — | Medium | **P2** | 已证实 | 全波次 + Wave 2E 收口 | — | `tests/test_audit_regressions.py`, `web/src/test/auditRegressions.test.tsx`, 7 个未测前端页测试与各领域测试集 | 随每个波次同步新增回归测，Wave 2E 完成全量补盲 | 全平台 CI | [ ] |

---

## 二、依赖关系、热点文件冲突分析与波次排期

### 2.1 修复依赖有向无环图（DAG）

```mermaid
flowchart TD
    subgraph P0["P0 · Wave 0（阻断级回归与 CI 冒烟，6 项）"]
        RC01["R-C01 NetAge 崩溃/脱敏"]
        RC02["R-C02 ContinuousCheckin 停机崩溃"]
        RC03["R-C03 CouponsPage/Modal 401死循环"]
        RC04["R-C04 Docker 插件上传 RCE 绕过"]
        RC05["R-C05 U1 5调度器 load_error 清库"]
        RH18["R-H18 smoke_docker 去 Node"]
    end

    subgraph P1["P1 · Waves 1A–1D（高危状态/并发/存储/权限/性能，20 项）"]
        W1A["Wave 1A 前端交互与安全\nR-H01..H05 (U8/U7)"]
        W1B["Wave 1B 后端状态机与会话隔离\nR-H06..H10, R-M01 (U4/U5)"]
        W1C_BASE["Wave 1C 基座\nR-H16(U2) + R-H11(U3)"]
        W1C_CORE["Wave 1C 存储与凭据\nR-H13(U3) + R-H14(U4)"]
        W1C_APP["Wave 1C 清理/V8/桌面\nR-H12(U4) + R-H15(U6) + R-H17(U7)"]
        W1D["Wave 1D 性能热路径\nR-H19 + R-H20 (U5)"]
    end

    subgraph P2["P2 · Waves 2A–2E（中低危健壮性/安全/持久/架构/测试，36 项）"]
        W2A["Wave 2A 后端边界与去重\nR-M02..M05, R-M14, R-L01"]
        W2B["Wave 2B 存储事务/迁移/裁剪/微信\nR-M20..M25, R-L06, R-L07"]
        W2C["Wave 2C 安全纵深与安卓边界\nR-M17(U7) → R-M16/M18/M19/L04/L05"]
        W2D["Wave 2D 前端健壮性与契约\nR-M06..M11, R-M13, R-L02"]
        W2E["Wave 2E 性能架构/打包/测试收口\nR-M28/M29/M26/M27/M12/M30/L03/M15"]
    end

    RC05 --> W1B
    RC02 --> W1D
    W1B --> W1D
    W1C_BASE --> W1C_CORE --> W1C_APP
    W1A --> W2D
    RC03 --> W2D
    RC04 --> W2C
    RH18 --> W2C
    RH18 --> W2E
    W1B --> W2A
    W1D --> W2A
    W1C_APP --> W2B
    W1C_APP --> W2C
    W1C_APP --> W2E
    W2A --> W2E
    W2B --> W2E
    W2C --> W2E
    W2D --> W2E
```

### 2.2 高冲突热点文件与串行化协调规则

全仓共有 **13 个高冲突热点文件** 被 3 项及以上问题共同触及，实施时严格遵循下表合并/串行次序，禁止并发编辑同一文件引发回归覆盖：

| 热点文件 | 涉及问题编号 | 强制修改顺序与合并策略 |
| --- | --- | --- |
| [`app.py`](../app.py) | `R-C02`, `R-C05`, `R-H07`, `R-H09`, `R-H12`, `R-M05`, `R-M12`, `R-M14`, `R-M16`, `R-M17`, `R-M21`, `R-L07` | Wave 0 (`R-C02`/`R-C05`) → Wave 1B+1C (`R-H07`/`R-H09`/`R-H12`) → Wave 2A (`R-M05`/`R-M14` 退登管道合并收口) → Wave 2B (`R-M21`/`R-L07`) → Wave 2C (`R-M17`/`R-M16` 安全中间件) → Wave 2E (`R-M12` 清理死导入) |
| [`workspace/accounts/storage.py`](../workspace/accounts/storage.py) | `R-H11`, `R-H12`, `R-H13`, `R-H16`, `R-M21` | Wave 1C 统一以 `R-H16` → `R-H11` → `R-H13` → `R-H12` 串行落地事务/异常/前缀删除接口，Wave 2B 叠加 `R-M21`（`BEGIN IMMEDIATE` + 连接管理） |
| [`features/star_day/scheduler.py`](../features/star_day/scheduler.py) | `R-C02`, `R-C05`, `R-H06`, `R-H10`, `R-H19`, `R-H20`, `R-M23`, `R-L01` | Wave 0 (`R-C02`/`R-C05`) → Wave 1B (`R-H06`/`R-H10` 同批) → Wave 1D (`R-H19`/`R-H20` 同批) → Wave 2A (`R-L01`) → Wave 2B (`R-M23`) |
| [`recharge/checkin.py`](../recharge/checkin.py) | `R-C02`, `R-C05`, `R-H13`, `R-H19`, `R-M22`, `R-L06` | Wave 0 先修 `self._shutdown_event` 与 `load_error` → Wave 1C (`R-H13`) → Wave 1D (`R-H19`) → Wave 2B (`R-M22`/`R-L06`) |
| [`recharge/scheduler.py`](../recharge/scheduler.py) | `R-C05`, `R-M05`, `R-M14` | Wave 0 (`R-C05`) → Wave 2A (`R-M05`/`R-M14` 合并：锁序 `operation_lock -> lock` + 日志替代 `pass`) |
| [`recharge/cmcc.py`](../recharge/cmcc.py) | `R-H12`, `R-H15`, `R-M19`, `R-M22` | Wave 1C (`R-H12`/`R-H15`) → Wave 2B (`R-M22` 保持与 `R-H12` 设备键一致) → Wave 2C (`R-M19` 禁重定向) |
| [`workspace/platform_manager.py`](../workspace/platform_manager.py) | `R-C04`, `R-H12`, `R-H13`, `R-M18`, `R-L01` | Wave 0 (`R-C04`) → Wave 1C (`R-H13`/`R-H12`) → Wave 2A (`R-L01`) → Wave 2C (`R-M18`) |
| [`activities/wechat_checkin/plugin.py`](../activities/wechat_checkin/plugin.py) | `R-H12`, `R-H13`, `R-M25`, `R-L06` | Wave 1C (`R-H13`/`R-H12`) → Wave 2B (`R-M25`/`R-L06` 合并改造 `self.phones` 写时复制与 ID 映射) |
| [`features/coupons/_orders.py`](../features/coupons/_orders.py) | `R-M01`, `R-M12`, `R-M14`, `R-L05` | Wave 1B (`R-M01`) → Wave 2A (`R-M14`) → Wave 2C (`R-L05`) → Wave 2E (`R-M12`) |
| [`features/member_benefits/risk_runtime.py`](../features/member_benefits/risk_runtime.py) | `R-H15`, `R-H16`, `R-M19`, `R-M24` | Wave 1C (`R-H16`/`R-H15`) → Wave 2B (`R-M24`) → Wave 2C (`R-M19`) |
| [`features/checkin/beans.py`](../features/checkin/beans.py) | `R-C02`, `R-H09`, `R-H12`, `R-M29` | Wave 0 (`R-C02`) → Wave 1B (`R-H09`) → Wave 1C (`R-H12`) → Wave 2E (`R-M29`) |
| [`web/src/pages/coupons/CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx) | `R-C03`, `R-M10` | Wave 0 (`R-C03` 稳定回调) → Wave 2D (`R-M10` 卸载代数与定时器清理) |
| [`web/src/shell/WorkspaceShell.tsx`](../web/src/shell/WorkspaceShell.tsx) | `R-L02`, `R-M28` | Wave 2D (`R-L02` 事件与防抖) → Wave 2E (`R-M28` 轮询退避) |

---

## 三、跨模块统一技术方案（8 项收敛设计）

> 严格遵循 [`AGENTS.md`](../AGENTS.md#L3)「入口只校验一次，拒绝重复判空和滥用 `try/catch`；单次逻辑不乱抽函数，低概率防御先征求同意」：仅对**跨 3+ 模块真实复用的横切问题**建立极简公共抽象，杜绝过度封装。

### U1 · 统一账号池异常守卫（解决 `R-C05`）
- **位置**：[`workspace/accounts/pool.py`](../workspace/accounts/pool.py) 新增 4 行公共函数 `accounts_load_error(accounts) -> str`：
  ```python
  def accounts_load_error(accounts) -> str:
      return str(
          getattr(accounts, 'load_error', '')
          or getattr(getattr(accounts, '__self__', None), 'load_error', '')
      )
  ```
- **统一装配**：`app.py:1177`（`recharge`）与 `app.py:1476`（`PlatformManager`）统一以 `_AccountsView(unified.public)` 包装传入；`StarDayScheduler`、`CheckinScheduler`、`WebCheckinScheduler`、`DailyGoldScheduler`、`SevenDayScheduler`、`ClaimScheduler`、`ContinuousCheckin` 全部调用 `accounts_load_error(...)` 作为 `__init__`、`tick()`、`_sync_automatic()`、`snapshots()` 裁剪前的唯一守卫。

### U2 · 统一私有文件权限与原子写模块 `workspace/file_security.py`（解决 `R-H13`、`R-H16`、`R-M20`、`R-M24`）
- **定位**：纯标准库（Windows 下用 `ctypes` 调 `advapi32.dll`/`kernel32.dll`，零新增三方依赖），提供 3 个极简原语：
  1. `tighten_private_path(path: Path, *, is_dir: bool = False, ignore_missing: bool = True) -> None`：
     - **POSIX（Linux/macOS/Docker/Android）**：直接 `os.chmod(path, 0o700 if is_dir else 0o600)`（消除先 `exists()` 后 `chmod()` 的 TOCTOU），`ignore_missing=True` 时仅放行 `FileNotFoundError`。
     - **Windows（`os.name == 'nt'`）**：通过 `OpenProcessToken` + `GetTokenInformation(TokenUser)` + `ConvertSidToStringSidW` 获取当前进程用户 SID，构造保护型 SDDL `D:P(A;OICI;FA;;;{sid})(A;OICI;FA;;;SY)`（目录）或 `D:P(A;;FA;;;{sid})(A;;FA;;;SY)`（文件），调 `SetNamedSecurityInfoW(..., DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, ...)` 移除父目录继承，在 `finally` 释放全部 `LocalFree` 句柄；对 FAT32/exFAT 等不支持 ACL 的文件系统（`winerror in (1, 50)`）温和跳过，对 `ERROR_FILE_NOT_FOUND`/`ERROR_PATH_NOT_FOUND` 按 `ignore_missing` 处理。
  2. `atomic_write_bytes(path: Path, data: bytes, *, private: bool = True) -> None`：创建/收紧父目录 → 在同目录用 `os.open(tmp, O_WRONLY|O_CREAT|O_EXCL, 0o600)` 建随机临时文件 → `os.fdopen` 完整写出 → `flush()` + `os.fsync()` → `tighten_private_path(tmp)` → `os.replace(tmp, path)`；任何异常均在 `except:` 中 `tmp.unlink(missing_ok=True)` 后重抛。
  3. `atomic_write_json(path: Path, value, *, indent: int = 2, trailing_newline: bool = False, private: bool = True) -> None`：复用 `atomic_write_bytes`。
- **统一收口**：`storage.py`、`credential_protection.py`、`data_directory.py`、`runtime_paths.py`、`desktop.py`、`recharge/accounts.py`、`features/member_benefits/risk_runtime.py`、`build_tools/build_android.py` 共 8 处一次性复用，彻底消除各处重复手写 `.tmp`/`chmod`。

### U3 · 统一 SQLite 事务、异常收敛与密钥保护（解决 `R-H11`、`R-H13`、`R-H16`、`R-M21`）
- **核心设计**：在 `DatabaseLoginStorage` 内部收口 `_read_tx()`、`_write_tx()`、`_encrypt_json()`、`_decrypt_json()` 四个上下文/方法：
  - 连接统一配置 `isolation_level=None`、`timeout=5`、`PRAGMA busy_timeout=5000`、`PRAGMA synchronous=NORMAL`；写事务显式执行 `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`（消除 WAL 下 `DEFERRED` 读升写瞬时 `SQLITE_BUSY`），提交后紧接对 `('', '-wal', '-shm')` 执行 `tighten_private_path(..., ignore_missing=True)`。
  - 所有 33 个公开方法均在 `try:` 内完成 JSON 序列化、`protect`/`unprotect` 及 SQLite IO，统一将 `(sqlite3.Error, OSError, ValueError, TypeError, UnicodeError)` 收敛为 `LoginStorageError`（先保留原 `LoginStorageError` 透传）。
  - 新增 `activity_data_keys(prefix=None)`、`delete_activity_data_prefix(prefix)` 及 `close()`（由 `app.py`/`desktop.py`/`android_runtime.py` 停机与单测 `addCleanup` 调用，杜绝 Windows `WinError 32` 文件锁）。
  - 跨平台统一计算 `has_data`：Linux/macOS/Android 三端当库内已有数据时禁止静默创建新主密钥（macOS/Android 延迟绑定至 `self.protect`，保持 `test_session_recovery.py:154-156` 既有单测语义）。

### U4 · 统一退登忙碌检查、代际防回写与全量状态清理（解决 `R-H07`、`R-H09`、`R-H12`、`R-H14`、`R-M05`、`R-M14`）
- **退登单入口管道**：
  - 将 `logout_busy_error(saved)` 作为唯一忙碌判定源，补齐 `checkin_beans.busy_login(login_id)`，在 `unified.phone_lock(phone)` 锁内统一执行（同时根除 `enable_recharge=False` 的 TOCTOU、删除 `app.py:989,1011,1099-1116` 重复校验）。
  - `forget_locked_app_login` 统一抛出 `ActivityError(..., 409)`，并在 `clear_login_states` 内将子模块 `.forget()` 的 409 领域忙碌异常/503 存储异常统一转换为 `ActivityError`（主应用与 `/recharge` 子应用零 500）。
  - 严格区分 `mobile_rights.verification_busy()`（仅 `writing or youth._selected is not None`，接入 `app_verification_busy()` 防自锁）与 `mobile_rights.busy_login()`（含 `self.pending`，接入 `maintain_login()` 与退登）。
- **凭据缓存防竞态回写**：`CredentialCache` 在 `self.lock` 下增加四元代际计数（`_global_gen`/`_login_gen`/`_scope_gen`/`_key_gen`），严格遵循锁序 `_key_lock -> self.lock -> storage.lock`；`connect()`/`install()` 落库前校验代际未变；提供 `clone_scope()` 替代 `CouponNotices.get()` 绕锁直写。
- **平台删除声明式清理**：`PlatformManager.delete()` 同时清 `activity_state` 专属键、专属 `credential_sessions` 域与 `CredentialCache` 内存缓存（内置 `wechat-checkin`、`sunday-drama` 静态映射以覆盖 `pending` 未加载态删除，严格保护 `COC_SCOPE`）。

### U5 · 统一调度器并发安全与节能精准调度范式（解决 `R-H08`、`R-H10`、`R-H19`、`R-H20`、`R-L01`、`R-M27`）
- **四大不变式**（适用于全部调度器，不强行抽取侵入式继承基类，尊重 `AGENTS.md` 第一条）：
  1. **无条件释放运行态**：`_perform`/`_work` 的 `running.discard(login_id)`（及 `executing.discard`）置于最内层 `finally:`，绝不排在 `_commit()` 或 `client.close()` 之后；`executor.submit` 失败同样释放。
  2. **轻量 `tick()` 提取**：`tick()` 持锁期仅拷贝必要标量字段，严禁拷贝 `history`/`attempts`/`results` 大树。
  3. **动态休眠 + `wake` Event**：沿用 `recharge/scheduler.py:326-345` 范式，空闲期休眠 `5s`、临近触发/预热窗口切回 `0.1s–0.5s` 高精度，任意配置更新/登录恢复/停机立即 `wake.set()`；抢购精准发包仍在工作线程单调时钟内完成，零精度损失。
  4. **守护线程不死 + 线程池分层**：全部后台主循环在领域异常捕获后补 `except Exception:` 记日志不退线程；`workspace/feature_runtime.py` 拆分「常规后台共享有界池（16 线程）」与「抢购/秒杀专用独立池」，`recharge/app.py:411` 封顶 `min(len(ids), 8)`，保留 `LingxiScheduler` `1..1024` 可配置并发。

### U6 · 统一 V8 并发管控与纯 Python Wheel 路由（解决 `R-H15`、`R-M19`、`R-M30`）
- 将 `_V8_SEMAPHORE = Semaphore(1 if ANDROID else 2)` 收口至 `features/member_benefits/risk_runtime.py`，统一管控 `member_benefits` 与 `recharge` 全部 V8 Isolate 并发；移除 `recharge/cmcc.py` 局部信号量。
- `risk_runtime.py:484` 允许 Android 默认走 `_run_wheel_python`（已核实全部依赖已入 APK）；`run_dfp` 限制 `DFP_ALLOWED_SERVERS = frozenset({DFP_DEFAULT_SERVER})`；Android `MemberBenefitsV8.java` 设置 Javet `V8_FLAGS.setMaxHeapSize` + `nearHeapLimitCallback`。

### U7 · 统一主应用 CSRF 与精确同源 `Origin` 校验（解决 `R-M17`、`R-H04`、`R-H17`）
- **双命名空间零碰撞**：主应用使用 **`<meta name="workspace-csrf-token">`** + `GET /api/csrf`（加入 `AccessGate.PUBLIC`），绝不与 `/recharge` 独立子应用的 `<meta name="csrf-token">` 混用，且不修改 `GET /api/access/status` 返回键集合（保持 `test_access_security.py:189` 通过）。
- **两模板 + 全局包装全覆盖**：`templates/react_page.html` 与 `templates/theme_head.html` 注入 meta 即覆盖 100% React 页、15 个旧版页与 4 个内置活动页；`web/src/core/http.ts`、`api/platforms.ts`、`api/lingxiChat.ts`、`static/workspace.js`（全局 `fetch` 包装自动覆盖所有旧页和活动页）、`static/access.js`、`static/desktop-window.js` 自动注入 `X-CSRF-Token`。
- **严格非幂等语义**：无论主应用还是 `/recharge`，遇 `403 CSRF_REJECTED` 均立刻清空本地 CSRF 缓存并后台预热新令牌，**永不自动重放写请求**。
- **精确豁免清单**：仅豁免 `POST /_desktop/open`、`POST /_desktop/quit`（本机 Bearer 鉴权）及 `/coupon-verification/*`、`/login-verification/*`（三方官方 SDK）；`/api/platforms/packages` 强制验 `X-CSRF-Token` + 精确 `Origin`；主应用与 `/recharge` 均升级 `Origin` 校验为含协议精确匹配 `request.host_url.rstrip('/')`。

### U8 · 统一前端核心安全与同步状态小工具（解决 `R-H01`、`R-H02`、`R-H03`、`R-L02`）
- `web/src/core/url.ts`：`parseSafeInternalPath(raw, disallowPaths)` 统一供 `AccountsPage.tsx` 与 `entries/access.tsx` 复用（归属 `workspace-core` 分包，保证 `/access` 与 `feature-disabled` 零 `antd`）。
- `web/src/core/storage.ts`：`safeStorageGet` / `safeStorageSet` 统一替换 `WorkspaceShell`、`UpdateNotifier`、`CheckinPage`、`LingxiChatPage` 的裸 WebStorage 调用。
- 同步 Ref/State 守卫范式：`MobileRightsPage`（`setBusyKind`）、`PlatformsPage`（`setFeaturesWorkingSync`）、`LingxiChatPage`（`switchingRef`/`streamingRef`）移除 render 期滞后覆写，改为触发即同步写 ref + setState。

---

## 四、五大重点风险专项防控矩阵

| 风险维度 | 涉及编号 | 核心风险与已证实触发场景 | 强制不变量与代码级防线 |
| --- | --- | --- | --- |
| **1. 并发死锁与锁序** | `R-H07`, `R-H08`, `R-H10`, `R-H14`, `R-H15`, `R-H17`, `R-M05`, `R-L07` | ① `mobile_rights.pending` 回调 `recover_activity_identity` 自锁；② `_commit` 抛错跳过 `running.discard` 永久锁死账号；③ `recharge/scheduler` 在 `self.lock` 内阻塞取 `operation_lock` 与 `app.py` 锁序相反致死锁；④ 免认证 SSE 耗尽 32 个 Waitress 线程；⑤ `phone_locks` 持锁期弹出破坏互斥 | ① 拆分不含 `pending` 的 `verification_busy()`；② 所有 `running.discard` 置最内层 `finally`；③ 固定锁序 `operation_lock -> scheduler.lock`（反向仅用 `acquire(blocking=False)`）与 `_key_lock -> cache.lock -> storage.lock`；④ SSE 鉴权 + 上限 8；⑤ 使用弱引用包装 `_LockBox` + `WeakValueDictionary` 零竞态回收锁 |
| **2. 数据丢失与状态撕裂** | `R-C01`, `R-C05`, `R-H11`, `R-H13`, `R-H15`, `R-M20`, `R-M21`, `R-M23`, `R-M24`, `R-L06` | ① `unified.load_error` 下 5 个调度器清空持久化任务与记录；② macOS/Android 缺密钥静默新建分裂加密库；③ 跨盘 `EXDEV` 后留 `accounts.sqlite3` 跳过剩余目录迁移；④ 只读 WAL 用 `immutable=1` 丢未检查点数据；⑤ `load_error` 下 `remember()` 假成功重启丢号；⑥ 先原地改内存再写库失败致分裂；⑦ 缺 `fsync` 掉电截断 | ① 全部 7 调度器接入 `accounts_load_error()`；② 跨平台 `create=not has_data`；③ 迁移最后才原子替换 `accounts.sqlite3`，WAL 只读拷至 `0o600` 临时目录读取；④ `load_error` 下 `remember()` 明确抛 503；⑤ 统一 Copy-on-Write 与 `atomic_write_json`（`fsync` + 失败删 `.tmp`）；⑥ 裁剪永不删 `submitted`/`unknown`/`payment_required` |
| **3. 凭据泄露与权限边界** | `R-C01`, `R-C04`, `R-H12`, `R-H14`, `R-H16`, `R-H17`, `R-M16`, `R-M17`, `R-M18`, `R-M19`, `R-L04`, `R-L05` | ① `net-age-crypto` 落盘原始 `User-Token` 与 `coc-aurora`；② Docker 伪造 `Host`+`Origin` 上传未签名插件 RCE；③ Windows ACL 零实现暴露 `desktop-instance.json` 明文 Bearer Token 与密钥；④ 代理外泄本机 `Origin`/`Referer` 并透传可执行 HTML/SVG；⑤ 远程 LAN 暴露宿主机 `data_directory`；⑥ `AccessSecurity` 读库错若回退空密码将重开设密 | ① 递归脱敏 Cookie 列表与全量认证头；② 去除 Docker `Host` 提权；③ Windows `SetNamedSecurityInfoW` + POSIX `0700`/`0600`（含 WAL/SHM/既有 key）；④ 代理重写官方头、MIME 白名单 + `sandbox` CSP + 隐藏 iframe + SHA-256；⑤ `AccessSecurity` 严格 Fail-Closed 503；⑥ 主应用全面 `X-CSRF-Token` |
| **4. 账号状态与隔离** | `R-H06`, `R-H07`, `R-H08`, `R-H09`, `R-H12`, `R-M02`, `R-M05`, `R-M06`, `R-M07`, `R-M22`, `R-M25`, `R-L01` | ① 星动日 `month_claimed=True` 锁死当日补签；② 每月券与 `daily_gold` 丢弃登录恢复通知；③ 微信兼容共享 ID 被共享退登误清且报 404；④ 前端切换账号异步回包串号；⑤ 退登残留 8 域数据与 `chat_states`；⑥ 落地页断网卡死 `'running'` | ① `sign_key`/`benefit_key` 独立清理；② 忙碌结束接续补刷且尊重每日资格冷却；③ 微信统一映射 `wx-<hash>` 完全脱离共享退登且支持 `login_required` 参考号；④ 全前端异步请求版本号 + 账号 ID 双校验；⑤ 退登/删活动 8 域 + 缓存零残留 |
| **5. 非幂等请求保护** | `R-C01`, `R-C03`, `R-H01`, `R-H04`, `R-H06`, `R-M01`, `R-M03`, `R-M06`, `R-M17`, `R-M22`, `R-L02`, `R-L05` | ① `CouponUseModal` 遇 401 无限刷接口；② 连击绕过防重触发重复发短信/提交；③ `CocClient` 恢复重试丢 `recover=False`；④ 折扣券误判 `409` 或无记录回退误取消非关联订单；⑤ `NetAge` `finally` 崩溃跳过订单回查；⑥ `recharge` 写接口 `CSRF_REJECTED` 卡死 | ① `CouponUseModal` 稳定回调彻底单飞；② 全部写按钮同步 ref 防连击；③ `CocClient` 透传 `recover=False` 严格单次恢复；④ `chose_amount` 与原始 `pCardNo` 精确关联校验；⑤ `CSRF_REJECTED` 仅清缓存预热、绝不自动重放写请求；⑥ `recharge.claim()` 遇风控仅刷新 `const_id` 不自动重发 `drawPrize` |

---

## 五、五端平台兼容性保障矩阵（Windows / Linux / macOS / Docker / Android）

| 平台 | 专属关键约束与涉及项 | 必做兼容设计 | 平台验证方式 |
| --- | --- | --- | --- |
| **Windows**（桌面便携 `.exe`/`.zip` + 源码运行） | `R-C02`（托盘退出防误弹「启动失败」）、`R-H16`（NTFS DACL）、`R-H17`（`/_desktop/*` 鉴权与双开）、`R-M20`（跨盘 `EXDEV` `winerror==17`）、`R-M21`（持久 SQLite 连接防 `WinError 32` 删临时目录失败）、`R-M24`（`write_control` 失败删临时令牌）、`R-M30`（`Pillow` 保留于 `requirements-desktop.txt` 供 `pystray`） | ① `SetNamedSecurityInfoW` 纯 `ctypes` 零依赖并容忍 FAT32/exFAT；② `DatabaseLoginStorage.close()` 接入停机与测试 `addCleanup`；③ `desktop.py` 退出先 `notify_all()` 唤醒 SSE 再停调度器与 `server.close()` | Linux mock `ctypes` 单测 + Windows 环境执行 `python -m unittest`、NTFS `icacls` 抽检与桌面启动/托盘退出实测 |
| **Linux**（桌面/服务器源码运行） | `R-H16`（POSIX `0700`/`0600` 含既有 `credentials.key`、`-wal`/`-shm`、`recharge/*.json`）、`R-H13`（无 TOCTOU `chmod`）、`R-M20`（跨分区 `EXDEV` 与只读 WAL 迁移）、`R-M30`（去 `Pillow`、纯 Python `SvgPathImage`） | 全部文件创建走 `os.open(..., 0o600)` + `fsync` + `os.replace`；`storage.py` 写提交后收紧 `-wal`/`-shm` | `.venv/bin/python -m unittest` 全量套件 + `stat` 权限断言 + 无 `PIL` 环境验证 `partner_qr` |
| **macOS**（源码运行） | `R-H11`（Keychain 缺密钥不静默新建分裂库）、`R-H16`（POSIX `0700`/`0600`）、`R-M20`（只读 WAL 与迁移） | `macos_keychain.crypt_credentials(..., create=True)` 与 `storage.py` 延迟绑定 `_allow_key_create` 保持 `test_session_recovery.py:154-156` 语义 | macOS Keychain mock 单测 + macOS 真机/CI 单元测试 |
| **Docker**（非 root `10001:10001`、无 Node 运行时） | `R-C04`（移除可伪造 `Host`+`peer.is_private` 插件提权）、`R-H18`（`smoke_docker.py` 切纯 Python 验 Wheel/DFP）、`R-H20`（`self.server is None` 下 `/api/network/status` TTL 缓存不可破坏）、`R-M17`（`smoke_docker.py` 携带 `X-CSRF-Token`）、`R-M20`（bind mount → `/data` volume 跨文件系统迁移）、`R-M30`（镜像剔除 `Pillow`/`desktop.py`/`package*.json`/`wheel-0.0.8/`，**保留 `static/`**） | 不修改 `docker-compose.yaml` `0.0.0.0` 监听（遵循 `S-03`）；`.dockerignore` 仅排除容器无用文件，不动仓库内 Android 所需 `wheel-0.0.8/` 与运行期必需的 `static/` | `docker build` + `python3 build_tools/smoke_docker.py` 全量冒烟（覆盖认证、CSRF、纯 Python Wheel/DFP、内置活动页、持久化重启） |
| **Android**（Chaquopy + Javet V8 + WebView APK） | `R-C02`（`android_runtime.stop()` 不崩）、`R-H11`（`CredentialVault.java` 拆 `key(boolean create)` + `>=28` 校验 + Java 异常转 `LoginStorageError`）、`R-H15`（切 `_run_wheel_python` 省去第二个 V8 实例）、`R-H20`（`server is None` 网卡状态缓存）、`R-M19`（`MemberBenefitsV8.java` 设 `V8_FLAGS.setMaxHeapSize` + `nearHeapLimitCallback`，直播流防 302 降级至 `http://127.0.0.1`）、`R-M30`（`partner_qr` 切 `SvgPathImage` 顺带修复 Android 缺 `PIL` Bug）、`R-L05`（`DownloadListener` 校验 `port > 0` / `path != null` + 捕 `ActivityNotFoundException`，`android_runtime.py` 令牌鉴权前置至最外层 WSGI 中间件） | 不破坏 `build_tools/build_android.py` 打包与 `RuntimeSmokeTest.java`；`MemberBenefitsV8` 内存上限触发时 `terminateExecution()` 不令 JVM 崩溃 | Python 侧模拟 `ANDROID=True` 与 mock Java 桥单测 + Android Gradle 编译与 `androidTest`（由用户在打包阶段按需执行） |

---

## 六、原报告 `S-03` 跳过确认与不可触碰边界

经源码实证，原报告 **`S-03`** 涉及代码保持原样未动：[`workspace/network_access.py`](../workspace/network_access.py#L15-L38)（`classify_access_host(allow_domains=True)`）、[`network_access.py`](../workspace/network_access.py#L282)（默认全网卡 `ipv4: True, ipv6: True`）、[`workspace/access_security.py`](../workspace/access_security.py#L62-L75)（全局共享错密冷却）、[`access_security.py`](../workspace/access_security.py#L127-L128)（非回环首次设密）、[`docker-compose.yaml`](../docker-compose.yaml#L11-L14)（默认 `0.0.0.0`）。

**实施 `R-C04`、`R-H17`、`R-M17` 时必须严格遵守以下 7 条禁区，不得顺带触动 `S-03`**：
1. 不得收紧 `classify_access_host()` 的域名允许策略（保持 `allow_domains=True` 及既有单测通过）。
2. 不得修改 `workspace/network_access.py` 或 `docker-compose.yaml` 的默认 `0.0.0.0` / `::` 监听配置。
3. 不得禁止非回环地址的首次 `/api/access/password` 设密流程（`R-M17` 的 CSRF 令牌须通过 `/access` 与 `/api/csrf` 正常支持远端首次设密）。
4. 不得修改 `AccessSecurity._verify()` 的全局共享错密冷却机制。
5. `R-C04` 仅移除 `workspace/platform_manager.py:238-252` 中的 Docker `Host` + `peer.is_private` 提权分支。
6. `R-H17` 仅收窄 `workspace/access_security.py:117-122` 中 `/_desktop/*` 的免会话放行范围。
7. `R-M17` 的精确 `Origin` 校验（`origin != request.host_url.rstrip('/')`）对合法域名/DDNS/反代（只要同协议同主机）保持完全兼容。

---

## 七、已获用户确认的 5 项设计决策（已定稿）

> 以下 5 项涉及默认行为或架构边界的设计决策均已获用户确认（遵循 [`AGENTS.md`](../AGENTS.md#L3)「低概率防御先征求同意」），作为后续代码实施的定稿约束：

1. **决策 A（`R-C04` Docker 插件管理策略 · 已确认）**：彻底移除 Docker 下伪造 `Host`+`peer.is_private` 的提权分支；Docker 桥接部署默认禁用 Web 端插件上传/导出/移除，改由宿主机挂载 `/data/activity-plugins` 或 CLI 管理。
2. **决策 B（`R-M18` 插件 Ed25519 验签默认策略 · 已确认）**：默认切换为 **fail-closed**（未配置官方公钥时拒绝 Web 上传未签名插件，本地开发调试须显式设 `LINGXI_ALLOW_UNSIGNED_PACKAGES=1`，且任何情况下禁止未签名包覆盖内置活动 ID）。
3. **决策 C（`R-M16` `index-private-web_a54cc0c.js` 校验策略 · 已确认）**：先将其迁入隐藏 `/static/coupon-risk.html` iframe（`sandbox="allow-scripts allow-same-origin"`）+ 严格 MIME/`sandbox` CSP + 去除本机 `Origin`/`Referer` 外泄，并在代码中预留 SHA-256 强校验配置，待后续实网核对官方稳定哈希后再固化启用。
4. **决策 D（`R-M27` 超大文件拆分边界 · 已确认）**：Wave 2E 仅完成高收益、低风险的线程池收敛（`recharge/app.py:411` 封顶 `8` + `feature_runtime` 常规后台共享有界池 16 线程，保持抢购池独立与 `LingxiScheduler` 1–1024 可配置并发），将 `app.py`（1,564 行）与 5 个 >1,000 行 TSX 文件的结构拆分留作独立后续重构 PR，不与安全/并发修复耦合。
5. **决策 E（`R-M30` 保留 `static/` 目录 · 已确认）**：**完整保留 `static/` 不裁剪**（保护 25 个运行期刚需文件与 30 个回滚/测试文件），仅在 Docker 侧移除 `Pillow`（约 10–15 MB，同时顺带修复 Android 淘宝二维码缺 `PIL` Bug）、`desktop.py`、根 `package*.json` 与 Docker 侧 `wheel-0.0.8/`。

---

## 八、P0 优先级修复详细实施规范（Wave 0 · 6 项）

> **Wave 0 目标**：第一时间消除生产 100% 必现崩溃、全形态停机崩溃、前端无限死循环、Docker RCE 绕过、主账号异常清库以及 Docker 冒烟必败 6 项阻断级问题。

### P0-1 · `R-C01`：`NetAge._sanitize_exchange` 漏写 `@staticmethod` 致网龄提交/探测 100% `TypeError` 崩溃且泄露凭据
- **源码核实与涉及文件**：**已证实**。[`features/net_age/service.py`](../features/net_age/service.py#L288-L303)、[`service.py`](../features/net_age/service.py#L663-L691)、[`service.py`](../features/net_age/service.py#L748-L830)、[`activities/coc_client.py`](../activities/coc_client.py#L154-L160)、[`coc_client.py`](../activities/coc_client.py#L324-L327)、[`coc_client.py`](../activities/coc_client.py#L374-L378)、[`tests/test_net_age.py`](../tests/test_net_age.py#L23)。
- **根本原因**：
  1. `service.py:288` 定义 `def _sanitize_exchange(value):` 缺失 `@staticmethod`，而 L303 通过实例 `self._sanitize_exchange(exchange)` 调用，传入 2 个位置参数 100% 抛 `TypeError`。该调用位于 `probe_flow()`（L691）和 `_submit()`（L815）的 `finally:` 块且生产环境 `self.storage` 非空，直接覆盖正常返回并跳过 L817–830 官方订单状态回查。
  2. `_sanitize_exchange` 的 `sensitive` 键集漏掉 `coc-aurora`、`coc-meteor`、`accesstoken`、`smscode`、`risktoken`，且未脱敏 `claim.cookies` 数组中形如 `{'name': 'User-Token', 'value': '...'}` 的 `value` 字段。
  3. 既有单测 `tests/test_net_age.py:23` 传入 `storage=None` 绕过了持久化分支。
- **修复方法**：
  1. 为 `NetAge._sanitize_exchange` 补齐 `@staticmethod`（或提为模块级纯函数 `_sanitize_exchange`）。
  2. 扩展敏感键集（小写匹配）：`{'cookie', 'set-cookie', 'user-token', 'authorization', 'phone', 'mobile', 'token', 'coc-aurora', 'coc-meteor', 'accesstoken', 'smscode', 'risktoken', 'jsessionid', 'uid'}`；对 `isinstance(value, dict)` 若同时包含 `'name'` 与 `'value'`（cookie 结构），将 `'value'` 脱敏为 `f'[redacted len={len(str(v))}]'` 仅保留名称与长度，同时对嵌套字符串（如 `jsonExtParam` 中含 `smsCode`/`accessToken`）做键名脱敏。
- **回归测试**：在 `tests/test_net_age.py` 与 `tests/test_audit_regressions.py` 新增**非空 `DatabaseLoginStorage`** 的 `probe_flow()` 与 `_submit()` 端到端测试：验证正常完成并执行订单回查，再从 SQLite 读回 `net-age-crypto:<login_id>` 断言绝不含原始 `User-Token`、`coc-aurora`、`coc-meteor`、`smsCode`、`accessToken`、`Cookie` 明文。
- **验收标准**：`NetAge(..., storage=real_storage)` 执行探测与提交零 `TypeError`；订单回查正常执行；落盘诊断 JSON 无任何原始凭据或验证码明文。

### P0-2 · `R-C02`：`ContinuousCheckin.__init__` 属性 `self.shutdown` 遮蔽 `shutdown()` 方法致全形态停机必崩并泄漏线程池
- **源码核实与涉及文件**：**已证实**。[`recharge/checkin.py`](../recharge/checkin.py#L88-L108)、[`recharge/checkin.py`](../recharge/checkin.py#L218-L220)、[`recharge/scheduler.py`](../recharge/scheduler.py#L166-L175)、[`app.py`](../app.py#L1554-L1564)、[`desktop.py`](../desktop.py#L158-L179)、[`workspace/clients/android_runtime.py`](../workspace/clients/android_runtime.py#L36-L43)、[`features/checkin/beans.py`](../features/checkin/beans.py#L298-L299)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L769-L773)、[`features/star_day/auth.py`](../features/star_day/auth.py#L53)、[`features/star_day/sms.py`](../features/star_day/sms.py#L37-L42)。
- **根本原因**：
  1. `recharge/checkin.py:91` `self.shutdown = shutdown`（`Event`/`None`）覆盖了 L106 `def shutdown(self):`，导致 `ClaimScheduler.stop()` 调用 `self.daily.shutdown()` 必抛 `TypeError: 'Event' object is not callable`。
  2. 停机异常中断 `desktop.py:167-170`（跳过 `server.close()`、`control_file.unlink()`、`lock.close()` 并误弹「客户端启动失败」错误框）、`app.py:1563-1564`（跳过 `server.close()`）与 `android_runtime.py:41-43`（跳过 `_server.close()`），同时泄漏 4 线程 `wed-checkin` 池。
  3. `CheckinBeans.shutdown()` 全仓零调用；`StarDayScheduler.shutdown()` 未遍历关闭 `self.sessions.clients` 与 `self.sms.pending` 缓存的 `Session`。
- **修复方法**：
  1. 将 `recharge/checkin.py:91,218-219` 属性改名为 `self._shutdown_event`。
  2. 在 `CheckinScheduler.shutdown()` 中同步调用 `if self.beans is not None: self.beans.shutdown()`（或在 `app.py`/`desktop.py`/`android_runtime.py` 停机序列中统一调用 `checkin_beans.shutdown()`，优先随 `CheckinScheduler.shutdown()` 收口避免三端漏调）。
  3. 为 `StarDaySessionCache` 与 `StarDaySmsLogin` 补 `close()` 方法（持锁遍历关闭并清空 `self.clients`/`self.pending`），由 `StarDayScheduler.shutdown()` 调用。
  4. `desktop.py`、`app.py`、`android_runtime.py` 停机 `finally` 对各子组件停机加以隔离日志记录，确保 `server.close()`、`control_file.unlink()`、`lock.close()` 永远执行。
- **回归测试**：在 `tests/test_audit_regressions.py` 与 `tests/test_wednesday_checkin.py` 新增真实 `create_app(enable_recharge=True)` 全量启动+停机测试，验证 `ContinuousCheckin(..., shutdown=Event()).shutdown()`、`ClaimScheduler.stop()`、`CheckinScheduler.shutdown()`、`StarDayScheduler.shutdown()` 零异常且关闭所有缓存 `Session` 与线程池。
- **验收标准**：Web 服务端、Windows 桌面托盘、Android 前台服务三端正常退出零 `TypeError`、零误弹窗、零残余控制文件与会话句柄泄漏。

### P0-3 · `R-C03`：`CouponsPage` 内联回调 + 后端 401 附带 `account` 致 `CouponUseModal` 遇 `LOGIN_REQUIRED` 无限死循环
- **源码核实与涉及文件**：**已证实**。[`web/src/pages/coupons/CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx#L133-L151)、[`CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx#L958-L982)、[`web/src/pages/coupons/CouponUseModal.tsx`](../web/src/pages/coupons/CouponUseModal.tsx#L255-L550)、[`app.py`](../app.py#L377-L386)、[`web/src/test/auditRegressions.test.tsx`](../web/src/test/auditRegressions.test.tsx#L31-L77)。
- **根本原因**：`app.py:385` 对含 `login_id` 的 401 `CouponError` 附带 `account` → `CouponUseModal:482` 调 `onApplyAccount` → `CouponsPage:136` `setAccounts(prev => prev.map(...))` 恒建新数组重渲染父组件 → L962–981 重建 5 个内联箭头函数 → `CouponUseModal` 4 个 `useCallback` 重建 → L505 主 `useEffect` 重跑，自增 `generationRef`、清空 `reloginResume(null)` 并立即重发 `/api/coupons/use/prepare` 死循环；且父级任意提醒/待支付状态更新也会重跑 L505 中断用户输入短信或查看付款码。既有单测因孤立挂载且 401 mock 缺失 `account` 漏测。
- **修复方法**：
  1. 在 `CouponUseModal.tsx` 中用 `callbacksRef = useRef({ onClose, onSuccessToast, onApplyAccount, onOrderClosed, onOrderStatusUpdated })` 在每轮 render 同步更新，所有内部 `useCallback` 统一通过 `callbacksRef.current.*` 调用，不再将 5 个外部回调放入 `useCallback` 依赖数组；L505 初始化 `useEffect` 仅依赖 `[mode]`（利用稳定的内部回调或 ref 调用）。
  2. 在 `CouponsPage.tsx` 中将传给 `CouponUseModal` 的 5 个回调全部用 `useCallback` 稳定化，且 `applyAccount` 在对象内容未实质变化时（`revision`/`status`/`checked_at`/`message` 均未变）直接返回原 `prev` 数组引用，避免无效重渲染。
- **回归测试**：在 `web/src/test/auditRegressions.test.tsx` 新增 **`CouponsPage` + `CouponUseModal` 父子联动集成测试**：模拟 `/api/coupons/use/prepare`（及 `payment`/`locked`/`status`）返回 `401 { code: 'APP_LOGIN_REQUIRED', account: { ... } }`，断言请求总数严格为 `1`（零循环）；另测支付/短信输入期间父组件状态刷新不重置弹窗内部状态。
- **验收标准**：真实父子集成路径下 401 仅发起 1 次请求并停在重登提示；父级刷新零打断支付/短信流程。

### P0-4 · `R-C04`：Docker 环境下 `is_local_management()` 信任可伪造 `Host` 头与 `peer.is_private` 致插件上传 RCE
- **源码核实与涉及文件**：**已证实**。[`workspace/platform_manager.py`](../workspace/platform_manager.py#L238-L260)、[`platform_manager.py`](../workspace/platform_manager.py#L272-L295)。
- **根本原因**：`platform_manager.py:241-251` 在容器环境下仅检查可控 `request.host`（`classify_access_host` 返回 `local_name=True`）+ `peer.is_private`（Docker 桥接/SNAT 下恒为真），即判定 `is_local_management() == True`。任意已登录远端/局域网客户端伪造 `Host: 127.0.0.1:5500` + `Origin: http://127.0.0.1:5500` 即可绕过全部限制上传任意未签名 Python ZIP 插件（下次启动执行任意代码）或删除/导出活动。
- **修复方法**（按已确认决策 A，严守 `S-03` 边界，不动 `AccessGate` 与 `docker-compose.yaml`）：
  1. 删除 `is_local_management()` 中 L241–251 信任 `request.host` 与 `peer.is_private` 的 Docker 提权分支，仅信任由 `AccessGate` 基于真实 TCP `remote_addr` 判定的 `request.environ.get('workspace.local_access', False)`；Docker 桥接网络下默认返回 `False`（禁用 Web 端插件上传/导出/移除，改由宿主机挂载 `/data/activity-plugins` 或 CLI 管理）。
- **回归测试**：在 `tests/test_audit_regressions.py` 与 `tests/test_activity_plugins.py` 模拟 `LINGXI_DOCKER=1`、`remote_addr='172.17.0.1'`、`workspace.local_access=False` 携带伪造 `Host: 127.0.0.1:5500` + `Origin: http://127.0.0.1:5500` 访问 `POST /api/platforms/packages`、`GET /api/platforms/<id>/package`、`POST /api/platforms/<id>/delete`，全部断言返回 `403`。
- **验收标准**：Docker 桥接网络下任何伪造 `Host`/`Origin` 请求均无法上传/导出/删除活动包；宿主机桌面/源码本机 `127.0.0.1` 管理功能保持正常。

### P0-5 · `R-C05`：主账号表 `unified.load_error` 异常时 `StarDayScheduler` 等 5 个调度器仍清空持久化任务与记录（统一方案 U1）
- **源码核实与涉及文件**：**已证实**。[`workspace/accounts/pool.py`](../workspace/accounts/pool.py)（U1）、[`app.py`](../app.py#L1177)、[`app.py`](../app.py#L1344-L1352)、[`app.py`](../app.py#L1441)、[`app.py`](../app.py#L1476)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L43)、[`star_day/scheduler.py`](../features/star_day/scheduler.py#L640-L664)、[`activities/daily_gold/scheduler.py`](../activities/daily_gold/scheduler.py#L57-L67)、[`daily_gold/scheduler.py`](../activities/daily_gold/scheduler.py#L353-L357)、[`activities/seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L508-L511)、[`recharge/scheduler.py`](../recharge/scheduler.py#L62-L81)、[`recharge/checkin.py`](../recharge/checkin.py#L109-L114)、[`activities/checkin_common/scheduler.py`](../activities/checkin_common/scheduler.py#L49)、[`features/checkin/scheduler.py`](../features/checkin/scheduler.py#L79)。
- **根本原因**：
  1. `StarDayScheduler.__init__`（L43）检查 `getattr(getattr(self.accounts, '__self__', None), 'load_error', '')`，对 `_AccountsView` 实例恒为 `False`；且 `StarDayScheduler.tick()`（L647–663）完全无 `load_error` 检查，首次 `tick()` 因 `selected` 为空即 `changed['jobs'].pop(job_id)` 清空所有 10:00 定时任务。
  2. `app.py:1177,1476` 向 `recharge` 与 `PlatformManager` 传入裸 `unified.public`；`DailyGoldScheduler`（`__init__` + `tick`）、`SevenDayScheduler.tick`、`ClaimScheduler._sync_automatic`、`ContinuousCheckin.snapshots` 均无 `load_error` 守卫，`WebCheckinScheduler.__init__`（L49）对绑定方法 `unified.public` 查 `getattr(self.accounts, 'load_error', '')` 也恒为 `False`。
- **修复方法（U1）**：
  1. 在 `workspace/accounts/pool.py` 新增 `accounts_load_error(accounts)`（同时兼容 `_AccountsView`、绑定方法 `unified.public` 及自定义 provider）。
  2. `app.py:1177,1476` 统一以 `_AccountsView(unified.public)` 传入 `recharge` 与 `PlatformManager`。
  3. 全部 7 处调度器接入 `accounts_load_error(self.accounts)`：
     - `StarDayScheduler.__init__` 与 `tick()`（`accounts_load_error` 为真时直接返回不裁剪、不弹 job）；
     - `DailyGoldScheduler.__init__` 与 `tick()`（跳过 L59–60 与 L355–357 裁剪）；
     - `SevenDayScheduler.tick()`（跳过 L510–511 裁剪）；
     - `ClaimScheduler._sync_automatic()`（L62 增加 `or accounts_load_error(self.shared_accounts)` 直接返回）；
     - `ContinuousCheckin.snapshots()`（L112 在 `not accounts_load_error(self.accounts)` 且 `(known or not self.data['records'])` 时才裁剪）；
     - `CheckinScheduler.__init__` 与 `WebCheckinScheduler.__init__` 统一切换调用 `accounts_load_error(self.accounts)`。
- **回归测试**：在 `tests/test_audit_regressions.py` 构建带真实 SQLite 持久化任务的全部 6 个调度器，模拟 `unified.load_error = '加密账号内容无效'`（`public()` 返回 `[]`）执行初始化 + 多次 `tick()`/`_sync_automatic()`/`snapshots()`，断言所有定时任务、防重标记与历史记录 100% 完好保留。
- **验收标准**：主账号表读取失败保护态下，全平台无任何调度器清空持久化配置或防重记录。

### P0-6 · `R-H18`：`build_tools/smoke_docker.py` 仍调用已移除的 `node` 与 `@napi-rs/canvas` 致 Docker 冒烟 100% 失败
- **源码核实与涉及文件**：**已证实**。[`build_tools/smoke_docker.py`](../build_tools/smoke_docker.py#L98-L101)、[`Dockerfile`](../Dockerfile#L9-L40)。
- **根本原因**：`Dockerfile` 运行镜像已移除 Node.js 与 `node_modules`，但 `smoke_docker.py:98-101` 仍执行 `subprocess.run(['node', '--input-type=module', '-e', 'import { createCanvas } from "@napi-rs/canvas"...'])`，容器冒烟 100% 抛 `FileNotFoundError`。
- **修复方法**：将 `smoke_docker.py:98-101` 替换为纯 Python 运行时冒烟断言：验证 `activities.net_age_surprise_protocol` 纯 Python Wheel 加密、`features.member_benefits.risk_runtime._run_wheel_python` 可正常导入运行，以及 `py_mini_racer` V8 引擎能正常初始化执行基础脚本（无需外网），并断言容器内已无 `node` 二进制（确认镜像瘦身未回退）。（注：Wave 2C 落 `R-M17` 时同步更新 `smoke_docker.py:55-59` 携带 `X-CSRF-Token`。）
- **回归测试**：本地 `.venv/bin/python` 校验冒烟片段逻辑，Docker 环境执行 `python3 build_tools/smoke_docker.py`（全流程含重启持久化验证）。
- **验收标准**：`smoke_docker.py` 在无 Node 运行时的生产 Docker 镜像中 100% 通过。

---

## 九、P1 优先级修复详细实施规范（Wave 1A–1D · 20 项）

> 按「1A 前端高危交互与安全 → 1B 后端状态机与会话隔离 → 1C 存储/密钥/权限/凭据竞态与本机边界 → 1D 性能热路径」4 个有序子波次实施，确保基座先于上层、无热点文件冲突。

### Wave 1A · 前端高危交互与安全（5 项：`R-H01`~`R-H05`）

#### P1-1 · `R-H01`：`MobileRightsPage` 写处理器未同步 `busyRef` 致后置刷新 100% 跳过（统一模式 U8）
- **源码核实与涉及文件**：**已证实**。[`web/src/pages/mobile-rights/MobileRightsPage.tsx`](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L107-L129)、[`MobileRightsPage.tsx`](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L155-L235)、[`MobileRightsPage.tsx`](../web/src/pages/mobile-rights/MobileRightsPage.tsx#L302-L473)。
- **根本原因**：`busyRef.current = busy` 仅在 render 期更新，`updateBusy` 在延迟函数式 `setBusy(prev => ...)` 中更新 ref。`handleClaimRights`（L336–337）、`handleClaimPoints`（L457–460）、`handleTrack`（L344–395）、`handleYouthAction`（L401–441）调用裸 `setBusy(... '')` 后立即同步 `await queryKind(...)`，此时 `busyRef.current[kind]` 仍为旧值 `'claim'`，被 L155 守卫 100% 拦截，导致权益表不刷新、AI 豆余额被清空后永久显示 `—`；且渲染前连击可绕过入口防重（如重复发送新青年短信）。
- **修复方法**：
  1. 移除 render 期 `busyRef.current = busy` 覆写，封装同步写入函数 `setBusyKind(kind, value)`（同步构造新对象写入 `busyRef.current = next; setBusy(next)`）及 `resetBusy()`（供 `selectAccount` 使用）。
  2. 4 个写处理器入口守卫统一改为检查 `busyRef.current[kind]`，所有状态切换统一调用 `setBusyKind`（同步将 `claimedAmount` 镜像到 ref 以便错误文案读取最新值）。
- **回归测试**：Vitest 中测试 `handleClaimRights` / `handleClaimPoints` 领取完成后**不推进定时器**即发起后续 `GET /api/mobile-rights/query` 与 `points-query` 并更新 UI；同步连击两次 `handleYouthAction('sms')` / `handleTrack` 仅发 1 次 POST。
- **验收标准**：领取权益与 AI 豆后页面立即刷新真实最新数据；连击不发重复非幂等写请求。

#### P1-2 · `R-H02`：`PlatformsPage` 管理写操作 `finally` 中 `refreshPlatforms()` 因 `featuresWorkingRef` 滞后 100% 跳过（统一模式 U8）
- **源码核实与涉及文件**：**已证实**。[`web/src/pages/platforms/PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx#L159-L166)、[`PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx#L293-L378)。
- **根本原因**：`featuresWorkingRef.current = featuresWorking` 仅在 render 期同步。`handleSaveOrder`、`handleToggleFeature`、`handleImportPackage`、`handleConfirmDelete` 在 `finally` 同步调用 `setFeaturesWorking(false); await refreshPlatforms();` 时 `featuresWorkingRef.current` 仍为 `true`，被 L163 守卫 100% 跳过。
- **修复方法**：移除 render 期覆写，新增 `setFeaturesWorkingSync(v)` 同步更新 `featuresWorkingRef.current = v` 与 `setFeaturesWorking(v)`；4 个写处理器入口改判 `if (featuresWorkingRef.current) return;` 并全程使用 `setFeaturesWorkingSync`（从 `useCallback` 依赖移除 `featuresWorking`）。
- **回归测试**：Vitest 测试排序保存、功能开关切换、插件导入、永久删除 4 个操作完成后立即触发 `fetchPlatforms` 与 `fetchFeatures` 并刷新视图。
- **验收标准**：4 类平台管理操作结束后零延迟刷新最新平台与功能开关状态，连击不重复提交。

#### P1-3 · `R-H03`：`/accounts?return=...` 点段/协议相对路径开放重定向漏洞（统一方案 U8）
- **源码核实与涉及文件**：**已证实**（Node 24 实测 `/a/..//example.com` -> `//example.com`、`/\127.0.0.1:5500//evil.com/phish` -> `//evil.com/phish`）。[`web/src/pages/accounts/AccountsPage.tsx`](../web/src/pages/accounts/AccountsPage.tsx#L5-L16)、[`web/src/components/AccountManagerCore.tsx`](../web/src/components/AccountManagerCore.tsx#L793-L797)、[`web/src/entries/access.tsx`](../web/src/entries/access.tsx#L15-L33)、[`static/access.js`](../static/access.js#L7-L16)。
- **根本原因**：`parseSafeReturnUrl` 仅检查 `raw.startsWith('/') && !raw.startsWith('//')` 及 `parsed.origin === window.location.origin`，未拦截反斜杠与点段归一化后变为 `//host` 的 `parsed.pathname`，也未过滤 ASCII 控制字符。
- **修复方法（U8）**：
  1. 在 `web/src/core/url.ts`（归属 `workspace-core` 分包，保持 `/access` 零 `antd`）新增 `parseSafeInternalPath(raw, disallowPaths)`：拒绝空值、`/[\u0000-\u001f\u007f]/`、非 `/` 开头、`//`、`/\` 及任意 `\`；经 `new URL(raw, window.location.origin)` 归一化后强制校验 `parsed.origin === window.location.origin`、`parsed.pathname.startsWith('/')`、`!parsed.pathname.startsWith('//')` 且不在 `disallowPaths`。
  2. `AccountsPage.tsx` 导出 `parseSafeReturnUrl` 委托 `parseSafeInternalPath(raw, ['/accounts'])`；`entries/access.tsx` 的 `resolveDestination` 委托 `parseSafeInternalPath(raw, ['/access']) ?? '/'`；`static/access.js` 同步补控制字符与反斜杠校验。
- **回归测试**：Vitest 用例覆盖 `/a/..//example.com`、`/\127.0.0.1:5500//evil.com/phish`、`/a/..///evil.com`、`/\example.com`、`//evil.com`、`/\t/evil.com`、`/foo\r\nbar`、`/accounts` 及合法 `/coupons?state=available#top`；挂载 `AccountsPage` 验证恶意 `return` 不渲染「返回原页面」链接。
- **验收标准**：全部绕过向量均被拒绝；`/access` 构建产物保持零 `antd`（`tests/test_ui_assets.py` 通过）。

#### P1-4 · `R-H04`：`recharge.ts` 非幂等写请求遇 `403 CSRF_REJECTED` 未清过期令牌缓存（统一方案 U7）
- **源码核实与涉及文件**：**已证实**。[`web/src/api/recharge.ts`](../web/src/api/recharge.ts#L105-L114)、[`recharge.ts`](../web/src/api/recharge.ts#L189-L211)、[`recharge.ts`](../web/src/api/recharge.ts#L244-L275)。
- **根本原因**：`runRechargeNow`、`cancelRechargeSchedules`、`runRechargeCheckin(..., true)`、`saveRechargeCheckinSettings` 未开启 `retryCsrfOnIdempotent`；遇 `403 CSRF_REJECTED` 时未清空 `cachedCsrfToken` 与 `<meta name="csrf-token">`，后续用户再次点击永远复用失效令牌直至整页刷新。
- **修复方法**：新增 `clearCsrfCache()` 清零 `cachedCsrfToken = null` 并清空 DOM `meta[name="csrf-token"].content = ''`。凡 `response.status === 403 && payload.code === 'CSRF_REJECTED'` 一律立即调用 `clearCsrfCache()`：若 `retryCsrfOnIdempotent === true` 则同步刷新并重试 1 次；若为非幂等写请求则仅触发 `void refreshCsrfToken(base).catch(() => {})` 预热新令牌供下次用户手动点击使用，**绝不自动重放写请求**。
- **回归测试**：Vitest 模拟 `runRechargeNow`/`saveRechargeCheckinSettings`/`runRechargeCheckin(id, true)` 首次返回 `403 CSRF_REJECTED`：断言 POST 仅发 1 次、抛出 `ApiError(403, 'CSRF_REJECTED')`、后台拉取新令牌，第二次手动调用携带新令牌成功。
- **验收标准**：非幂等写请求永不自动重放，且遇 `CSRF_REJECTED` 后二次点击即可恢复成功。

#### P1-5 · `R-H05`：`LingxiTasksPage` 2 秒轮询导致 `BatchAdjustModal` 用户输入每 2 秒被清屏
- **源码核实与涉及文件**：**已证实**。[`web/src/pages/lingxi-tasks/LingxiTasksPage.tsx`](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx#L155-L157)、[`LingxiTasksPage.tsx`](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx#L220-L223)、[`web/src/pages/lingxi-tasks/TaskModals.tsx`](../web/src/pages/lingxi-tasks/TaskModals.tsx#L402-L418)。
- **根本原因**：2 秒轮询更新 `tasks` 致 `selectedTasks` 每次产生新数组引用，触发 `BatchAdjustModal` 的 `useEffect(..., [open, tasks])` 每 2 秒清空所有勾选框与输入内容。
- **修复方法**：在 `BatchAdjustModal` 内通过 `tasksRef.current = tasks` 读取最新选中项，将初始化 `useEffect` 依赖收敛为 `[open]`（仅在弹窗由关闭转为打开时初始化一次表单）。
- **回归测试**：Vitest 挂载打开的 `BatchAdjustModal`，勾选「修改定制内容」并输入文本，以克隆的新 `tasks` 数组重渲染 3 次，断言表单勾选与输入文本完整保留；关闭再打开后正常重置。
- **验收标准**：批量调整弹窗在后台轮询期间输入零丢失。

---

### Wave 1B · 后端状态机、并发释放、会话隔离与卡券回归（6 项：`R-H06`~`R-H10`, `R-M01`）

#### P1-6 · `R-H06`：星动日清旧 `sign_key` 放错 `elif`，且 `signin()`/`claim()` 先于清标记调 `before_submit`
- **源码核实与涉及文件**：**已证实**。[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L405-L455)、[`star_day/scheduler.py`](../features/star_day/scheduler.py#L524-L535)、[`features/star_day/client.py`](../features/star_day/client.py#L264-L296)。
- **根本原因**：
  1. `scheduler.py:524-535` 清除未确认 `sign_key` 位于 `if result.get('month_claimed') is True ...` 后的 `elif` 中，本月已领权益的账号当日签到超时后永远无法清除 `sign_key`。
  2. `client.signin()`/`claim()` 在 `_inspect` 官方确认 `today_state == 'pending'` / `month_claimed is False` 后直接调 `before_submit`，先于调度器 L528–535 清标记，首次重试直接被旧未确认 `submitted` 拦成 `unknown`。
- **修复方法**（保持既有 Mock `Client` 签名零破坏）：
  1. `scheduler.py:524-535` 将 `benefit_key` 与 `sign_key` 处理拆为两个独立 `if` 块，并改为判定 `key not in submitted` 与 `not entry.get('confirmed')`。
  2. 在 `_perform` 定义闭包 `clear_submit(action, period)`（持 `self.lock` 仅删除 `key not in submitted` 且 `not confirmed` 的旧标记并 `_commit`），以属性方式绑定 `client.clear_submit = clear_submit`（与 L427–428 `client.allow_login`/`client.prepare_time` 风格一致，避免破坏 `tests/test_star_day.py` 中的 Mock `Client` 签名）。
  3. `StarDayClient.__init__` 默认 `self.clear_submit = None`；`signin()` 与 `claim()` 在 `_inspect` 明确确认未完成且具备资格后、`before_submit` 之前调用 `if self.clear_submit: self.clear_submit(...)`。
- **回归测试**：新增用例覆盖：① 本月 `month_claimed=True` 且存在未确认 `sign_key` 的账号可清除 `sign_key` 并恢复当日签到；② 真实 `StarDayClient.signin()`/`claim()` 在 `_inspect` 确认未完成时单次调用即可清除未确认旧标记并提交，同时对 `confirmed=True` 标记绝不误删；③ `tests/test_star_day.py` 与 `tests/test_star_day_recurring.py` 全量通过。
- **验收标准**：超时后官方确认未签/未领的账号可在单次重试恢复，且已确认成功记录永不重复提交。

#### P1-7 · `R-H07`：`mobile_rights` 写/验证忙态接入 `app_verification_busy` 与 `maintain_login`（防自锁拆分，统一方案 U4）
- **源码核实与涉及文件**：**已证实**。[`app.py`](../app.py#L124-L132)、[`app.py`](../app.py#L794)、[`app.py`](../app.py#L857)、[`app.py`](../app.py#L1220-L1244)、[`app.py`](../app.py#L1450-L1457)、[`features/mobile_rights/__init__.py`](../features/mobile_rights/__init__.py#L84-L102)、[`features/mobile_rights/__init__.py`](../features/mobile_rights/__init__.py#L144-L147)。
- **根本原因**：`app_verification_busy` 与 `maintain_login` 均遗漏 `mobile_rights`，导致后台续期/重登可能打断权益领取或新青年短信验证；同时核实 `_context()`（L92）先将 `login_id` 加入 `self.pending` 再回调 `recover_activity_identity()`（L102），直接将 `busy_login` 加入 `app_verification_busy` 会导致自锁；且 `tests/test_mobile_rights.py:242` 要求 `busy_login` 包含 `self.pending`。
- **修复方法**：
  1. `MobileRightsManager` 新增 `verification_busy(self, login_id)`（持 `self.lock` 仅检查 `bool(context and (context.writing or context.youth._selected is not None))`，**不含 `self.pending`**）；`busy_login(self, login_id)` 复用为 `login_id in self.pending or self.verification_busy(login_id)`。
  2. `app.py:124-128` `app_verification_busy` 追加 `or app.extensions['mobile_rights'].verification_busy(login_id)`。
  3. `app.py:1220-1244` `maintain_login` 追加 `if app.extensions['mobile_rights'].busy_login(saved.id): return False`。
- **回归测试**：① `writing > 0` 或 `youth._selected` 非空时，`maintain_login`、重登、发短信、`recover_activity_identity`、`refresh_app_credentials` 全部受阻返回忙碌/跳过；② `_context()` 处于 `self.pending` 期间调用 `recover_activity_identity()` 不自锁且仍阻塞 `maintain_login` 与退登；③ `tests/test_mobile_rights.py` 全通过。
- **验收标准**：新青年短信与权益写入期间共享 APP 会话不被后台维护挤掉，且建连按需恢复零自锁。

#### P1-8 · `R-H08`：`MonthlyCouponScheduler._perform` 释放顺序与补刷传 `manual=False` 被拦截（统一方案 U5）
- **源码核实与涉及文件**：**已证实**。[`features/monthly_coupon/scheduler.py`](../features/monthly_coupon/scheduler.py#L192-L212)、[`monthly_coupon/scheduler.py`](../features/monthly_coupon/scheduler.py#L332-L352)。
- **根本原因**：
  1. `finally` L334 存在多余死代码 `record = self.data['accounts'][login_id]`（未初始化即 `KeyError`），且 L341 `_commit(changed)` 先于 L342–343 `running.discard`/`executing.discard`，落盘失败即永久锁死账号。
  2. L352 补刷传 `manual=False` 被刚写入的未来 `next_run_at` 或 `max_retries` 拦截，丢弃刷新期间到达的登录恢复通知。
  3. **既有测试约束**：不可在 `_queue` 全局放行 `execute=False` 跳过 `next_run_at`（`tests/test_monthly_coupon_scheduler.py:265,279,291` 明确校验 `status()` 受退避节流），且不可绕过 `NOT_ELIGIBLE`/`ACTIVITY_CLOSED` 的 `retry_at` 每日一次冷却。
- **修复方法**：
  1. 删除死代码 L334；在 `with self.lock:` 内用独立 `try: ... finally:` 包裹 `_commit(changed)`，保证 `running.discard`、`executing.discard`、`checked[login_id]` 及弹出 `pending_execute`/`pending_refresh` 无条件执行，同时读取是否存在未到期的 `retry_at`。
  2. L352 仅在 `pending_refresh` 为真且无未到期 `retry_at` 时调用 `self._queue(login_id, execute=False, manual=True)`。
- **回归测试**：① `_commit` 抛 `LoginStorageError` 后 `running`/`executing` 必被清空；② 执行失败写入 `next_run_at` 期间到达登录恢复通知时接续补刷 1 次 `inspect()`；③ `NOT_ELIGIBLE` 账号不绕过 `retry_at`；④ `test_monthly_coupon_scheduler.py` 全通过。
- **验收标准**：落盘异常零永久锁死，登录恢复通知零丢弃，且每日一次资格冷却与 `status()` 节流不破。

#### P1-9 · `R-H09`：`recharge` 退登遇子模块忙碌返回 HTTP 500 及 `CheckinBeans` 缺忙碌前置校验（统一方案 U4）
- **源码核实与涉及文件**：**已证实（范围扩展）**。[`app.py`](../app.py#L935-L1028)、[`app.py`](../app.py#L1096-L1138)、[`features/checkin/beans.py`](../features/checkin/beans.py#L279-L297)、[`recharge/app.py`](../recharge/app.py#L127-L129)、[`recharge/app.py`](../recharge/app.py#L377-L389)。
- **根本原因**：
  1. `forget_locked_app_login`（`app.py:1106,1108,1110`）抛出 `StarDayError`/`MonthlyTaskError`/`CheckinTaskError`，但 `recharge/app.py` 仅注册 `@app.errorhandler(ActivityError)`，致 `POST /recharge/api/logout` 直接返回 500。
  2. **额外发现**：`CheckinBeans` 无 `busy_login()` 方法且未加入 `logout_busy_error`，运行 AI 豆任务时退登会在已清理 10 个模块后抛未捕获 `CheckinError(409)` 导致主应用与 `/recharge` 双双 500；其余蓝图级异常（`MemberBenefitsError`/`ServicesError`/`CocError`/`SevenDayError` 等）在并发 `forget()` 竞态下同理。
- **修复方法（与 `R-M05`/`R-M14` 退登块协同）**：
  1. `CheckinBeans` 新增 `busy_login(self, login_id)`（`with self.lock: return login_id in self.running`），并加入 `logout_busy_error`。
  2. `forget_locked_app_login` 统一在 `phone_lock` 内复用 `logout_busy_error(saved)`（外加聊天锁校验），一律 `raise ActivityError(msg, code, 409)`（消除 L1106/1108/1110 三种非 `ActivityError` 异常及重复代码）。
  3. `clear_login_states` 对子模块 `.forget()` 抛出的 409 领域忙碌异常统一转为 `ActivityError(..., 409)`、`LoginStorageError` 转为 `ActivityError(..., 'STORAGE_ERROR', 503)`，主应用退登路由捕获 `ActivityError` 返回对应状态码 JSON。
- **回归测试**：在 `star_scheduler`、`monthly_scheduler`、`checkin_scheduler`、`checkin_beans`、`mobile_rights`、插件任一忙碌时分别请求 `POST /recharge/api/logout` 与 `POST /api/logins/logout`，均返回 HTTP 409 JSON 且不破坏未退登账号状态。
- **验收标准**：主应用与 `/recharge` 退登接口对所有子模块忙碌态 100% 返回规范 HTTP 409 JSON，零 HTTP 500。

#### P1-10 · `R-H10`：`WebCheckinScheduler` / `SevenDayScheduler` / `StarDayScheduler` 释放 `running` 晚于 `_commit` 及漏检 `busy_login`（统一方案 U5）
- **源码核实与涉及文件**：**已证实**。[`activities/checkin_common/scheduler.py`](../activities/checkin_common/scheduler.py#L200-L267)、[`activities/seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L119-L132)、[`seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L414-L426)、[`seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L510-L511)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L424-L552)。
- **根本原因**：3 个调度器均在 `_commit` 后才 `running.discard`（其中 `WebCheckinScheduler._perform` 与 `StarDayScheduler._perform` 甚至未包在 `finally:` 中）；`SevenDayScheduler.forget()` 与 `tick:510-511` 未检查 `busy_login`，并发删号可在 `_work` 触发 L419 `KeyError` 跳过释放导致永久锁死。
- **修复方法**：
  1. `WebCheckinScheduler._perform` 与 `StarDayScheduler._perform` 全函数体包入 `try: ... finally:`，且在最内层 `finally` 无条件执行 `with self.lock: self.running.discard(login_id)`（`checkin_common` L201 `executor.submit` 同步补 `except RuntimeError:` 释放）。
  2. `SevenDayScheduler.forget()` 在 `with self.lock:` 内首行校验 `if self.busy_login(login_id): raise SevenDayError('该账号正在执行或等待短信验证，请完成后退出。', 'ACCOUNT_BUSY', 409)`；`tick:510-511` 增加 `if not self.busy_login(login_id):` 守卫；`_work()` `finally` 将 `client.close()` 与 `_commit(updated)` 各自包入内层 `try...finally` 确保 `running.discard` 必执行。
- **回归测试**：模拟 3 个调度器在 `_commit` 抛 `LoginStorageError` 后 `busy_login` 返回 `False`；测试 `SevenDayScheduler.forget()` 忙碌时抛 409 且 `tick()` 跳过运行中账号不致 `_work` 报 `KeyError`。
- **验收标准**：3 个调度器在任何异常路径下 `running` 集合零泄漏。

#### P1-11 · `R-M01`：卡券 H5 订单核对/取消在折扣/满减券上用实付比对面额误返 `409`
- **源码核实与涉及文件**：**已证实**。[`features/coupons/use.py`](../features/coupons/use.py#L115-L135)、[`features/coupons/_redemption.py`](../features/coupons/_redemption.py#L332-L367)、[`features/coupons/_orders.py`](../features/coupons/_orders.py#L68-L71)、[`features/coupons/_orders.py`](../features/coupons/_orders.py#L144-L148)、[`features/coupons/cashier_h5.py`](../features/coupons/cashier_h5.py#L239-L243)。
- **根本原因**：`_redemption.py:333` 提交面额 `choseMoney=choice['value']`（如 `'50'`），但 L366 仅持久化实付 `charge_amount=choice['payment']`（如 `'45.50'`）；`_orders.py:68,144` 将 `charge_amount` 传给 `cashier_h5` 与官方 `chargeChoseFee`（面额 `'50'`）比对，所有折扣/满减券必误返 `409 CASHIER_AMOUNT_MISMATCH`。同时 `charge_amount` 仍为 `_orders.py:236` 支付宝应付校验所必需，不可改写语义。
- **修复方法**：
  1. `_redemption.py:366` 持久化记录新增 `chose_amount=choice['value']`（保留 `charge_amount=choice['payment']` 与 `credit_amount=choice['credit']`）。
  2. `_orders.py:68` 与 L144–145 传给 `cashier_h5` 的 `expected_amount` 改为 `record.get('chose_amount') or record.get('charge_amount')`（完全向后兼容历史旧记录与赠送券）。
- **回归测试**：在 `tests/test_coupon_order_ownership.py` 与 `tests/test_coupon_use.py` 新增折扣/满减券（`value='50'`, `payment='45.50'`, `credit='50.00'`）全链路测试：验证 `chose_amount='50'`、`charge_amount='45.50'`，`order_status`/`cancel_order` 核对 `chargeChoseFee='50'` 成功，且 `payment()` 仍向支付宝校验 `4550` 分。
- **验收标准**：赠送券、折扣券、满减券及历史旧记录的查单、取消与支付全部通过，零误拒 `409`。

---

### Wave 1C · 数据库、密钥、权限、凭据竞态与本机服务边界（7 项：`R-H16` → `R-H11` → `R-H13` → `R-H14` → `R-H12` → `R-H15` → `R-H17`）

> 严格按基座先后顺序实施：`R-H16`（`file_security.py`）与 `R-H11`（密钥防分裂）先行，随后落 `R-H13`（存储与 18 启动模块容错）、`R-H14`（凭据缓存防竞态回写），再落 `R-H12`（8 域退登/删活动彻底清理）、`R-H15`（V8 信号量与 DFP 锁）、`R-H17`（`/_desktop/*` 鉴权收口）。

#### P1-12 · `R-H16`：Windows ACL 零实现（更正原报告不实批注）及 POSIX 文件权限缺口（统一方案 U2）
- **源码核实与涉及文件**：**已证实**。新建 [`workspace/file_security.py`](../workspace/file_security.py)（U2）；修改 [`workspace/accounts/storage.py`](../workspace/accounts/storage.py#L17-L19)、[`storage.py`](../workspace/accounts/storage.py#L95-L105)、[`workspace/accounts/credential_protection.py`](../workspace/accounts/credential_protection.py#L22-L31)、[`desktop.py`](../desktop.py#L29-L68)、[`workspace/data_directory.py`](../workspace/data_directory.py#L49-L119)、[`runtime_paths.py`](../runtime_paths.py#L19-L20)、[`recharge/accounts.py`](../recharge/accounts.py#L14-L23)、[`features/member_benefits/risk_runtime.py`](../features/member_benefits/risk_runtime.py#L561-L576)、[`build_tools/build_android.py`](../build_tools/build_android.py#L70-L97)、[`fix/PROJECT_AUDIT_REPORT.md`](./PROJECT_AUDIT_REPORT.md#L34)、[`fix/PROJECT_AUDIT_REPORT.md`](./PROJECT_AUDIT_REPORT.md#L144)。
- **根本原因**：全仓权限收紧均以 `if os.name != 'nt':` 跳过，Windows DACL 实际为零实现；POSIX 下打开已有 `credentials.key` 未强制 `0o600`、`recharge/*.json` 与 `dfp-state.json` 按默认 umask 创建、SQLite 写事务新建的 `-wal`/`-shm` 未在提交后收紧。
- **修复方法（U2）**：
  1. 新建 `workspace/file_security.py` 实现 `tighten_private_path`（POSIX 无 TOCTOU `chmod` + Windows `SetNamedSecurityInfoW` 保护型 DACL，仅授权当前用户 SID + `SY`，跳过 FAT32/exFAT）与 `atomic_write_bytes`/`atomic_write_json`。
  2. 全仓 8 处路径权限收紧全部切换调用 `tighten_private_path`：`credential_protection.py:31` 读取既有 `credentials.key` 前先收紧 `0o600`；`storage.py` 写提交后收紧 `('', '-wal', '-shm')`；`recharge/accounts.py`、`desktop.py:write_control`、`risk_runtime.py:_save_dfp_state` 统一复用 `atomic_write_json`。
  3. 同步更正 `fix/PROJECT_AUDIT_REPORT.md` L34（`B-01`）与 L144（`S-01`）历史不实批注。
- **回归测试**：POSIX 实测已有 `0o644` `credentials.key` 被收紧至 `0o600`、`atomic_json` 产 `0o600` 文件、写事务后 `-wal`/`-shm` 为 `0o600`；Windows 路径在 Linux 用 mock `ctypes` 验证 SDDL 与 `PROTECTED_DACL` 参数，并附 `@unittest.skipUnless(os.name == 'nt')` 真实 NTFS ACL 测试。
- **验收标准**：Linux/macOS/Docker/Android 全量敏感目录 `0700`、文件（含 key/WAL/SHM/JSON）`0600`；Windows NTFS 上目录与文件移除继承且仅授权当前用户 SID 与 SYSTEM。

#### P1-13 · `R-H11`：macOS / Android 缺主密钥静默新建致库分裂加密，Android 解密缺长度校验与异常包装（统一方案 U3）
- **源码核实与涉及文件**：**已证实**。[`workspace/accounts/macos_keychain.py`](../workspace/accounts/macos_keychain.py#L116-L131)、[`android/app/src/main/java/cn/pppyl/lingxiworkspace/CredentialVault.java`](../android/app/src/main/java/cn/pppyl/lingxiworkspace/CredentialVault.java#L14-L37)、[`workspace/accounts/storage.py`](../workspace/accounts/storage.py#L22-L35)、[`storage.py`](../workspace/accounts/storage.py#L82-L94)、[`workspace/accounts/credential_protection.py`](../workspace/accounts/credential_protection.py#L45-L49)。
- **根本原因**：`has_data` 防建新密钥仅覆盖非 Android Linux；macOS Keychain 丢失后任意写操作新建密钥致库分裂加密；Android `CredentialVault.decrypt()` 调 `key()` 连读操作都会新建别名，且未校验 `encrypted.length >= 28`；Python 调 Java Vault 两处均未将 Java 异常转为 `LoginStorageError`。
- **修复方法（U3）**：
  1. `macos_keychain.py`：`crypt_credentials(data, *, decrypt=False, create=True)`，仅当 `key is None and not decrypt and create` 时生成并写入新密钥。
  2. `CredentialVault.java`：将 `key()` 改为 `key(boolean create)`（`!store.containsAlias(ALIAS) && !create` 抛 `IllegalStateException`）；新增 `encrypt(byte[] plain, boolean create)`；`decrypt(byte[] encrypted)` 先校验 `encrypted != null && encrypted.length >= 28` 并调用 `key(false)`。
  3. `credential_protection.py` 抽取统一 `_android_vault(data, *, decrypt=False, create=True)` 捕获 Java 异常转 `LoginStorageError`，由 `_dpapi` 与 `storage.py:_crypt_credentials` 共用。
  4. `storage.py`：跨全部平台计算 `has_data`（同时识别 `access_security` 中的 `bytes` 旧密文与 `'enc:'` 密文）；在 macOS/Android 将 `self._allow_key_create = not has_data` 延迟绑定至 `self.protect`（首次成功加密后置 `False`，`self.unprotect` 恒传 `create=False`），保持 `tests/test_session_recovery.py:154-156` 既有单测行为。
- **回归测试**：① macOS mock Keychain 已有数据时 `save_*` 抛 `LoginStorageError` 且不调 `keychain.add`；② Android mock `CredentialVault` 校验 `create=False` 透传、Java 异常转 `LoginStorageError`；③ Java 层确认 `< 28` 字节密文拒绝且不新建 alias。
- **验收标准**：Linux/macOS/Android 三端在数据库已有记录且主密钥缺失时，读/写均绝不静默新建密钥，全部抛出明确 `LoginStorageError`。

#### P1-14 · `R-H13`：`storage.py` 权限 TOCTOU 与 29/33 方法漏捕异常 + 18 个启动模块未捕 `LoginStorageError`（统一方案 U2/U3）
- **源码核实与涉及文件**：**已证实并由 11+ 扩展至 18 个模块**。
  - [`workspace/accounts/storage.py`](../workspace/accounts/storage.py#L17-L19)、[`storage.py`](../workspace/accounts/storage.py#L100-L412)（8 处 `save_*` 在 `try` 外调 `protect(json.dumps(...))`，29/33 公开方法漏捕 `OSError`，28 个漏捕 `TypeError`）。
  - 报告列出 11 个模块：`workspace/access_security.py:34,39`、`workspace/feature_control.py:27,31`、`workspace/platform_manager.py:58`、`activities/wechat_checkin/plugin.py:46-55`、`features/coupons/use.py:163-174`、`features/member_benefits/service.py:273-283`、`features/net_age/service.py:184-187`、`recharge/checkin.py:95`、`activities/sunday_drama/scheduler.py:46`、`features/checkin/partner_logins.py:75-81`、`features/coupons/notices.py:43`。
  - **AST 全仓扫描新检出 7 个模块**：`workspace/network_access.py:281`、`workspace/update_checker.py:81,85`、`features/mobile_rights/__init__.py:62`、`features/coupons/native_device.py:31`、`features/coupons/recharge_device.py:52`、`features/coupons/reminders.py:44`、`activities/seven_day/plugin.py:16-23`（另含运行期 `activities/net_age_surprise_protocol.py:119`）。
- **根本原因**：`-wal`/`-shm` 瞬时消失触发 `exists()`->`chmod()` TOCTOU；存储层未统一收敛序列化/加密/IO 异常；18 个模块启动期直调存储未捕获 `LoginStorageError`，任一异常直接击穿 `create_app()` 致全平台无法启动。
- **修复方法（U2/U3）**：
  1. `storage.py` 全部 33 个方法统一经 `_read_tx()`/`_write_tx()` + `_encrypt_json()`/`_decrypt_json()`（加密与 `json.dumps` 全部移入 `try:` 内），统一捕获 `(sqlite3.Error, OSError, ValueError, TypeError, UnicodeError)` 转为 `LoginStorageError`（先放行既有 `LoginStorageError`），权限收紧改用无 TOCTOU 的 `tighten_private_path(..., ignore_missing=True)`。
  2. 全部 18 个模块 `__init__` 捕获 `LoginStorageError`（及非法格式 `ValueError`），记录 `self.load_error = str(error)` 保持空/默认内存态，并在各自所有写入方法入口前置 `if self.load_error: raise ...`，严禁覆盖原数据库。
  3. **关键安全红线（`AccessSecurity` Fail-Closed）**：`AccessSecurity.__init__` 遇 `LoginStorageError` 绝不可回退空 `password_hash` 或调用 `self._save()`，必须设置 `self.load_error`；`AccessGate` 检测到 `security.load_error` 非空时直接对全部业务及设密/登录接口返回 **HTTP 503** 明确提示修复数据目录/密钥。
- **回归测试**：① 逐一注入 `OSError`/`TypeError`/`ValueError`/`sqlite3.OperationalError`/`protect` 异常验证 `storage.py` 全部读写方法均抛 `LoginStorageError`；② 对任意表写入损坏密文后执行完整 `create_app(enable_recharge=True)` 启动零崩溃，且 `access_security` 损坏时 `AccessGate` Fail-Closed 返回 503 并保留原表不动。
- **验收标准**：单表损坏、密钥丢失或 `-wal` TOCTOU 下服务不崩溃、不覆盖原库，且鉴权表异常严格 Fail-Closed。

#### P1-15 · `R-H14`：`CredentialCache.forget()` 缺代际号致并发回写已退登凭据，`CouponNotices.get()` 绕锁直写（统一方案 U4）
- **源码核实与涉及文件**：**已证实**。[`workspace/accounts/credentials.py`](../workspace/accounts/credentials.py#L53-L149)、[`credentials.py`](../workspace/accounts/credentials.py#L197-L203)、[`features/coupons/notices.py`](../features/coupons/notices.py#L95-L101)。
- **根本原因**：`connect()` 持 `_key_lock` 但释放 `self.lock` 执行外部网络 `initialize()` 后直接写回存储与 `self.entries`；`forget()` 仅持 `self.lock` 无代际号，与在途 `connect()`/`install()` 并发可将已退登凭据写回数据库与内存；`CouponNotices.get()` 绕过 `_key_lock` 直写 `storage.save_credentials` 与 `cache.entries`。
- **修复方法（U4）**：
  1. `CredentialCache` 在 `self.lock` 下维护四元代际计数 `_global_gen`、`_login_gen`、`_scope_gen`、`_key_gen` 及 `_forget_token(scope, login_id)`；`forget(login_id=None, *, scope=None)` 递增对应代际号后再删库与内存。
  2. `connect()`（含别名拷贝）与 `install()` 在网络初始化前记录 `gen = self._forget_token(...)`，写库与更新 `self.entries` 前持 `self.lock`（保持严格锁序 `_key_lock -> self.lock -> storage.lock`）校验代际号未变化，若已变则放弃落盘与缓存。
  3. 新增 `CredentialCache.clone_scope(source_scope, target_scope, snapshot)`（持 `_key_lock` + 校验代际号），替换 `features/coupons/notices.py:95-101` 绕锁直写。
- **回归测试**：线程 A 阻塞于 `connect(..., initialize)` 期间线程 B 分别调用 `forget(login_id)` 与 `forget(scope=...)`，线程 A 释放后断言 DB 与 `cache.peek` 均为 `None`；`CouponNotices.get()` 同理并发测试。
- **验收标准**：在途认证与退登/删活动任意交错均零凭据回魂。

#### P1-16 · `R-H12`：账号退出或永久删除活动后 8 个持久化数据域及缓存残留（统一方案 U4）
- **源码核实与涉及文件**：**已证实（补充跨重启与内存缓存漏点）**。[`workspace/accounts/storage.py`](../workspace/accounts/storage.py)、[`features/monthly_coupon/scheduler.py`](../features/monthly_coupon/scheduler.py#L429-L436)、[`features/checkin/partner_logins.py`](../features/checkin/partner_logins.py#L21)、[`partner_logins.py`](../features/checkin/partner_logins.py#L279-L294)、[`features/checkin/beans.py`](../features/checkin/beans.py#L280-L297)、[`features/checkin/migu.py`](../features/checkin/migu.py#L164-L169)、[`features/net_age/service.py`](../features/net_age/service.py#L249-L280)、[`activities/net_age_surprise_protocol.py`](../activities/net_age_surprise_protocol.py#L106-L180)、[`features/coupons/use.py`](../features/coupons/use.py#L253-L271)、[`features/coupons/recharge_device.py`](../features/coupons/recharge_device.py#L208-L227)、[`features/member_benefits/service.py`](../features/member_benefits/service.py#L334-L361)、[`features/member_benefits/protocol.py`](../features/member_benefits/protocol.py#L31-L127)、[`recharge/cmcc.py`](../recharge/cmcc.py#L28-L29)、[`app.py`](../app.py#L1130-L1135)、[`workspace/platform_manager.py`](../workspace/platform_manager.py#L443-L449)、[`activities/wechat_checkin/plugin.py`](../activities/wechat_checkin/plugin.py#L13-L180)、[`activities/sunday_drama/visits.py`](../activities/sunday_drama/visits.py#L13-L146)、[`activities/sunday_drama/scheduler.py`](../activities/sunday_drama/scheduler.py#L468-L474)。
- **根本原因**：8 个持久化域在退登或删活动时漏删或键/scope 不匹配；此外发现：① 重启后 `recharge` 的 `app_material` 为空，退登若不显式传 `phone` 会算出空手机号哈希而删不掉 `wednesday-recharge-{const-id,dfp-state}`；② `PlatformManager.delete()` 只删 DB 未清 `CredentialCache` 内存缓存；③ `sunday_drama/scheduler.py:468` 未清理 `share_locks[login_id]`。
- **修复方法（U4）**：
  1. `storage.py` 新增 `activity_data_keys(prefix=None)` 与 `delete_activity_data_prefix(prefix)`（与 `delete_credentials(scope_prefix=...)` 同范式）。
  2. 逐域补齐清理：
     - `monthly_coupon/scheduler.py:forget`：删除 `accounts[login_id]`、`actions[login_id:*]` 及 `checked`/`execute_after_refresh`/`refresh_after_run`。
     - `partner_logins.py`：删重复定义 L279–285，在 `forget` 中按 `f'{login_id}:'` 清理 `self.profiles` 并落库；`CheckinBeans.forget` 同步删 `checkin-migu-device:{login_id}`。
     - `net_age_surprise_protocol.py` 新增 `SurpriseWheel.forget(storage, account_key, ...)` 删除 `net-age-surprise-wheel-*` 与 `_storage_states`/`_states`，由 `NetAge.forget` 调用。
     - `coupons/use.py:forget` 删除 `record.get('login_id') == login_id` 的条目并 `_save()`；`recharge_device.py:forget` 遍历 `storage.activity_data_keys('coupon-recharge-device:')` 覆盖跨重启的非默认 `app_id` 记录。
     - `member_benefits/protocol.py` 新增 `CampusRiskProtocol.forget(login_id)` 在 `storage.lock` 下清理 `member-campus-dfp-state` 与旧版 `dfp-<key>.json`，由 `MemberBenefits.forget` 调用。
     - `recharge/cmcc.py` 新增 `forget_device_state(storage, phone, *, login_id='')` 清理 `wednesday-recharge-{dfp-state,const-id}`（显式传 `phone` 覆盖重启后空 `app_material` 场景）；`app.py:1130-1135` 补调 `continuous_checkin.forget(saved.id)`、`scheduler.remove(linked.id)` 并移除非 `'default'` 孤儿 `activity_accounts` 行。
     - `platform_manager.py:delete`：支持插件声明清理键/域，并内置 `wechat-checkin -> keys=('wechat-checkin','wechat-checkin-accounts'), scopes=('wechat-checkin:1021122301',)` 与 `sunday-drama -> keys=('sunday-drama',), scopes=('sunday-drama','global-tone:privileges')`（覆盖未加载 `pending` 态删除），且**同步调用 `credential_cache.forget(scope=...)`** 清内存缓存；`sunday_drama/scheduler.py:forget` 补弹 `share_locks.pop(login_id, None)`。
- **回归测试**：真实 SQLite 下覆盖 6 个退登域（含模拟重启后退登）与 2 个永久删除活动域（`wechat-checkin`、`sunday-drama`，含 `pending` 态删除），断言 SQLite `activity_state`/`credential_sessions`/`coupon_use_data`/`activity_accounts` 与 `CredentialCache` 内存均零残留，且不误删 `COC_SCOPE`。
- **验收标准**：8 个域 100% 清零，零孤儿记录，且 `net-age` 共用 `COC_SCOPE` 完好保留。

#### P1-17 · `R-H15`：`member_benefits/protocol.py` 无锁写 DFP 丢更新、缺全局 V8 信号量、Android 仍走 WASM（统一方案 U6）
- **源码核实与涉及文件**：**已证实**。[`features/member_benefits/protocol.py`](../features/member_benefits/protocol.py#L100-L127)、[`features/member_benefits/risk_runtime.py`](../features/member_benefits/risk_runtime.py#L484)、[`risk_runtime.py`](../features/member_benefits/risk_runtime.py#L521-L738)、[`recharge/cmcc.py`](../recharge/cmcc.py#L30)、[`recharge/cmcc.py`](../recharge/cmcc.py#L392)。
- **根本原因**：`protocol.py:100` 锁外读、`L127` 无锁整字典覆写致并发丢更新；`_DFP_SEMAPHORE=Semaphore(2)` 仅在 `recharge/cmcc.py`，`member_benefits` 直接调 `run_dfp()` 无上限；`risk_runtime.py:484` 排除 Android，致 Android 多起一个 Javet V8 Isolate 跑 WASM（而 `_run_wheel_python` 全部依赖均已打入 Android 包）。
- **修复方法（U6）**：
  1. `protocol.py` 新增 `_update_dfp_state(account_key, state)`：在写回时短持 `storage.lock`（绝不跨 V8/HTTP）重读最新 `DFP_STATE_SCOPE`、合并 `account_key` 后写回。
  2. `risk_runtime.py` 定义全局 `_V8_SEMAPHORE = Semaphore(1 if ANDROID else 2)` 统一管控 `run_dfp()` 与 `run_wheel()` V8 分支，移除 `recharge/cmcc.py:30,392` 局部信号量。
  3. `risk_runtime.py:484` 改为 `if not trace_env and edge_context is None:`，令 Android 默认走 `_run_wheel_python`（同步更新 `tests/test_member_benefits_risk_runtime.py:51-76`）。
- **回归测试**：① 双线程用 Barrier 同步执行 `CampusRiskProtocol.prepare` 后两账号状态均存在；② 跨 `member_benefits` 与 `recharge` 并发压测验证活跃 V8 数不超过信号量上限；③ `ANDROID=True` 时 `run_wheel()` 走 `_run_wheel_python` 不触发 `native.runWheel`。
- **验收标准**：并发写入零丢失；单进程 V8 Isolate 峰值受全局硬上限约束；Android 省去第二个 V8 实例。

#### P1-18 · `R-H17`：`AccessGate` 免认证放行全部本机 `/_desktop/*` 可耗尽 Waitress 线程并劫持窗口路由（统一方案 U7）
- **源码核实与涉及文件**：**已证实**。[`workspace/access_security.py`](../workspace/access_security.py#L117-L122)、[`desktop.py`](../desktop.py#L93-L128)、[`workspace/clients/desktop_browser.py`](../workspace/clients/desktop_browser.py#L53-L70)、[`static/desktop-window.js`](../static/desktop-window.js#L5-L17)。
- **根本原因**：`AccessGate` 对全部本机 `/_desktop/*` 免会话认证，而 `/_desktop/info`、`/window-closed`、`/window-events`（SSE 长连接无上限）均无鉴权，本机低权进程或跨站 `fetch(..., {mode:'no-cors'})` 可占满 32 个 Waitress 线程并注入伪造客户端劫持托盘「打开工具台」；另 `desktop.py:105` `wait_for` 未判 `quit_event.is_set()` 可阻塞退出达 10 秒。
- **修复方法**（严守 `S-03` 边界）：
  1. `workspace/access_security.py:117-122`：非本机访问 `/_desktop/*` 一律 403；本机仅白名单放行 `POST /_desktop/open` 与 `POST /_desktop/quit`（由 `desktop.py` Bearer Token 鉴权），`/_desktop/info`、`/window-events`、`/window-closed` 全部落入 `state['authenticated']` 会话鉴权。
  2. `desktop.py:93-128`：在 `window.condition` 下限制 `/_desktop/window-events` 并发上限 `MAX_WINDOW_EVENTS = 8`（超限返回 `429` JSON 终止 `EventSource` 死重连）；`/window-closed` 校验 32 位小写十六进制 `id`；`wait_for` 纳入 `quit_event.is_set()` 并在设置 `quit_event` 时 `notify_all()`。
  3. `static/desktop-window.js:5-17`：补 `stream?.close()` 保护，将 `navigator.sendBeacon` 替换为 `fetch('/_desktop/window-closed', { method:'POST', credentials:'same-origin', keepalive:true, headers:{'Content-Type':'application/json', ...}, body:JSON.stringify({id}) })`（与 Wave 2C `R-M17` CSRF 无缝衔接）。
  4. 同步更新 `tests/test_access_security.py:136-146` 改为测 `POST /_desktop/open` 与 `/_desktop/quit`。
- **回归测试**：未登录本机访问 `/_desktop/info`、`/window-events`、`/window-closed` 返回 `401`/`428`；远端访问一律 `403`；`POST /_desktop/open` 与 `/quit` 仍可本机免会话穿透并验 Bearer；第 9 路并发 SSE 返回 `429`。
- **验收标准**：Waitress 线程不可被免认证 SSE 耗尽，托盘窗口不可被劫持，桌面双开与托盘退出零阻塞。

---

### Wave 1D · 性能热路径收敛（2 项：`R-H19`, `R-H20`）

#### P1-19 · `R-H19`：6 处核心调度器与导航接口在 `RLock` 内高频全量 `deepcopy`（统一方案 U5）
- **源码核实与涉及文件**：**已证实（附 `star_day:635` 无锁读修正）**。[`features/checkin/scheduler.py`](../features/checkin/scheduler.py#L485-L498)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L596-L639)、[`features/monthly_coupon/scheduler.py`](../features/monthly_coupon/scheduler.py#L401-L446)、[`workspace/navigation_status.py`](../workspace/navigation_status.py#L68-L86)、[`features/coupons/use.py`](../features/coupons/use.py#L325-L395)、[`recharge/checkin.py`](../recharge/checkin.py#L109-L145)。
- **根本原因**：6 处高频热路径（2 Hz / 1 Hz / 10s / 每次查询）在持 `RLock` 期全量 `deepcopy` 含 90–120 条 `history`/`attempts` 的整棵状态树，历史积累后放大 CPU 与锁停顿；且 `star_day/scheduler.py:635` 锁外读 `self.data['accounts']`。
- **修复方法（U5）**：
  1. `checkin/scheduler.py:485-498`、`star_day/scheduler.py:602-603`、`monthly_coupon/scheduler.py:401`、`recharge/checkin.py:132-145`：`tick()` 仅拷贝必要的标量调度字段，完全排除 `history`/`attempts`/`results` 大树；`star_day` 将 L635–639 移入 `with self.lock:`；`recharge/checkin.py` 先在锁内检查 `enabled` 与 `now < start_time` 再提取轻量记录。
  2. `workspace/navigation_status.py:68-86`：保留 `failure_counts(accounts, snapshots, now)` 公共函数签名及 `(owner, attribute)` 契约（兼容 `tests/test_navigation_status.py`），在 `navigation_issues()` 内逐个在单一 `with owner.lock:` 下原地统计整数计数（绝不嵌套两把锁、零 `deepcopy`）；`coupons` 仅提取轻量 `occupied` 集合再入 `coupon_reminders.lock`。
  3. `features/coupons/use.py:325-395`：`query()` 与 `bind_pending()` 采用与 `_expire_pending()`（L195）一致的惰性拷贝（仅当存在真实状态变更时再 `deepcopy`）。
- **回归测试**：针对 6 处热路径新增单测（mock/spy `deepcopy` 计数），断言空闲 `tick()`、`navigation_issues()` 与无变更的 `coupons.query()`/`bind_pending()` 触发 `0` 次全量 `deepcopy`，且全部业务调度与导航计数单测通过。
- **验收标准**：6 处热路径消除持锁全量深拷贝，功能与导航角标计数 100% 一致。

#### P1-20 · `R-H20`：`daily_gold` 10Hz 空转与多处高频后台/网卡轮询收敛（统一方案 U5，含 Docker/Android 纠偏）
- **源码核实与涉及文件**：**已证实（附 Docker/Android 网卡缓存关键纠偏）**。[`activities/daily_gold/scheduler.py`](../activities/daily_gold/scheduler.py#L82-L120)、[`daily_gold/scheduler.py`](../activities/daily_gold/scheduler.py#L331-L402)、[`features/lingxi/scheduler.py`](../features/lingxi/scheduler.py#L260-L404)、[`activities/net_age_transport.py`](../activities/net_age_transport.py#L55-L98)、[`workspace/network_access.py`](../workspace/network_access.py#L248-L249)、[`network_access.py`](../workspace/network_access.py#L423-L462)、[`web/src/shell/NetworkEndpoints.tsx`](../web/src/shell/NetworkEndpoints.tsx#L78-L80)、[`web/src/pages/platforms/PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx#L266-L269)、[`features/checkin/scheduler.py`](../features/checkin/scheduler.py#L709)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L765)、[`activities/seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L561)。
- **根本原因**：`daily_gold`（活动至 `2027-03-31`）10Hz 空转且单 tick 调 `3+N` 次 `metadata()`；`lingxi`(5Hz)、`checkin`/`star_day`/`seven_day`(2Hz)、`net_age_transport`(5Hz 且 `sendall` 无写超时)、`network_access`(4Hz `asyncore` + 每 3s 扫网卡 + 前端 2 处每 5s 触发实时 OS 网卡扫描)。
- **修复方法（严守 `AGENTS.md` 不削减抢购/定时精度，兼顾 Docker/Android）**：
  1. **动态休眠 + `wake` Event（参照 `recharge/scheduler.py:326-345`）**：
     - `daily_gold/scheduler.py`：单 tick 仅算 1 次 `metadata()` 传入 `_next`；新增 `self.wake = Event()`（在设置更新/登录恢复/停机时 `set()`）；按最近 `due` 距离 `wait(min(max(0.05, delta), 5.0))`，临近 `start_time` 或 `0.1s` 重试间隔时自动切回 `<=0.1s` 高精度。
     - `lingxi/scheduler.py`：有任务在 35s 内待发时 `wait(0.2)`，否则 `wait(min(delta-30, 5.0))`；保存/批量调整/停机立即 `wake.set()`（精准发包仍在 `_worker._wait_until()`）。
     - `checkin` / `star_day` / `seven_day`：临近预热/签到/秒杀/校时窗口（45–105s 内或存在立即任务）保持 `0.5s`，空闲期降为 `5.0s`，任意操作/登录恢复/停机 `wake.set()`。
  2. `activities/net_age_transport.py`：进入转发循环前对双端 socket 设 `settimeout(30)` 防 `sendall` 永久挂死（1s `select` 仍精确执行 120s 空闲超时），`serve_forever(poll_interval=1.0)`。
  3. `workspace/network_access.py`：`next_scan` 3s -> 10s；`change_port()`/`update()`/`close()` 主动调 `listener.pull_trigger()` 并将 `asyncore.loop(timeout=1.0)`；在 `NetworkSettings.status()` 内维护 **10 秒 TTL 缓存 `self.records_at`**（无论由 `reconcile()` 还是前次 `status()` 填充均可复用，100% 兼容 `self.server is None` 的 Docker/Android/单测），同时支持 `/api/network/status?refresh=1` 手动实时刷新。
  4. 前端：`NetworkEndpoints.tsx` 轮询 5s -> 15s；`PlatformsPage.tsx` 仅在 `activeTab === 'network'` 时轮询网络状态，点击「刷新地址」传 `refresh=true`。
- **回归测试**：① `daily_gold` 单 tick `metadata()` 调用次数为 1，且 0.1s 重试间隔与 `start_time` 按时触发；② `/api/network/status` 在 `server is None`（Docker/Android 模拟）下正常返回地址且 TTL 内命中缓存、`?refresh=1` 强制重扫；③ `_Tunnel` 写阻塞超时正常退出不漏线程；④ 全部调度器精准窗口测试通过。
- **验收标准**：空闲 CPU 唤醒频次下降 80%+，零精准度损失，Docker/Android/桌面网卡展示全正常。

---

## 十、P2 优先级修复详细实施规范（Wave 2A–2E · 36 项）

> 按「2A 后端边界与去重 → 2B 数据库事务/迁移/防膨胀/微信独立性 → 2C 安全纵深加固与安卓边界 → 2D 前端健壮性与契约 → 2E 性能架构/打包瘦身/全量测试收口」5 个有序子波次实施。

### Wave 2A · 后端边界缺陷、代码去重与 `AGENTS.md` 规范（6 项：`R-M02`~`R-M05`, `R-M14`, `R-L01`）

#### P2-1 · `R-M02`：签到云盘与百度地图落地页 `GET` 未捕 `RequestsError` 致状态卡死 `'running'`
- **源码核实与涉及文件**：**已证实**。[`features/checkin/cloud.py`](../features/checkin/cloud.py#L163-L165)、[`features/checkin/baidu_map.py`](../features/checkin/baidu_map.py#L69-L70)、[`features/checkin/beans.py`](../features/checkin/beans.py#L670-L682)。
- **根本原因**：两处落地页 `GET` 缺少 `try/except requests.RequestsError`，网络异常穿透 `beans.py:670` 导致 `self.data[login_id]['state']` 滞留 `'running'` 且无 `retry_at`。
- **修复方法**：参照 `taobao.py:94-95` 与 `migu.py:203-204`，两处捕获 `requests.RequestsError` 转为 `CheckinError(..., 'UPSTREAM_NETWORK')`（`beans.py:672` 已将该码纳入临时失败并写入 5 分钟 `retry_at`）。
- **回归测试**：在 `tests/test_checkin_beans.py` 与 `tests/test_checkin_baidu_map.py` 模拟落地页 `GET` 抛 `RequestsError`，断言转为 `UPSTREAM_NETWORK` 且 `CheckinBeans._perform_tasks` 置状态 `'failed'` + `retry_at`。
- **验收标准**：落地页断网不再将账号状态卡死于 `'running'`。

#### P2-2 · `R-M03`：`CocClient.post()` 会话恢复重试丢弃 `recover=False` 及 `wheel` 参数
- **源码核实与涉及文件**：**已证实**。[`activities/coc_client.py`](../activities/coc_client.py#L363-L364)、[`activities/coc_client.py`](../activities/coc_client.py#L395-L400)。
- **根本原因**：L398 递归重试漏传 `recover=False`（可能无限恢复违背 `AGENTS.md` 单次恢复约定）及 `wheel_environment`、`wheel_encrypt`、`request_sender`。
- **修复方法**：将 L398 改为 `return self.post(path, payload, encryption=encryption, recover=False, wheel_environment=wheel_environment, wheel_encrypt=wheel_encrypt, request_sender=request_sender)`。
- **回归测试**：在 `tests/test_credential_cache.py` 新增连续两次返回 `'40'` 的 `wheel` 请求测试，验证 `credential_cache.recover` 仅调用 1 次、第二次立即失效退出，且重试透传全部 4 个参数。
- **验收标准**：只读恢复严格最多 1 次，且 `wheel` 与自定义发送器参数零丢失。

#### P2-3 · `R-M04`：`sunday_drama` `dict.get` 急切求值 `TypeError` 与缺失 Cookie 抛 `StopIteration`
- **源码核实与涉及文件**：**已证实**。[`activities/sunday_drama/visits.py`](../activities/sunday_drama/visits.py#L153-L156)、[`activities/sunday_drama/client.py`](../activities/sunday_drama/client.py#L113-L128)。
- **根本原因**：`visits.py:155` `meta.get('identity_created_at', saved['created_at'])` 在 `saved is None` 时先求值默认参数抛 `TypeError`；`client.py:115,124` 无默认值 `next(...)` 缺 `QWHD_SESSION_TOKEN` 抛 `StopIteration`。
- **修复方法**：`visits.py:155` 改短路判断 `issued = meta.get('identity_created_at'); if issued is None: issued = saved['created_at'] if saved is not None else self.now()`；`client.py:115,124` 改 `next(..., '')`，为空时失效已绑定缓存并抛 `CheckinError(..., 'ACTIVITY_LOGIN_REQUIRED', 401)`。
- **回归测试**：在 `tests/test_sunday_drama.py` 新增 `cache.load` 返回 `None` 时的 `gift_session` 测试，及 `_ensure_entry` 缺 `QWHD_SESSION_TOKEN` 抛 `ACTIVITY_LOGIN_REQUIRED`（401）测试。
- **验收标准**：两处异常路径均零未捕获 `TypeError`/`StopIteration`。

#### P2-4 · `R-M05`：3 类 4 处重复方法遮蔽、`enable_recharge=False` 退登 TOCTOU、无锁关客户端与未清 `chat_states`（统一方案 U4）
- **源码核实与涉及文件**：**已证实（发现 `recharge/scheduler.py:82` `KeyError` 与锁序陷阱）**。[`features/member_benefits/service.py`](../features/member_benefits/service.py#L285-L361)、[`features/checkin/partner_logins.py`](../features/checkin/partner_logins.py#L279-L294)、[`features/information/services.py`](../features/information/services.py#L283-L319)、[`app.py`](../app.py#L935-L1028)、[`recharge/scheduler.py`](../recharge/scheduler.py#L72-L86)。
- **根本原因**：
  1. 3 个类存在 4 处被后定义遮蔽的死代码方法（`ServiceCancellations.forget` 同步需将 `busy_login` 移入 `with self.lock:`）。
  2. `enable_recharge=False` 退登在 `phone_lock` 外调 `logout_busy_error` 构成 TOCTOU。
  3. `clear_login_states` 未从 `chat_states` 弹出 `(sid, login_id)`。
  4. `recharge/scheduler.py:75-80` 未查 `self.busy(account_id)` 且在持 `self.lock` 时无 `operation_lock` 关客户端；**锁序与 KeyError 陷阱**：全局锁序为 `operation_lock -> scheduler.lock`，`_sync_automatic` 不可在 `self.lock` 内阻塞获取 `operation_lock`，且不可因忙碌跳过后落入 L82 `elif ... by_id[account.pool_login_id]` 触发 `KeyError`。
- **修复方法（与 `R-M14` 合并落 `app.py`）**：
  1. 删除 3 类中 L285–318、L279–285、L283–300 旧死方法，收紧 `ServiceCancellations.forget` 锁范围。
  2. `app.py` `clear_login_states` 在 `accounts_lock` 内弹出并 `clear()` 全部 `k[1] == login_id` 的 `chat_states`；`enable_recharge=False` 退登将 `logout_busy_error` 移入 `phone_lock` 内。
  3. `recharge/scheduler.py:72-86` 将忙态与 `operation_lock.acquire(blocking=False)` 嵌套在 `if account.pool_login_id not in known:` 内部（避免落入 `elif` 报 `KeyError`），记录 `to_close` 列表，**释放 `self.lock` 后**逐个关闭并在 `finally` 释放 `operation_lock`。
- **回归测试**：① AST 断言全仓无类内同名重复方法；② 退登后 `app.extensions['lingxi_chat_states']` 零残留；③ `enable_recharge=False` 锁内忙碌检查测试；④ `_sync_automatic` 在持 `operation_lock` 或 `daily.active` 忙碌时跳过清理且不抛 `KeyError`、空闲后安全关闭。
- **验收标准**：零重复方法、零 TOCTOU、零锁序死锁与 `KeyError`、`chat_states` 即时释放。

#### P2-5 · `R-M14`：违背 `AGENTS.md` 第一条的静默吞异常、宽泛捕获、重复判空与冗余退登调用（统一方案 U4）
- **源码核实与涉及文件**：**已证实（扩检 `app.py` 额外冗余）**。[`recharge/scheduler.py`](../recharge/scheduler.py#L339-L343)、[`features/checkin/cainiao.py`](../features/checkin/cainiao.py#L27-L36)、[`app.py`](../app.py#L950-L1027)、[`app.py`](../app.py#L1096-L1120)、[`features/coupons/_orders.py`](../features/coupons/_orders.py#L49-L52)、[`_orders.py`](../features/coupons/_orders.py#L131-L134)。
- **根本原因**：`recharge/scheduler.py:341` `except Exception: pass` 静默吞错；`cainiao.py:28` 重复判 `dict` 且 L35 用宽泛 `except Exception`；`app.py` 重复调用已内置于父级 `forget()` 的 L951/L954–955、重复调用 `mobile_rights.busy_login`（L989–990/L1011–1012）、重复局部导入 `ActivityError`（L992/L1017/L1097）、宽泛 `except Exception as exc: if isinstance(exc, ActivityError)`（L1016–1020）及 L1119 重复 `unified.get`；`_orders.py` 两处重复 `locked_orders` 清理循环并含死分支 `isinstance(entry, dict)`（保留 L135–140 必要双检锁）。
- **修复方法**：`recharge/scheduler.py:341` 改为 `logging.getLogger(__name__).exception(...)`；`cainiao.py` 去冗余 `isinstance` 并收窄为 `except requests.RequestsError`；`app.py` 删全部冗余调用与重复导入并简化为 `except ActivityError`；`_orders.py` 提 4 行 `_prune_locked_orders_locked(self, now)` 供 L49/L131 复用。
- **回归测试**：运行 `test_recharge_scheduler.py`、`test_checkin_cainiao.py`、`test_account_center.py`、`test_coupon_order_ownership.py`，并断言 `recharge/scheduler` 异常路径写日志且循环存活。
- **验收标准**：上述 4 文件零静默吞异常、零重复判空/退登调用。

#### P2-6 · `R-L01`：后台主循环缺通用 `except Exception` 兜底，`daily_gold` 关闭自动跳过 `restored` 通知（统一方案 U5）
- **源码核实与涉及文件**：**已证实（扩检 `star_day` 与 `monthly_coupon` 2 处同模式）**。[`activities/daily_gold/scheduler.py`](../activities/daily_gold/scheduler.py#L358-L402)、[`activities/seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L552-L561)、[`activities/checkin_common/scheduler.py`](../activities/checkin_common/scheduler.py#L315-L321)、[`workspace/platform_manager.py`](../workspace/platform_manager.py#L388-L394)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L759-L765)、[`features/monthly_coupon/scheduler.py`](../features/monthly_coupon/scheduler.py#L441-L450)。
- **根本原因**：上述 6 处守护循环仅捕特定异常，未预期运行时异常会杀死调度线程；`daily_gold:361` 提前返回跳过 `restored` 消费（尽管 L379 已针对 `enabled=False` 设计了只读 `'refresh'` 且 L120 `_next()` 在关闭时返回 `None`）。
- **修复方法**：6 处守护循环在既有领域异常分支后补 `except Exception:` 记 `logging.exception` 并写安全 `self.warning` 保持线程存活；移除 `daily_gold:361-362` 提前返回，令 `enabled=False` 时仅消费 `restored` 触发一次只读 `'refresh'`（无恢复时不发任何请求，保持 `test_scheduler.py:209-216` 通过）。
- **回归测试**：模拟 `tick()` 首次抛 `RuntimeError` 验证各守护线程存活并继续执行下一轮；测试 `DailyGoldScheduler(enabled=False)` 收到 `login_restored` 执行只读 `refresh`（零 `signin`）且无恢复时零请求。
- **验收标准**：全部后台守护线程抗单次异常不退出；`daily_gold` 关闭自动时不再积压 `restored`。

---

### Wave 2B · 数据库事务、迁移、防膨胀、原子写与微信独立性（8 项：`R-M20`~`R-M25`, `R-L06`, `R-L07`）

#### P2-7 · `R-M20`：`data_directory.py` 迁移 `.migrating` 泄漏、跨分区 `EXDEV` 跳步与只读 WAL 库打不开（统一方案 U2）
- **源码核实与涉及文件**：**已证实（附 WAL 防丢页安全约束）**。[`workspace/data_directory.py`](../workspace/data_directory.py#L51-L106)。
- **根本原因**：① L51–72 任一步失败不删 `.migrating`；② L72 先原子就位 `accounts.sqlite3` 再 `rename()` 目录与私钥，跨分区 `EXDEV`（Windows 跨盘 `winerror==17` / Docker bind→volume）失败后下次启动 L101 直接跳过全部剩余目录迁移；③ `?mode=ro` 打不开只读目录 WAL 库（且**不可**在存在 `-wal` 时盲加 `immutable=1`，否则静默丢失未检查点数据）；④ 秒级备份目录名同秒碰撞。
- **修复方法（U2）**：
  1. 新增 `_open_readonly_sqlite(db_path)`：先试 `?mode=ro`，遇 `OperationalError` 且无 `-wal` 时试 `?mode=ro&immutable=1`；若存在 `-wal` 则将 `db` + `-wal` + `-shm` 拷入 `0o600` `TemporaryDirectory` 后只读打开（完整保留未检查点事务）。
  2. 新增跨分区安全移动 `_move_path(src, dst)`：优先 `rename()`，遇 `EXDEV`/`winerror==17` 走流式复制 + 逐文件 SHA-256 校验 + `fsync` + `os.replace`，校验通过再删源。
  3. 调整 `migrate_data()` 事务提交次序：先暂存校验 DB（`.migrating` 失败必删）与 `credentials.key`、备份目录加 8 位随机后缀、再移全部 `folders`/`private`、**最后**就位 `credentials.key` 与 `temporary.rename(target)`（使 `accounts.sqlite3` 成为真正提交点），归档源并调 `atomic_write_json` 写 `migration.json`。
- **回归测试**：在 `tests/test_data_directory.py` 新增 4 组测试：① 摘要失败零 `.migrating` 残留；② 模拟 `EXDEV` 全量跨分区迁移并测中途失败后可完整重试；③ 只读目录中含未检查点 WAL 行的库 100% 迁移无丢行；④ 同秒双次迁移不冲突。
- **验收标准**：跨盘/跨卷/只读 WAL/中途失败场景均具备幂等可重试性与零数据丢失。

#### P2-8 · `R-M21`：SQLite `DEFERRED` 锁竞争、连接频建缺 `synchronous=NORMAL` 与 `load_error` 下 `remember()` 静默丢新登录（统一方案 U3）
- **源码核实与涉及文件**：**已证实（附 Windows `WinError 32` 与 `test_session_recovery.py:77` 约束）**。[`workspace/accounts/storage.py`](../workspace/accounts/storage.py#L48-L386)、[`workspace/accounts/pool.py`](../workspace/accounts/pool.py#L66-L134)、[`app.py`](../app.py#L760-L910)、[`desktop.py`](../desktop.py#L168)、[`workspace/clients/android_runtime.py`](../workspace/clients/android_runtime.py#L42)、[`activities/seven_day/plugin.py`](../activities/seven_day/plugin.py#L16-L23)。
- **根本原因**：默认 `DEFERRED` 事务在 WAL 下读转写立即 `SQLITE_BUSY`；单次操作频建连接且缺 `PRAGMA synchronous=NORMAL`/`busy_timeout=5000`；`UnifiedLogins.load_error` 置位后 `save()` 静默跳过但 `remember()` 仍回 200 致新登录重启丢失。
- **修复方法（U3）**：
  1. `DatabaseLoginStorage` 在 `self.lock` 下复用受锁持久连接 `self._conn`（`isolation_level=None`, `timeout=5`, `check_same_thread=False`, `PRAGMA busy_timeout=5000`, `PRAGMA synchronous=NORMAL`），写事务走显式 `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`（异常重连），保留 `_connect()` 兼容 `seven_day/plugin.py`；提供 `close()` 并在 `app.py`/`desktop.py`/`android_runtime.py` 停机及单测 `addCleanup` 调用（杜绝 Windows `TemporaryDirectory` 删除报 `[WinError 32]`）。
  2. `UnifiedLogins.remember()` 在 `self.load_error` 非空时直接 `raise LoginStorageError(self.load_error)`；`app.py` `/api/logins/sms`、`/api/logins/login`、`/api/logins/rename` 入口前置 `if unified.load_error: raise LoginStorageError(unified.load_error)`（返回 503，不浪费短信验证码）。
  3. 同步更新 `tests/test_session_recovery.py:77` 改为 `assertRaises(LoginStorageError)` 并继续校验原库未被覆盖。
- **回归测试**：多连接并发读写压测无瞬时 `SQLITE_BUSY`；校验 `PRAGMA synchronous == 1` 与 `busy_timeout == 5000`；`load_error` 保护态调 `remember()` 及 `/api/logins/login` 返回 `503` 且原库完好；Windows 句柄关闭可正常删除临时目录。
- **验收标准**：高并发读写零无故 `SQLITE_BUSY`；保护态永不静默假成功丢登录；Windows/Linux/macOS 句柄零泄漏。

#### P2-9 · `R-M22`：`recharge/cmcc.py` 永不刷新已淘汰 `const_id` 且缺手机号时设备键碰撞
- **源码核实与涉及文件**：**已证实**。[`recharge/cmcc.py`](../recharge/cmcc.py#L130-L148)、[`recharge/cmcc.py`](../recharge/cmcc.py#L242-L422)、[`recharge/cmcc.py`](../recharge/cmcc.py#L620-L622)、[`recharge/accounts.py`](../recharge/accounts.py)、[`recharge/app.py`](../recharge/app.py)、[`recharge/checkin.py`](../recharge/checkin.py#L173-L178)。
- **根本原因**：全仓 0 处调 `ensure_browser(force=True)`，上游淘汰 `const_id` 后永久失效；缺明文 `phone` 时 `_device_account_key()` 全碰撞到 `sha256('|'+DEVICE_APP_ID)[:24]`。
- **修复方法**（严守 `AGENTS.md` 不套用猜测 TTL、不自动重发 `drawPrize`）：
  1. `ActivityClient` 补充 `account_id`/`pool_login_id`/`_const_id_refreshed` 属性（由 `AccountManager`/`recharge/app.py` 赋值，不改 `client_factory` 签名）；`_device_account_key()` 有 `phone` 沿用既有哈希，缺 `phone` 依次回退 `pool_login_id` / `account_id` / `profile_dir`（并与 `R-H12` 清理保持一致）。
  2. `DEVICE_TOKEN_SCOPE` 存 `{'token': token, 'updated_at': time.time()}`，读取兼容旧版 40 字符裸串。
  3. 新增 `_invalidate_const_id()` 与 `_is_device_rejection(error)`（仅匹配明确风控/设备拒码，绝不匹配 `uncertain=True` 超时）：`claim()` 收到明确设备拒绝时失效并有界刷新 1 次 `ensure_browser(force=True)`（**不重放 `drawPrize`**，保持每轮单 POST）；只读 `recharge/checkin.py:_invitation`（`getInviteCode`）遇设备拒绝刷新 1 次后重试 1 次。
- **回归测试**：① 两个无手机号账号生成不同 `_device_account_key()`；② 兼容加载旧裸串与新字典；③ `claim()` 遇明确风控码仅刷新 1 次 `const_id` 且仅发 1 次 `drawPrize`，超时不刷新；④ `getInviteCode` 遇风控码刷新并重试成功。
- **验收标准**：`const_id` 淘汰可自愈、无号账号零键碰撞、抢购单轮单次 POST 不变量不变。

#### P2-10 · `R-M23`：`coupon_use_data` 与多处按日记录/历史无上限导致加密 Blob 持续膨胀
- **源码核实与涉及文件**：**已证实（扩检 `net_age/_surprise.py` `outcomes` 与 `star_day` `actions`）**。[`features/coupons/use.py`](../features/coupons/use.py#L163)、[`features/coupons/_redemption.py`](../features/coupons/_redemption.py#L274-L360)、[`activities/net_age_surprise_protocol.py`](../activities/net_age_surprise_protocol.py#L178-L180)、[`features/net_age/_surprise.py`](../features/net_age/_surprise.py#L165)、[`_surprise.py`](../features/net_age/_surprise.py#L228)、[`features/net_age/surprise_scheduler.py`](../features/net_age/surprise_scheduler.py#L86)、[`activities/daily_gold/scheduler.py`](../activities/daily_gold/scheduler.py#L162)、[`activities/seven_day/scheduler.py`](../activities/seven_day/scheduler.py#L138)、[`features/star_day/scheduler.py`](../features/star_day/scheduler.py#L526)。
- **根本原因**：上述 7 个加密 Blob 持久化结构持续追加历史记录却无滚动裁剪。
- **修复方法**：统一增有界滑窗/保留天数裁剪（严格保护所有在途/未确认记录）：
  - `coupons`：`previous_attempts` 截断为 `[-10:]`；`_expire_pending`/`_save` 裁剪超过 180 天的终态（`accepted`/`closed`/`failed`）记录，**永不裁剪 `submitted`/`unknown`/`payment_required`**。
  - `net_age_surprise_protocol.py`：`history` 截断为 `[-20:]`；`net_age/_surprise.py`：`outcomes` 截断为 `[-60:]`。
  - `surprise_scheduler`、`daily_gold`（`attempts`）、`seven_day`（`records`/`attempts`）：按日字典裁剪超过 180 天的旧日键（或对齐同行 370 天上限）；`star_day` `actions` 对齐 `checkin`/`monthly_coupon` 按 370 天裁剪。
- **回归测试**：灌入 >400 天旧终态与当前 `unknown`/`payment_required` 记录触发写操作，断言旧记录被裁剪、滑窗上限生效、所有未确认/待支付记录 100% 保留。
- **验收标准**：加密 Blob 体积有严格上界，且零未确认防重标记被误删。

#### P2-11 · `R-M24`：`atomic_json`、`_save_dfp_state` 与 `desktop.py:write_control` 缺 `fsync` 或异常未删 `.tmp`（统一方案 U2）
- **源码核实与涉及文件**：**已证实**。[`recharge/accounts.py`](../recharge/accounts.py#L14-L23)、[`desktop.py`](../desktop.py#L33-L43)、[`features/member_benefits/risk_runtime.py`](../features/member_benefits/risk_runtime.py#L561-L576)。
- **根本原因**：`atomic_json` 与 `_save_dfp_state` 缺 `fsync`（后者异常也不删 `.tmp`）；`desktop.py:write_control` 失败分支残留含明文 Bearer Token 的临时文件且裸用单次 `os.write`。
- **修复方法**：三处全部直接委托 Wave 1C 已落地的 `workspace/file_security.py:atomic_write_json(..., private=True)`（`O_CREAT|O_EXCL` `0o600` + `fdopen` 完整写 + `fsync` + `tighten_private_path` + `os.replace` + 异常必删 `.tmp`）。
- **回归测试**：mock `os.replace`/`os.fsync` 抛 `OSError`，断言三处零 `.tmp` 残留、原文件完好，正常路径必调 `os.fsync`。
- **验收标准**：掉电/写盘异常下零截断文件与零明文临时令牌残留。

#### P2-12 · `R-M25`：`wechat_checkin` 兼容共享 ID 路径错乱且 `login_required` 共享账号无法作参考号
- **源码核实与涉及文件**：**已证实（发现 `shared_references()` 去重缺陷）**。[`activities/wechat_checkin/plugin.py`](../activities/wechat_checkin/plugin.py#L67-L163)、[`plugin.py`](../activities/wechat_checkin/plugin.py#L237-L256)、[`activities/wechat_checkin/tests/test_wechat.py`](../activities/wechat_checkin/tests/test_wechat.py#L84-L94)。
- **根本原因**：兼容传共享 ID 登录微信时以原始共享 ID 存凭据，紧接着 `scheduler.logged_in(shared_id)` 在 `self.phones` 找不到而抛 404 留孤儿凭据，且共享退登执行 `credential_cache.forget(shared_id)` 会误删微信会话；`activity_credentials` 默认 `allow_cached=False` 导致 `login_required` 共享账号拿不到手机号，既无法去重又在 `add_account(shared_id=...)` 报 404。
- **修复方法**：
  1. `Controller.__init__` 启动期用 `inspect.signature(credentials)` 一次性探测 `allow_cached` 支持并绑定 `self._shared_cred`（不改 `app.py` 与其他插件默认 `allow_cached=False` 语义），供 `shared_references()`（同步删无用 `existing_masks`）与 `add_account()` 使用。
  2. `_ensure_auth_account(account_id)`：若不在 `self.phones` 但对应共享账号存在有效手机号，统一调用 `self.add_account(shared_id=account_id)['id']` 映射为独立 `wx-<sha256[:16]>` ID。
  3. `_credentials(account_id)` 严格只查 `self.phones`，绝不以原始共享 `login_id` 读写微信凭据。
  4. 同步更新 `activities/wechat_checkin/tests/test_wechat.py:84-94` 预期为映射后的 `_phone_id(SNAPSHOT['phone'])`。
- **回归测试**：① 兼容传共享 ID 走完整 `/sms` + `/login` + 真实 `scheduler.logged_in()`（零 404），随后退登该共享账号断言微信会话完好存活；② `login_required` 共享账号可正确去重展示并通过 `shared_id` 添加为独立微信号码。
- **验收标准**：完全符合 `AGENTS.md` 第 27 行「微信渠道独立运行、退出或更新共享账号不得清除或阻塞微信会话」。

#### P2-13 · `R-L06`：先原地修改内存对象再写库，写库失败致内存与数据库状态分裂
- **源码核实与涉及文件**：**已证实（扩检 4 处同模式）**。[`activities/wechat_checkin/plugin.py`](../activities/wechat_checkin/plugin.py#L130-L150)、[`recharge/checkin.py`](../recharge/checkin.py#L102-L130)、[`features/coupons/notices.py`](../features/coupons/notices.py#L114-L116)（同步修正同模式：`features/mobile_rights/__init__.py:140-153,263`、`features/net_age/service.py:192-194`、`workspace/access_security.py:69-91`、`workspace/update_checker.py:113-114`）。
- **根本原因**：写库前原地修改 `self.phones`/`self.data`/`saved`，`save_activity_data` 抛 `LoginStorageError` 后内存残留脏数据。
- **修复方法**：全部改为 Copy-on-Write：先拷贝并修改 `updated`，待 `storage.save_*(updated)` 成功后才替换 `self.phones`/`self.data`。
- **回归测试**：注入 `save_activity_data` 抛 `LoginStorageError`，断言三处（及扩展 4 处）内存状态与写前完全一致。
- **验收标准**：写盘失败零内存脏数据分裂。

#### P2-14 · `R-L07`：根目录空 `.local`、`SurpriseWheel` 持全局锁读库、退登未清闲置锁键与 `phone_lock` 窗口
- **源码核实与涉及文件**：**已证实（附 CPython `RLock` 弱引用关键技术点）**。根目录 `.local`、[`activities/net_age_surprise_protocol.py`](../activities/net_age_surprise_protocol.py#L109-L125)、[`workspace/accounts/pool.py`](../workspace/accounts/pool.py#L40-L96)、[`workspace/accounts/credentials.py`](../workspace/accounts/credentials.py#L27-L36)、[`app.py`](../app.py#L752-L1275)。
- **根本原因**：根目录残余空 `.local` 目录；`SurpriseWheel.__init__` 持全局 `_states_lock` 读 SQLite；`phone_locks` 与 `CredentialCache.locks` 随账号轮换只增不减（注：CPython `threading.RLock` 不可直接弱引用，且在锁被持有期 `pop` 会破坏互斥）。
- **修复方法**：
  1. 删除根目录空目录 `.local`。
  2. `SurpriseWheel.__init__` 先锁外读库再持 `_states_lock` 执行 `bucket.setdefault(self.scope, ...)`（或为每个 scope 建轻锁），不再持全局锁执行 SQLite IO。
  3. 在 `pool.py` 与 `credentials.py` 中用极简弱引用包装 `class _WeakRLock`（`__slots__ = ('_lock', '__weakref__')` 代理 `__enter__`/`__exit__`/`acquire`/`release`）配合 `WeakValueDictionary` 替代普通 `dict`，只要有调用方持锁即保活、退出后自动零竞态回收，杜绝锁字典泄漏与破坏互斥。
  4. `app.py` 审视 `phone_lock` 调用点，在不破坏登录态一致性与单飞语义前提下缩小锁内非共享态构建逻辑。
- **回归测试**：断言 `.local` 不存在；并发测试验证 `_WeakRLock` 在多账号创建+退出并 `gc.collect()` 后字典归零且持锁期间严格互斥；`SurpriseWheel` 并发初始化不同账号不互相阻塞 DB 读取。
- **验收标准**：项目目录零 `.local` 残留；锁字典有界自动回收且零互斥缺陷。

---

### Wave 2C · 安全纵深加固与安卓/卡券边界（6 项：`R-M17` → `R-M16`, `R-M18`, `R-M19`, `R-L04`, `R-L05`）

#### P2-15 · `R-M17`：主应用 POST 路由补 `X-CSRF-Token`，`Origin` 校验升级含协议精确匹配（统一方案 U7）
- **源码核实与涉及文件**：**已证实（附双子应用 CSRF 隔离与调用方全清点）**。[`app.py`](../app.py#L265-L281)、[`recharge/app.py`](../recharge/app.py#L98-L109)、[`workspace/access_security.py`](../workspace/access_security.py#L96)、[`templates/react_page.html`](../templates/react_page.html)、[`templates/theme_head.html`](../templates/theme_head.html)、[`web/src/core/http.ts`](../web/src/core/http.ts#L50-L88)、[`web/src/api/platforms.ts`](../web/src/api/platforms.ts#L90)、[`web/src/api/lingxiChat.ts`](../web/src/api/lingxiChat.ts#L39)、[`static/workspace.js`](../static/workspace.js#L6-L13)、[`static/access.js`](../static/access.js#L48-L59)、[`static/desktop-window.js`](../static/desktop-window.js#L16)、[`tests/workspace_test_support.py`](../tests/workspace_test_support.py#L12-L18)、5 个直连 `create_app` 单测文件及 [`build_tools/smoke_docker.py`](../build_tools/smoke_docker.py#L55-L59)。
- **根本原因**：主应用全部 POST 路由无 `X-CSRF-Token`；主应用（`app.py:269`）与 `/recharge`（`recharge/app.py:99`）的 `Origin` 校验仅比对 `netloc` 忽略协议（`http` vs `https`）。
- **修复方法（U7，严守 `S-03` 边界）**：
  1. 主应用新增 `csrf_token()` 模板全局函数与 `GET /api/csrf`（纳入 `AccessGate.PUBLIC`，**不改** `GET /api/access/status` 字段集合）。
  2. 在 `templates/react_page.html` 与 `templates/theme_head.html`（已核实覆盖全部 React 页、15 个旧版页与 4 个内置活动页）注入独立命名的 **`<meta name="workspace-csrf-token" content="{{ csrf_token() }}">`**（与 `/recharge` 的 `<meta name="csrf-token">` 完全隔离，零 SPA 导航串令牌）。
  3. `app.py:265-281`：升级 `Origin` 校验为 `origin != request.host_url.rstrip('/')`（`recharge/app.py:99` 同步升级）；在 `PACKAGE_UPLOAD_PATH` 早退**之前**强验 `X-CSRF-Token`（缺省或不匹配返回 `403 { code: 'CSRF_REJECTED' }`），仅精确豁免 `POST /_desktop/open`、`POST /_desktop/quit`（Bearer 鉴权）及 `/coupon-verification/*`、`/login-verification/*`（三方官方 SDK）。
  4. 前端与旧页全链路接入：`web/src/core/http.ts`（含单飞 `/api/csrf` 兜底及 403 `CSRF_REJECTED` 清缓存不重放非幂等写）、`api/platforms.ts`、`api/lingxiChat.ts`、`static/workspace.js`（全局 `fetch` 包装自动覆盖全部旧页与 4 个活动页，跳过 `/recharge/` 路径）、`static/access.js`（用安全可选链兼容 `test_access_workflow.mjs`）、`static/desktop-window.js`。
  5. 同步更新 `SignedInWorkspaceClient`、5 个直连单测（`test_access_security`、`test_network_access`、`test_network_settings`、`test_ui_assets`、`test_sunday_drama`）与 `build_tools/smoke_docker.py:55-59`。
- **回归测试**：① 主应用各 POST（含 `/api/platforms/packages`、`/api/logins/logout`、`/api/access/password`）缺/错 `X-CSRF-Token` 返回 `403 CSRF_REJECTED`；② 跨协议 `Origin`（`http` vs `https`）在主应用与 `/recharge` 均返回 `403`；③ 4 条豁免路由正常；④ Vitest 验证 `/` <-> `/recharge/` SPA 导航零 CSRF 令牌碰撞，且 403 不自动重放写请求。
- **验收标准**：主应用与子应用全部写接口具备同源含协议 `Origin` + 独立命名空间 `X-CSRF-Token` 双重防护，全量 Python/Node/Vitest/Docker 冒烟全绿。

#### P2-16 · `R-M16`：外部验证码/风控代理 JS 无校验直引顶层、透传原始 `Content-Type` 并外泄本机 `Origin`/`Referer`
- **源码核实与涉及文件**：**已证实（附 iframe 同源与图片 MIME 约束）**。[`features/coupons/captcha.py`](../features/coupons/captcha.py#L19-L90)、[`app.py`](../app.py#L282-L297)、新建 `static/coupon-risk.html`、[`web/src/pages/coupons/CouponUseModal.tsx`](../web/src/pages/coupons/CouponUseModal.tsx#L65-L125)、[`web/src/components/CouponCaptchaFrame.tsx`](../web/src/components/CouponCaptchaFrame.tsx#L59-L64)、[`web/src/components/LoginCaptchaFrame.tsx`](../web/src/components/LoginCaptchaFrame.tsx#L64-L69)、[`static/coupons.js`](../static/coupons.js#L796-L815)、[`tests/test_coupon_captcha.py`](../tests/test_coupon_captcha.py#L47-L92)。
- **根本原因**：顶层工作台直插外部代理脚本；代理透传上游任意 `Content-Type`（含 `.svg`/`text/html`）且将本机/局域网 `Origin`/`Referer` 原样外发给上游。
- **修复方法**（按已确认决策 C，保障验证码与风控功能 100% 可用）：
  1. `features/coupons/captcha.py`：
     - 用严格静态 MIME 白名单替换 `STATIC_EXTENSIONS`（禁止 `.svg` 或仅附 `sandbox` CSP）；按路由类型覆写响应 `Content-Type`（`wallet/index-private-web_a54cc0c.js` 强制 `application/javascript; charset=utf-8`，`api/p1` 与 `is_logo` 仅放行光栅图 MIME，其余 API 仅 `application/json` 或 `text/plain`，严禁透传 `text/html`）；限制响应体 `<= 4 MB`。
     - 外发 `Origin`/`Referer` 统一改写为官方域（`https://touch.10086.cn` / `https://login.10086.cn`），彻底停止透传本机地址。
     - 为 `wallet/index-private-web_a54cc0c.js` 增加 SHA-256 校验钩子（支持配置/固化官方实测哈希，不匹配返 `502`）。
  2. `app.py:282-297`：对 `/coupon-verification/*` 与 `/login-verification/*` 设置响应头 `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'none'`（不影响子资源加载，彻底阻断直接导航执行 HTML/SVG 脚本）；将 `/static/coupon-risk.html` 加入独立窄 CSP 分支。
  3. 将 `index-private-web_a54cc0c.js` 加载从顶层 `document.head` 迁至隐藏 `/static/coupon-risk.html` iframe（`sandbox="allow-scripts allow-same-origin"`，保持 `_zw_kvani5r` 同源 Cookie 与 `AccessGate` 兼容，通过 `event.source` + `event.origin` 强校验 `postMessage` 回传 `{token, lid}`）；为 `CouponCaptchaFrame` 与 `LoginCaptchaFrame` 同步补充 `sandbox="allow-scripts allow-same-origin"`（注意不可省去 `allow-same-origin`，否则破坏 `SameSite=Strict` Cookie）。
  4. 同步更新 `tests/test_coupon_captcha.py`（断言官方 `Origin`/`Referer`）及必要时更新 `tests/test_coupon_workflow.mjs`。
- **回归测试**：上游返回 `text/html`/`image/svg+xml` 被改写并附 `sandbox` CSP；上游收不到任何本机/LAN `Origin`/`Referer`；脚本字节被篡改时 SHA-256 校验返回 `502`；滑块图片与登录/用券风控全流程通过。
- **验收标准**：顶层工作台零直插外部代理 JS；零本机地址外泄；代理路由零 HTML/SVG 同源脚本执行面。

#### P2-17 · `R-M18`：活动插件 Ed25519 验签默认关闭且同进程 `exec_module` 隔离边界需明确
- **源码核实与涉及文件**：**已证实（附内置活动升级兼容约束）**。[`activity_packages.py`](../activity_packages.py#L108-L247)、[`activity_packages.py`](../activity_packages.py#L295-L306)、[`workspace/platform_manager.py`](../workspace/platform_manager.py#L150-L204)、[`web/src/api/platforms.ts`](../web/src/api/platforms.ts#L90)、[`web/src/pages/platforms/PlatformsPage.tsx`](../web/src/pages/platforms/PlatformsPage.tsx)、[`static/platforms.js`](../static/platforms.js#L117)。
- **根本原因**：未配置 `LINGXI_PACKAGE_PUBLIC_KEY` 时 `verify_package_signature()` 直接放行；同进程 `exec_module` 在 CPython 下无法隔离恶意代码；未签名包可覆盖内置活动 ID 进而拿到原始 `self.storage`。
- **修复方法**（按已确认决策 B 执行默认 fail-closed 策略）：
  1. `activity_packages.py`：`verify_package_signature()` 改为默认 **fail-closed**（支持加载内置官方公钥文件或 `LINGXI_PACKAGE_PUBLIC_KEY` 验签；未配公钥时拒绝上传，除非本地开发显式设置 `LINGXI_ALLOW_UNSIGNED_PACKAGES=1`）；CLI 增加 `--sign-key <pem>` 签名支持。
  2. `platform_manager.py`：任何情况下**禁止未签名包覆盖 `BUNDLED_ACTIVITY_IDS` / 内置目录 ID**（防未信任包触达原始 `self.storage`，同时保留已签名官方内置升级包读写 `wechat-checkin-accounts`/`COC_SCOPE` 的既有状态兼容性）；在代码注释与 UI 二次确认弹窗中如实说明同进程插件属于高信任边界。
  3. 前端上传界面支持可选附带 `X-Package-Signature`（或 `.sig` 签名文本）。
  4. 更新 `tests/test_activity_plugins.py` 夹具生成临时 Ed25519 密钥对实测签名上传链路。
- **回归测试**：默认无公钥配置拒收上传（403）；错误/缺失签名拒收（403）；合法 Ed25519 签名成功（201）；即便开启 `LINGXI_ALLOW_UNSIGNED_PACKAGES=1` 仍拒绝未签名包覆盖内置活动 ID（403）。
- **验收标准**：未签名插件默认不可经 Web 导入，已签名官方包与内置活动升级完全兼容。

#### P2-18 · `R-M19`：直播流 URL 缺端口/控制字符校验与 302 SSRF、`run_dfp` 任意 `server`、Android V8 无内存上限及 2 处外呼缺禁重定向（统一方案 U6）
- **源码核实与涉及文件**：**已证实**。[`features/checkin/video.py`](../features/checkin/video.py#L31-L108)、[`features/member_benefits/risk_runtime.py`](../features/member_benefits/risk_runtime.py#L627-L738)、[`android/app/src/main/java/cn/pppyl/lingxiworkspace/MemberBenefitsV8.java`](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MemberBenefitsV8.java#L49)、[`activities/daily_gold/client.py`](../activities/daily_gold/client.py#L110)、[`recharge/cmcc.py`](../recharge/cmcc.py#L446)。
- **根本原因**：直播流未拒控制字符与非 443 端口且 `ffmpeg`/Android `MediaPlayer` 跟随 302（Android 可降级至 `http://127.0.0.1`）；`run_dfp` 信任任意 `server` 且 Android Javet V8 无堆上限；2 处业务外呼未设 `allow_redirects=False`。
- **修复方法**：
  1. `features/checkin/video.py`：强化 `_valid_live_media_url`（长度 `<=4096`、禁控制字符/空白、`https`、无 userinfo、端口仅 `None`/`443`、非 IP 且在白名单后缀）；新增 `_resolve_safe_media_url` 在调用 `MediaPlayer`/`ffmpeg` 前执行 DNS 解析阻断非公网 IP（`not ip.is_global`）并用 `allow_redirects=False` + `Range: bytes=0-0` 逐跳核验最多 3 跳（每跳重过域名与公网 IP 校验），仅将最终核验 URL 交予播放器。
  2. `features/member_benefits/risk_runtime.py`：强制 `server in DFP_ALLOWED_SERVERS`（仅 `DFP_DEFAULT_SERVER`，否则抛 `ValueError`），不再信任入参动态加入白名单（同步更新 `tests/test_member_benefits_risk_runtime.py:52`）。
  3. `MemberBenefitsV8.java`：在首次 `createV8Runtime()` 前同步设 Javet `V8RuntimeOptions.V8_FLAGS.setMaxHeapSize(128)` 并注册 `setNearHeapLimitCallback` 调 `runtime.terminateExecution()`（防超限导致 Android JVM 崩溃）。
  4. `activities/daily_gold/client.py:110` 与 `recharge/cmcc.py:446` 补 `allow_redirects=False`（若 `recharge` `1024101716` 遇同域 `index.html` 跳转，仅在 `Location` 通过 `validate_entry()` 时显式跟随最多 1 跳）。
- **回归测试**：覆盖非 443 端口/控制字符/私网 DNS/302 降级至 `http://127.0.0.1`/>3 跳全部拦截；`run_dfp(server='http://127.0.0.1:5500/...')` 抛 `ValueError`；`daily_gold`/`recharge` 断言透传 `allow_redirects=False`。
- **验收标准**：上述 5 处 SSRF/内存无界点全部收口，直播/风控/打卡正常业务零受影响。

#### P2-19 · `R-L04`：`partner_logins.py:121` 在远程局域网请求中返回宿主机绝对路径 `data_directory`
- **源码核实与涉及文件**：**已证实（发现旧页 `static/partner-logins.js` 占位符残留细节）**。[`features/checkin/partner_logins.py`](../features/checkin/partner_logins.py#L121)、[`web/src/pages/checkin/PartnersTab.tsx`](../web/src/pages/checkin/PartnersTab.tsx#L414-L439)、[`static/partner-logins.js`](../static/partner-logins.js#L37)。
- **根本原因**：`PartnerLogins.status()` 无条件返回宿主机路径（波及 4 个接口）；远程返回 `None` 后 React 页已自动隐藏，但旧页 `static/partner-logins.js:37` 会永久显示并允许复制 `"正在读取统一数据目录…"`。
- **修复方法**：`partner_logins.py:121` 通过 `has_request_context()` 与 `request.environ.get('workspace.local_access')` 控制仅本机（或非 HTTP 单测直调）返回路径，远程返回 `None`；`static/partner-logins.js:37` 当 `data_directory` 为空时隐藏 `.partner-data-directory` 区块并禁用复制。
- **回归测试**：在 `tests/test_partner_logins.py` 验证本机请求返回真实路径、远程（`workspace.local_access=False`）4 个接口均返回 `data_directory: None`。
- **验收标准**：远程局域网响应零宿主机绝对路径暴露，本机指引与旧页展示均正常。

#### P2-20 · `R-L05`：卡券无本地记录锁单回退缺目标券核对、Android `DownloadListener` 与 `android_runtime.py` 中间件顺序
- **源码核实与涉及文件**：**已证实（附 `coupon_id` 24-hex 哈希与原始 `pCardNo` 区分要点）**。[`features/coupons/_orders.py`](../features/coupons/_orders.py#L79-L106)、[`features/coupons/cashier_h5.py`](../features/coupons/cashier_h5.py#L268-L296)、[`android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java`](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java#L54-L68)、[`MainActivity.java`](../android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java#L146)、[`workspace/clients/android_runtime.py`](../workspace/clients/android_runtime.py#L22-L26)。
- **根本原因**：① `_orders.py:94` 传 `order_id=''` 回退扫描任意 48h 未付 `'004'` 订单即放行取消，且 `coupon_id` 是本地 24-hex SHA-256 哈希不可与官方 `pCardNo` 直比；② `MainActivity` `DownloadListener` 漏判 `local.getPort() > 0` 与 `source.getPath() != null`，`startActivity`/`startActivityForResult` 漏捕 `ActivityNotFoundException`；③ `android_runtime.py` 本地令牌校验位于 `AccessGate` 之后。
- **修复方法**：
  1. `_orders.py` 在 `hint == ''` 时解析目标券的原始官方标识（`pCardNo`/`pcardId`）组成 `expected_coupon_ids` 传入 `cashier_h5.inspect_locked_order`；`cashier_h5.py` 无本地单号时仅当订单的 `{pCardNo, pcardNo, couponNo, couponId}` 与 `expected_coupon_ids` 有非空交集才置 `coupon_linked=True, cancellable=True`，否则仅只读展示不写入 `self.locked_orders`；`_orders.py:100` 默认值改 `False`（同步更新 `test_coupon_order_ownership.py:335-339` mock）。
  2. `MainActivity.java` 补 `local.getPort() > 0`、`path != null` 校验，L54/L67/L146 包 `try/catch (ActivityNotFoundException)` 并重置回调成员与弹出 Toast。
  3. `android_runtime.py` 移除两处 `before_request`，改为在最外层包装 `app.wsgi_app`（位于 `AccessGate` 与 `DispatcherMiddleware` 之外）强验 `lingxi_mobile` Cookie，不匹配即返回带安全头的 `403` JSON。
- **回归测试**：① 无本地记录时不同 `pCardNo` 的待付订单返回 `cancellable=False` 且无法取消，同 `pCardNo` 订单可正常取消；② `android_runtime` 中间件对无 Cookie 请求（含 `/access`、`/api/access/status`、`/recharge/api/accounts`）在进入 `AccessGate` 前直接返回 `403`。
- **验收标准**：无记录回退绝不误取消其他卡券订单；Android 令牌在最外层拦截且 WebView 回调零 NPE/未捕异常。

---

### Wave 2D · 前端健壮性、卸载防漏、旧页 JS 与接口契约（8 项：`R-M06`~`R-M11`, `R-M13`, `R-L02`）

#### P2-21 · `R-M06`：`RechargePage` 奖品抽屉与邀请弹窗跨账号串号/关闭复活及打卡设置缺防重提交
- **源码核实与涉及文件**：**已证实**。[`web/src/pages/recharge/RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx#L270-L310)、[`RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx#L395-L430)、[`RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx#L1177)、[`RechargePage.tsx`](../web/src/pages/recharge/RechargePage.tsx#L1279-L1357)。
- **根本原因**：`handleQueryAccount` 关闭抽屉后晚到回包使其复活且跨号覆写；`handleOpenInvite` 缺版本号与 `prev.account.id === login.id` 校验致跨号覆写；L1279 打卡设置弹窗 `onOk` 缺 `mutation` 防连击守卫。
- **修复方法**：新增 `prizesSeqRef`、`inviteSeqRef`、`mutationRef`、`mountedRef`（打开/关闭/卸载均递增版本号），回包更新前严格校验 `mountedRef.current && seq === *SeqRef.current` 及账号 ID 一致；抽取受同步 `mutationRef` 保护的 `handleSaveCheckinSettings`（同步统一 `handleRunWeeklyClaims`/`handleConfirmStop`）。
- **回归测试**：Vitest 测抽屉关闭后延迟回包不复活、A/B 切换晚到 A 不覆写 B、邀请弹窗跨号竞态、打卡设置双连击仅发 1 次 POST。
- **验收标准**：奖品抽屉与邀请弹窗零复活、零串号；打卡设置保存零重复提交。

#### P2-22 · `R-M07`：`MemberBenefitsPage` 资格核对缺请求版本守卫致跨账号/跨规格串号
- **源码核实与涉及文件**：**已证实**。[`web/src/pages/member-benefits/MemberBenefitsPage.tsx`](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L102-L146)、[`MemberBenefitsPage.tsx`](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L341-L377)、[`MemberBenefitsPage.tsx`](../web/src/pages/member-benefits/MemberBenefitsPage.tsx#L724-L730)。
- **根本原因**：`selectAccount` 未清空 `eligibilitySelection`；`handleCheckEligibility` 未校验 `requestIdRef`/`currentIdRef`/按 key 的尝试序号；切换 SKU 下拉项未失效在途核对。
- **修复方法**：`selectAccount` 与空账号分支同步清空 `eligibilitySelection` 并清 `eligibilityAttemptRef`；卸载递增 `requestIdRef`；`handleCheckEligibility` 入口记录 `targetId`/`epoch`/`attempt`，`try`/`catch` 写状态前三重校验；SKU `<Select onChange>` 递增该 key 序号并清旧结果。
- **回归测试**：Vitest 测 A->B 切号后晚到 A 资格结果不写入 B 且不继承 A 的 SKU 选择；同号切 SKU 后慢请求不覆写新 SKU 结果。
- **验收标准**：会员资格核对在切号与切规格并发下 100% 零串号。

#### P2-23 · `R-M08`：`ChunkErrorBoundary`「重试」未驱逐 `lazyComponents` 且父组件未重渲染致重试仍死锁
- **源码核实与涉及文件**：**已证实并发现第二耦合根因**。[`web/src/shell/WorkspaceApp.tsx`](../web/src/shell/WorkspaceApp.tsx#L191-L212)、[`WorkspaceApp.tsx`](../web/src/shell/WorkspaceApp.tsx#L286-L299)、[`WorkspaceApp.tsx`](../web/src/shell/WorkspaceApp.tsx#L583-L601)。
- **根本原因（双重耦合）**：① `lazyComponents` 永不删除 rejected 的 `React.lazy`；② **额外发现**：即便删掉 Map 条目，点「重试」仅在 `ChunkErrorBoundary` 内部调 `setState({hasError: false})`，`WorkspaceApp` 并不重渲染，导致 `this.props.children` 仍引用旧的 rejected `ActiveComponent` 实例并立即重抛！
- **修复方法**：① `getRouteComponent` 在 `spec.loader()` reject 时 `lazyComponents.delete(routeKey)`、resolve 时存入 `resolvedComponents` 并删除 `lazyComponents`；② 为 `ChunkErrorBoundary` 增可选 `onRetry?: () => void`（保持 `auditRegressions.test.tsx:86` 向后兼容）；③ `WorkspaceApp` 维护 `retryNonce` 状态，传入 `onRetry={() => { lazyComponents.delete(committed.routeKey); setRetryNonce(n => n + 1); }}` 并以 `key={`${committed.key}:${retryNonce}`}` 挂载 `<ActiveComponent />`。
- **回归测试**：Vitest 模拟动态导入第 1 次 reject、第 2 次 resolve，点击「重试」后断言 loader 真实执行第 2 次且页面恢复渲染。
- **验收标准**：瞬时网络/发版 chunk 失败后点击「重试」无需整页刷新即可成功恢复。

#### P2-24 · `R-M09`：`AccountManagerCore.cancelEditRemark` 漏调 `flushPendingReload()`
- **源码核实与涉及文件**：**已证实**。[`web/src/components/AccountManagerCore.tsx`](../web/src/components/AccountManagerCore.tsx#L207-L222)、[`AccountManagerCore.tsx`](../web/src/components/AccountManagerCore.tsx#L594-L605)。
- **根本原因**：编辑备注期间暂存的 `accounts-changed` 通知（`pendingReloadRef.current = true`）在取消编辑时未调用 `flushPendingReload()`。
- **修复方法**：在 `cancelEditRemark` 末尾调用 `flushPendingReload()` 并将其加入 `useCallback` 依赖数组。
- **回归测试**：Vitest 测进入备注编辑态 → 派发 `accounts-changed`（确认编辑期间不发请求）→ 点击取消编辑 → 立即触发 `/api/logins` 补刷。
- **验收标准**：取消备注编辑后零延迟接续处理暂存的账号更新通知。

#### P2-25 · `R-M10`：4 处前端页面卸载/Tab 切换清理不完整致后台请求、QR 会话与定时器泄漏
- **源码核实与涉及文件**：**已证实（发现 `PartnersTab` `active=false` 重设 `mountedRef=true` 细节）**。[`web/src/pages/checkin/PartnersTab.tsx`](../web/src/pages/checkin/PartnersTab.tsx#L120-L229)、[`web/src/pages/net-age/NetAgePage.tsx`](../web/src/pages/net-age/NetAgePage.tsx#L115-L294)、[`web/src/pages/coupons/CouponsPage.tsx`](../web/src/pages/coupons/CouponsPage.tsx#L183-L362)、[`web/src/pages/checkin/BeansTab.tsx`](../web/src/pages/checkin/BeansTab.tsx#L94-L185)。
- **根本原因**：4 处卸载/Tab 失活时未递增版本 ref 或未在 `await` 后双检 `mountedRef`/`activeRef`（`PartnersTab` 在 `startPartnerQr` 飞行中失活漏调 `cancelPartnerQr` 且重跑 effect 误把 `mountedRef` 置回 `true`；`NetAgePage` 漏增 `accountVersionRef`；`CouponsPage` 漏增 `requestVersionRef`/`reminderGenRef`；`BeansTab` 无 `mountedRef`/`activeRef` 失活仍继续调 `loadBeans()`）。
- **修复方法**：4 个组件分别拆分独立挂载 `mountedRef` effect、补齐 `activeRef` 与版本/代数 ref（在 cleanup 一律递增），并在每个 `await` 后双检挂载/激活/版本（`PartnersTab` 检测到失活或切号时主动 `void cancelPartnerQr(flow.flow_id)` 释放服务端 QR 会话）。
- **回归测试**：Vitest 针对 4 个组件分别测试在途请求期间卸载/切走 Tab：断言 `PartnersTab` 调 `cancelPartnerQr` 且不启轮询，`NetAgePage`/`CouponsPage` 停止剩余探测且不重设定时器，`BeansTab` 不调 `fetchCheckinBeans`。
- **验收标准**：4 页面卸载或切 Tab 后零孤儿请求、零泄露服务端 QR 会话、零残余定时器。

#### P2-26 · `R-M11`：原生/旧版活动页 JS 4 处健壮性与安全缺陷
- **源码核实与涉及文件**：**已证实**。[`activities/sunday_drama/static/sunday-drama.js`](../activities/sunday_drama/static/sunday-drama.js#L17-L27)、[`activities/daily_gold/static/daily-gold.js`](../activities/daily_gold/static/daily-gold.js#L37)、[`static/member-benefits.js`](../static/member-benefits.js#L34-L40)、[`static/member-benefits.js`](../static/member-benefits.js#L391)、[`static/star-day.js`](../static/star-day.js#L45-L184)。
- **根本原因**：`sunday-drama.js:24` 裸 `r.json()`（且 L17 `sunday()` 未判 `Number.isFinite`）；`daily-gold.js:37` 漏判 `Number.isFinite` 抛 `RangeError`；`static/member-benefits.js:36,391` 直赋 `link.href` 缺 `https:` 校验；`static/star-day.js:153` 传 `refresh` 给 click 监听致首参为 `MouseEvent`，强制 `openPage === true` 为 `false` 导致手动刷新不调 `/api/star-day/open`。
- **修复方法**：`sunday-drama.js` 改为 `r.text()` + 安全 `JSON.parse` 并守护 `sunday()` 时间解析；`daily-gold.js:37` 校验 `Number.isFinite` 回退 `Date.now()`；`static/member-benefits.js` 增 `/^https:\/\//i` 校验否则移除 `href` 并隐藏；`static/star-day.js:153` 改为 `() => refresh(true)`、L184 监听改为 `() => refresh(false)`。
- **回归测试**：Node/Vitest 测试非 JSON 502 HTML、非法 `server_time`、`javascript:alert(1)` 外链过滤及 `#star-refresh` 点击触发 `/api/star-day/open` 而 `focus` 仅触发 `/status`。
- **验收标准**：4 个旧版/活动页脚本零未捕获解析异常、零 `javascript:` 注入、手动刷新语义与 React 版完全一致。

#### P2-27 · `R-M13`：2 处前后端 TypeScript 接口契约不一致
- **源码核实与涉及文件**：**已证实**。[`web/src/api/netAge.ts`](../web/src/api/netAge.ts#L105-L107) vs [`features/net_age/_routes.py`](../features/net_age/_routes.py#L74-L82) & [`surprise_scheduler.py`](../features/net_age/surprise_scheduler.py#L201-L209)；[`web/src/api/types.ts`](../web/src/api/types.ts#L12) vs [`workspace/accounts/pool.py`](../workspace/accounts/pool.py#L21-L32)。
- **根本原因**：`runNetAgeSurpriseAuto` 误声明返回 `NetAgeSurpriseStatusResponse`（实际返回 `{ queued: boolean; message: string }`）；`AccountPublic.created_at` 误声明 `string`（实际为 Unix 秒级 `number`）。
- **修复方法**：在 `web/src/api/netAge.ts` 定义 `NetAgeSurpriseRunResponse { queued: boolean; message: string }` 作为返回值类型；`web/src/api/types.ts:12` 改为 `created_at?: number`。
- **回归测试**：`cd web && npm run typecheck` 通过 + Vitest 类型与响应契约断言。
- **验收标准**：前后端 TypeScript 契约 100% 匹配，零 `tsc --noEmit` 错误。

#### P2-28 · `R-L02`：前端细粒度事件与组件健壮性瑕疵（8 文件，统一方案 U8）
- **源码核实与涉及文件**：**已证实**。新建 `web/src/core/storage.ts`（U8）；[`WorkspaceShell.tsx`](../web/src/shell/WorkspaceShell.tsx#L250-L393)、[`NetAgePage.tsx`](../web/src/pages/net-age/NetAgePage.tsx#L307)、[`StarDayPage.tsx`](../web/src/pages/star-day/StarDayPage.tsx#L210-L1186)、[`LingxiChatPage.tsx`](../web/src/pages/lingxi-chat/LingxiChatPage.tsx#L97-L260)、[`UpdateNotifier.tsx`](../web/src/shell/UpdateNotifier.tsx#L47-L139)、[`CheckinPage.tsx`](../web/src/pages/checkin/CheckinPage.tsx#L148-L221)、[`activities/seven_day/static/seven-day.js`](../activities/seven_day/static/seven-day.js#L212)、[`activities/wechat_checkin/static/web-checkin.js`](../activities/wechat_checkin/static/web-checkin.js#L23-L132)。
- **根本原因**：`WorkspaceShell` 漏发 `'net-age-counts-updated'` 致 `NetAgePage:307` 死监听、`focus`+`visibilitychange` 双发 `refreshIssues`、4 个组件裸调 `localStorage`/`sessionStorage`；`StarDayPage` 短信弹窗每次输入重建 1s 倒计时、卸载未 abort `catalogAbortRef`、设置弹窗缺防连击；`LingxiChatPage` ref 滞后且 `connectAccount` 缺卸载检查；`seven-day.js` 首次未发短信即显「重新获取」；`web-checkin.js` 独立模式报错文案误提「共享池」且操作按钮缺防连击。
- **修复方法（U8）**：
  1. 新增 `web/src/core/storage.ts`（`safeStorageGet`/`safeStorageSet`）替换 4 组件裸 WebStorage 调用。
  2. `WorkspaceShell` 补派发 `WORKSPACE_EVENTS.netAgeCountsUpdated`（统一事件名常量）并对 `visibilitychange` 后 500ms 内的 `focus` 去重。
  3. `StarDayPage` 倒计时依赖收敛为 `Boolean(smsModal)`、卸载 abort `catalogAbortRef`、设置弹窗 `onOk` 同步 ref 防连击；`LingxiChatPage` 同步更新 `switchingRef`/`streamingRef` 并守卫卸载。
  4. `seven-day.js:212` 依据 `smsExpires.has(claimAccount.id)` 区分「获取验证码」/「重新获取验证码」；`web-checkin.js` 修正独立模式提示文案并增 `pendingOps` `Set` 及表单防重布尔守卫。
- **回归测试**：Vitest 覆盖 `net-age-counts-updated` 派发、`focus` 去重、抛错 WebStorage 容错、`StarDayPage` 倒计时不重建与设置防连击；Node 测试 `seven-day.js` 与 `web-checkin.js`。
- **验收标准**：8 文件全部瑕疵归零，网龄页角标事件联动生效。

---

### Wave 2E · 性能架构、构建瘦身与回归测试全量收口（8 项：`R-M28`, `R-M29`, `R-M26`, `R-M27`, `R-M12`, `R-M30`, `R-L03`, `R-M15`）

#### P2-29 · `R-M28`：`vendor-antd` 分包、零 `antd` 的 `feature-disabled`、`p0-sandbox` 构建门控与空闲轮询退避
- **源码核实与涉及文件**：**已证实**（实测 `vendor-antd` = `933.01 KB` raw / `293.03 KB` gz）。[`web/vite.config.ts`](../web/vite.config.ts#L19-L58)、[`web/src/entries/feature-disabled.tsx`](../web/src/entries/feature-disabled.tsx)、[`web/src/core/styles/tokens.css`](../web/src/core/styles/tokens.css#L240-L250)、[`web/src/shell/WorkspaceShell.tsx`](../web/src/shell/WorkspaceShell.tsx#L395-L401)、[`web/src/pages/lingxi-tasks/LingxiTasksPage.tsx`](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx#L155-L157)。
- **根本原因**：`vendor-antd` 打包全部 `antd`/`@ant-design`/`rc-*`/`dayjs` 且被 `feature-disabled` 同步拉入；`p0-sandbox` 仍无条件输出生产目录；`LingxiTasksPage` 空闲恒定 2s 轮询，壳层轮询过密。
- **修复方法**：
  1. `feature-disabled.tsx` 移除 `antd`/`WorkspaceProviders`/`WorkspaceShell`，改用轻量原生卡片 + `useWorkspaceTheme()`（同步排除 `tokens.css` 骨架规则），实现零 `antd`。
  2. `web/vite.config.ts`：仅在 `process.env.LINGXI_UI_SANDBOX === '1'` 时将 `p0-sandbox` 加入 `rollupOptions.input`；拆出无循环告警的 `vendor-dayjs`、`vendor-cssinjs`、`vendor-icons`、`vendor-table`，缩减主 `vendor-antd` 体积。
  3. `LingxiTasksPage` 有活跃任务或 60s 内将触发任务时保持 `2000ms`，其余空闲退避至 `10000ms`；`WorkspaceShell` 放宽 `refreshFeatures`（15s->30s）与 `refreshIssues`（10s->20s）。
- **回归测试**：校验生产构建 `static/ui/.vite/manifest.json` 确认 `feature-disabled` 零引用 `vendor-antd`/`workspace-shell`、不含 `p0-sandbox`、构建零循环分包警告；`tests/test_ui_assets.py` 与 Vitest 空闲退避计时测试通过。
- **验收标准**：`feature-disabled` 首屏 JS 降至 ~10 KB 级；生产产物不含 `p0-sandbox`；轮询显著降频。

#### P2-30 · `R-M29`：`features/checkin/beans.py` 消除重复 `TASK_LIST` 与无用 `getExchangeList` 请求
- **源码核实与涉及文件**：**已证实（附 `_browse()` 清 `pending` 关键约束）**。[`features/checkin/beans.py`](../features/checkin/beans.py#L186-L202)、[`beans.py`](../features/checkin/beans.py#L582-L607)。
- **根本原因**：`_perform_tasks()` L600 `_state()` 已拉取 `TASK_LIST` + `CATALOG`，L607 立刻重复 POST `TASK_LIST`；`_browse()` L582 每条任务调 `_state()` 额外发无用 `CATALOG`（`getExchangeList`）。
- **修复方法**：`_tasks()` 返回 `(normalized, raw)`，`_perform_tasks()` L607 复用 L600 原始列表省去重复 `TASK_LIST`；`_browse()` 改调轻量 `_refresh_tasks_after_browse()` 仅拉 `TASK_LIST`（含 `TASK_INFO` 回退）并**显式保留 `task['state'] in {'claimable', 'claimed'}` 时 `self._save(login_id, {})` 清空 `pending`**（保留 L660 末尾 `_state()` 以更新真实云豆余额）。
- **回归测试**：在 `tests/test_checkin_beans.py` 统计 `_perform_tasks()` 上游请求次数，验证 `TASK_LIST` 减 1 次、`_browse()` 期间 `CATALOG` 呼叫为 `0` 次，且 `pending` 正常清空。
- **验收标准**：云豆任务上游冗余请求消除，功能与状态机 100% 等价。

#### P2-31 · `R-M26`：`AppLoginSession` 同域多步流程复用单次 `Session` 减少重复 TLS 握手
- **源码核实与涉及文件**：**已证实（运行代码 53 处 `requests.Session(`；明确不做跨操作全局池）**。[`workspace/accounts/login.py`](../workspace/accounts/login.py#L210-L357)。
- **根本原因**：`AppLoginSession.call()` 在 `transport is None` 时每次 RPC 新建/关闭 `Session`，致 `refresh()`（2–3 次同域调用）与 `send_sms()`（2 次同域调用）重复完整 TLS/HTTP2 握手；同时经核查，`curl_cffi.Session` 跨操作全局池化会引发 `FeatureSession` 租约过期、非线程安全、HTTP/2 空闲断连与账号隔离风险，而 `checkin/client.py` 与 `coc_client.py` 已在单操作内复用会话。
- **修复方法**：在 `AppLoginSession` 新增 `@contextmanager def _scoped_transport(self)` 供 `refresh()` 与 `send_sms()` 在单次操作生命周期内复用 1 个 `requests.Session()`（退出自动关闭），**关键细节**：在 `initialize()` 末尾调用 `client.cookies.clear()` 避免匿名初始化 Cookie 污染后续 `REFRESH_PATH` 的 `self.cookie`。
- **回归测试**：在 `tests/test_app_refresh.py` 断言 `AppLoginSession.refresh()`（含 `INIT_PATH` + `REFRESH_PATH` + `AUTH_REFRESH_PATH`）仅创建 `1` 个 `requests.Session()`，且 `REFRESH_PATH` 不携带匿名 `INIT_PATH` Cookie；`test_app_login.py`/`test_session_recovery.py` 全通过。
- **验收标准**：`refresh()` 与 `send_sms()` 同域握手降至 1 次，账号隔离零受损。

#### P2-32 · `R-M27`：收敛无上限并发与常驻线程池（统一方案 U5，按已确认决策 D 界定范围）
- **源码核实与涉及文件**：**已证实（保留 `LingxiScheduler` 1–1024 可配置并发与抢购独立池）**。[`recharge/app.py`](../recharge/app.py#L411)、[`workspace/feature_runtime.py`](../workspace/feature_runtime.py)、非抢购调度器初始化、`activities/{daily_gold,seven_day}/`。
- **根本原因**：11 个常驻业务池共 75 线程 + `recharge/app.py:411` `max_workers=len(ids)` 无上限；而 `LingxiScheduler` 1–1024 并发受 `tests/test_lingxi_queue.py` 与 `AGENTS.md` 保护，抢购池不可被常规任务饿死，`activities/__init__.py` `sys.modules` 别名系 Format-1 上传插件兼容层。
- **修复方法**（按已确认决策 D 聚焦安全高收益项）：
  1. `recharge/app.py:411` 封顶为 `max_workers=min(len(ids), 8)`。
  2. `workspace/feature_runtime.py` 新增共享有界常规后台池（`max_workers=16`，支持优雅停机），将 `monthly_coupon`、`checkin/beans`、`net_age/surprise_scheduler`、`recharge/checkin`、`daily_gold`、`seven_day`、`sunday_drama`、`checkin_common` 迁移共享（保持测试可注入自定义 `executor`），**保持 `checkin/flash.py`、`checkin/scheduler.py`、`star_day/scheduler.py` 抢购池独立**且保留 `LingxiScheduler` 可配置 `1..1024` 并发。
  3. 内置 `daily_gold`/`seven_day` 改显式 `workspace.*`/`features.*` 导入（保留 `activities/__init__.py` 兼容 Format-1 插件）。
  4. `app.py` 与 5 个 >1000 行 TSX 文件的结构性拆分另立专项重构 PR，不与本轮缺陷修复耦合。
- **回归测试**：全量运行 `test_recharge_activity.py`、`test_lingxi_queue.py`、`test_feature_control.py`、`test_activity_plugins.py` 并验证常规常驻线程峰值从 75 降至 <=32（抢购池独立）。
- **验收标准**：无上限并发消除，常规线程池显著收敛，抢购精度与灵犀高并发测试 100% 保持。

#### P2-33 · `R-M12`：消除拆分遗留 `_s()`/`_u()` 循环导入、损坏 docstring、67 处死导入与 `getBigNetToken`/`APP_TOKEN_PATH` 收口
- **源码核实与涉及文件**：**已证实（AST 核查 67 处真死导入 + 单测 monkeypatch 接缝）**。[`features/net_age/`](../features/net_age/)、[`features/member_benefits/`](../features/member_benefits/)、[`features/coupons/`](../features/coupons/)、[`features/mobile_rights/auth.py`](../features/mobile_rights/auth.py#L4-L14)、[`activities/sunday_drama/video.py`](../activities/sunday_drama/video.py#L2-L5)、[`app.py`](../app.py#L4-L12)、[`workspace/accounts/tokens.py`](../workspace/accounts/tokens.py)。
- **根本原因**：大文件拆分残留 444 处 `_s()`/`_u()` 双向循环导入、`net_age/_client.py:132` 正则损坏 docstring、67 处真死导入、`_starbucks_ticket` 未复用 `fetch_big_net_token` 及 2 处跨业务导 `monthly_coupon.auth.APP_TOKEN_PATH`。
- **修复方法**（严防破坏单测 monkeypatch 接缝）：
  1. 清理 67 处真死导入（保留公共重导出 `register_net_age`/`register_member_benefits`），修复 `_client.py:132` docstring 为 `Python's HTTPSConnection`。
  2. `member_benefits/_starbucks.py:21-42` 切至 `workspace.accounts.tokens.fetch_big_net_token` 与 `APP_AUTH_FAILURE_CODES`（校验畸形 JSON 仍抛 `MEMBER_FORMAT`）；移除 2 处跨业务 `APP_TOKEN_PATH` 导入。
  3. 在 `features/net_age/`、`features/member_benefits/`、`features/coupons/` 各建无依赖 `_common.py` 承载纯常量、错误类与无状态辅助函数（`service.py`/`use.py` 重导出兼容），大幅消除双向循环导入；对被单测直接 monkeypatch 的少量接缝（`CouponAlipay`/`socket`/`CouponCashierH5`/`HTTPSConnection`/`requests`/`NetAgeClient`/`time.monotonic`/`slide_position`/`DISCOUNT_SMS_COOLDOWN`）保持可注入或同 PR 同步更新对应测试。
- **回归测试**：全量运行 `test_net_age*.py`、`test_member_benefits.py`、`test_coupon_*.py`、`test_mobile_rights.py`、`test_sunday_drama.py`，并做 AST 检查确认零新增死导入与零循环导入异常。
- **验收标准**：67 处死导入清零、`getBigNetToken`/`APP_TOKEN_PATH` 100% 收口、docstring 修复、单测全绿。

#### P2-34 · `R-M30`：Docker 镜像去服务端冗余 `Pillow`（顺修 Android 二维码 Bug）与无用打包文件（方案纠偏，保留 `static/`）
- **源码核实与涉及文件**：**部分证实（跨平台关键纠偏）**。[`features/checkin/partner_qr.py`](../features/checkin/partner_qr.py#L68-L69)、[`requirements.txt`](../requirements.txt#L6-L10)、[`requirements-desktop.txt`](../requirements-desktop.txt)、[`Dockerfile`](../Dockerfile#L27-L33)、[`.dockerignore`](../.dockerignore#L5-L6)、[`tests/test_partner_qr.py`](../tests/test_partner_qr.py#L42)。
- **根本原因与纠偏事实**：
  1. 服务端仅 `partner_qr.py:68` 依赖 `Pillow`（切换纯 Python `qrcode.image.svg.SvgPathImage` 后，不仅 Docker 可移除 ~10–15 MB `Pillow`，还**顺带修复 Android 因 `build.gradle` 缺 `Pillow` 导致的淘宝二维码崩溃 Bug**）；Windows 托盘图标仍需 `Pillow`，移入 `requirements-desktop.txt` 即可。
  2. `.dockerignore` 剔除根 `package*.json`、`Dockerfile:27` 显式拷贝 `app.py activity_packages.py runtime_paths.py` 剔除 `desktop.py`、`.dockerignore` 仅对 Docker 排除 `/recharge/member_benefits_runtime/assets/wheel-0.0.8/`（**严禁**排除 `wheel_runtime.js`，且不删仓库内 `wheel-0.0.8/` 保留诊断能力）。
  3. **纠偏（按已确认决策 E 执行）**：`static/` 55 文件中 25 个（396 KB）为内置活动页、验证码 iframe、图标与许可证运行期必需，另 30 个（491 KB）用于 `LINGXI_UI_LEGACY_ROUTES` 回滚与 `.mjs` 回归测，**完整保留 `static/` 不裁剪**。
- **修复方法**：`partner_qr.py:68` 切 `SvgPathImage` 返回 `data:image/svg+xml;base64,...`（更新 `tests/test_partner_qr.py:42`）；`Pillow` 从 `requirements.txt` 移入 `requirements-desktop.txt`；更新 `Dockerfile` 与 `.dockerignore` 剔除根 `package*.json`、`desktop.py` 与 Docker 侧 `wheel-0.0.8/`。
- **回归测试**：在无 `PIL` 环境下验证 `PartnerQr` 生成合法 SVG Data URI；运行 `test_partner_qr.py`、`test_ui_assets.py`、`smoke_docker.py`（验证内置活动页与验证码页 HTTP 200）。
- **验收标准**：Docker 镜像减少 ~10–15 MB 且无冗余桌面/开发文件；Android 淘宝二维码无需 `PIL` 正常工作；Windows 桌面托盘构建不受影响。

#### P2-35 · `R-L03`：清零 Vitest `act(...)` 警告、收敛 `CurlCffiWarning`、删 `recharge.ts` 多余导出与更正原报告变量名笔误
- **源码核实与涉及文件**：**已证实（附保留 TLS 指纹约束）**。[`web/src/test/p2AccountsAndInfo.test.tsx`](../web/src/test/p2AccountsAndInfo.test.tsx#L110-L136)、[`web/src/test/p0AndShell.test.tsx`](../web/src/test/p0AndShell.test.tsx#L215-L225)、[`web/src/test/auditRegressions.test.tsx`](../web/src/test/auditRegressions.test.tsx#L46-L77)、[`web/src/test/setup.ts`](../web/src/test/setup.ts)、[`features/member_benefits/protocol.py`](../features/member_benefits/protocol.py#L43-L60)、[`activities/net_age_transport.py`](../activities/net_age_transport.py#L123-L161)、[`web/src/api/recharge.ts`](../web/src/api/recharge.ts#L116-L167)、[`fix/PROJECT_AUDIT_REPORT.md`](./PROJECT_AUDIT_REPORT.md#L291)。
- **根本原因**：3 个 Vitest 文件裸派发事件/等待计时器未包 `act(...)` 且 `setup.ts` 未 stub `window.scrollTo`；`curl_cffi` 对 `impersonate='chrome150'` 叠加 `ja3`/`akamai`/`extra_fp` 每次请求发 `CurlCffiWarning`；`recharge.ts` 有 2 个文件内专用多余 `export`；原报告 L291 误写 `LINGXI_ENABLE_SANDBOX=1`。
- **修复方法**：① 3 个测试文件补齐 `act(...)` 与异步等待结算，`setup.ts` 补 `window.scrollTo` stub；② `protocol.py:60` 与 `net_age_transport.py:151,161` **保留 `impersonate='chrome150'`**（绝不破坏基础 ALPS/证书压缩指纹），仅针对该精确正则消息在 `.request()` 周围局部过滤 `CurlCffiWarning`；③ 去除 `recharge.ts` 中 `getRechargeBase`/`rechargeApiRequest` 的 `export`；④ 更正 `fix/PROJECT_AUDIT_REPORT.md:291` 为 `LINGXI_UI_SANDBOX=1`。
- **回归测试**：`cd web && npx vitest run` stderr 零 `not wrapped in act(...)`；Python 单测验证 `_RiskTransport.request` 与 `NetAgeSession.request` 零 `CurlCffiWarning`。
- **验收标准**：前后端测试输出干净零噪音警告；原审计报告全部 2 处勘误修正完成。

#### P2-36 · `R-M15`：关键审计回归测试全量补齐与弱 Mock 治理（随波次落地 + Wave 2E 收口）
- **源码核实与涉及文件**：**已证实**。[`tests/test_audit_regressions.py`](../tests/test_audit_regressions.py)、[`web/src/test/auditRegressions.test.tsx`](../web/src/test/auditRegressions.test.tsx) 及 7 个当前 0 覆盖的前端页面/入口测试。
- **根本原因**：首轮仅补 6 个后端 + 4 个前端用例且含孤立弱 Mock，直接放行了 `R-C01`~`R-C05`、`R-H01`、`R-M08` 等严重回归；前端 14 个页面目录中 `AccountsPage`、`CheckinPage`（含 `BeansTab`/`PartnersTab`/`TeamsTab`）、`LingxiChatPage`、`MemberBenefitsPage` 及 `feature-disabled`/`account-bridge` 尚无 Vitest 用例。
- **修复方法**：
  1. **随波次同步门禁**：每个 P0/P1/P2 波次必须同时合入对应的「先复现失败、修复后通过」真实持久化/父子联动集成测试（禁止孤立空存储弱 Mock）。
  2. **Wave 2E 补盲收口**：补齐 7 个未覆盖前端页面与入口的 Vitest 核心交互、切号竞态与卸载清理用例，补齐后端流式 ZIP 炸弹、多调度器 `load_error` 与真实启停生命周期测试。
- **回归测试**：全量 Python + Node + TypeScript + Vitest + Vite 生产构建 + Docker 冒烟套件。
- **验收标准**：62 项修复 100% 具备对应自动化回归测试，前端全部 14 个页面目录与关键入口均纳入 Vitest 覆盖。

---

## 十一、分波次验证门禁与既有测试联动清单

### 11.1 须同步联动更新的既有测试（防误判回归）

| 既有测试文件 | 关联修复项 | 联动原因与精确调整方式 |
| --- | --- | --- |
| [`tests/test_session_recovery.py`](../tests/test_session_recovery.py#L69-L80) | `R-M21` | L77 原期望 `load_error` 下 `remember()` 不抛错；改断言 `assertRaises(LoginStorageError)` 并继续校验原库未被覆盖 |
| [`tests/test_access_security.py`](../tests/test_access_security.py#L136-L146) | `R-H17` | L136–146 原用 `/_desktop/info` 测本机免登录放行；改为测试 `POST /_desktop/open` 与 `/_desktop/quit`（`/_desktop/info` 改测需登录） |
| [`tests/test_member_benefits_risk_runtime.py`](../tests/test_member_benefits_risk_runtime.py#L51-L76) | `R-H15`, `R-M19` | L52 改用 `DFP_DEFAULT_SERVER`；验证 `ANDROID=True` 默认走 `_run_wheel_python`（`trace_env=True` 保留测试 `_android_wheel` 桥） |
| [`tests/test_coupon_captcha.py`](../tests/test_coupon_captcha.py#L47-L92) | `R-M16` | 原断言向上游发送本机 `http://127.0.0.1:5500` `Origin`；改为断言官方 `https://touch.10086.cn` / `https://login.10086.cn` |
| [`tests/test_coupon_order_ownership.py`](../tests/test_coupon_order_ownership.py#L335-L339) | `R-L05` | mock 订单补充 `coupon_linked=True` / 原始 `pCardNo` 匹配测试 |
| [`activities/wechat_checkin/tests/test_wechat.py`](../activities/wechat_checkin/tests/test_wechat.py#L84-L94) | `R-M25` | 兼容传共享 ID 经映射后断言 `_phone_id(SNAPSHOT['phone'])` 而非原始 `'a'` |
| [`tests/test_activity_plugins.py`](../tests/test_activity_plugins.py) | `R-M18` | 上传夹具改为生成临时 Ed25519 密钥对并附带真实 `X-Package-Signature` |
| [`tests/workspace_test_support.py`](../tests/workspace_test_support.py#L12-L18) + 5 个直连测试 + [`build_tools/smoke_docker.py`](../build_tools/smoke_docker.py#L55-L59) | `R-M17` | `SignedInWorkspaceClient` 自动携带 `X-CSRF-Token`；5 个直连 `create_app` 测试与 Docker 冒烟补充 CSRF 头 |
| [`tests/test_partner_qr.py`](../tests/test_partner_qr.py#L42) | `R-M30` | 二维码前缀断言由 `data:image/png;base64,` 更新为 `data:image/svg+xml;base64,` |

### 11.2 每波次结束必跑验收命令

```bash
# 1. Python 全量单元测试（含 activities 子测试）
.venv/bin/python -m unittest discover -s tests -p 'test_*.py' \
  && .venv/bin/python -m unittest discover -s activities -p 'test_*.py'

# 2. 旧版页面与活动页 Node 工作流测试
node --test tests/*.mjs activities/*/tests/*.mjs

# 3. 前端 TypeScript 严格类型检查 + Vitest（要求 stderr 零 act 警告）+ Vite 生产构建
cd web && npm run typecheck && npx vitest run && npm run build && cd ..

# 4. Docker 生产镜像构建与冒烟验收（Wave 0 完成 R-H18 后及最终收口必跑）
python3 build_tools/smoke_docker.py
```

### 11.3 总完成验收标准（Definition of Done）
1. **62 项追踪矩阵 100% 闭环**（`[x]`），且 `S-03` 7 条边界零越界。
2. 全量 Python / Node / TypeScript / Vitest / Vite 构建 / Docker 冒烟全部 100% 通过，Vitest stderr 零 `act(...)` 警告，Python 零 `CurlCffiWarning` 与零 `DeprecationWarning`。
3. 无新增外部运行时依赖，严格遵守 [`AGENTS.md`](../AGENTS.md) 全部业务与开发约定（凭据复用、账号隔离、统一外部数据目录、微信独立运行、星动日 2h 复用与 `-800` 止损、周三充值日与每日补做语义、不削减抢购并发与精度、后台静默不弹窗）。
4. Windows、Linux、macOS、Docker、Android 五端兼容性矩阵逐项核验无退化，[`fix/PROJECT_AUDIT_REPORT.md`](./PROJECT_AUDIT_REPORT.md) 两处不实/笔误批注完成更正。
