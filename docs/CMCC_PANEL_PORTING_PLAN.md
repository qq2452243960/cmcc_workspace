# `cmcc-panel` 对比分析与六大活动模块移植方案（Linux / Docker 版）

> **文档状态**：方案设计阶段（未修改业务代码）  
> **目标运行环境**：仅面向 **Linux 源码 / Docker**（`python:3.13-slim-bookworm`，不涉及 Windows 客户端、Android APK、DPAPI、Javet、NTFS ACL 或 PyInstaller 适配）  
> **移植目标**：灵犀福利官、灵犀口令自动取词与复查、AI 豆苗养成记、评价有礼、爱购日秒杀、移动云盘任务  
> **核心约束**：严格遵守 [AGENTS.md](../AGENTS.md) 与 [ACTIVITY_PLUGIN.md](./ACTIVITY_PLUGIN.md) —— 纯 Python / 进程内运行时实现（零浏览器自动化、零 Chrome CDP）、统一仓库外加密存储、按官方认证域与有效期持久化复用凭据、写前落盘防重且结果不确定绝不自动重放、每日全账号自动纳入并支持晚启动补做、本地页面完成全流程闭环。

---

## 1. `cmcc-panel` 与本项目核心差异总览

| 维度 | `cmcc-panel` | 本项目（`lingxi-workspace`） |
| --- | --- | --- |
| **产品定位** | 轻量级「脚本调度面板」（卡片 + Cron + 子进程跑脚本 + SSE 日志 + 中奖汇总 + 推送） | 重交互「本地业务工作台 + 自动化平台」（账单/余量/退订、卡券核价与充值支付、灵犀对话/定时、多权益与可插拔活动包） |
| **后端与依赖** | 无框架（标准库 `ThreadingHTTPServer`），仅 `curl_cffi` + `pycryptodome` | `Flask 3.1` + `Waitress` + `/recharge` WSGI 子应用 + `PlatformManager` 插件体系；依赖 `cryptography`、`curl_cffi`、`mini-racer`(V8)、`opencv-python-headless`、`imageio-ffmpeg` |
| **前端架构** | 零构建原生 HTML/CSS/JS（4 个文件约 3.1K 行） | React 19 + Ant Design 6 + TypeScript 7 + Vite 7（18 入口 MPA/SPA），兼顾自包含活动包模板 |
| **登录门槛** | **需先抓包导入含 `xk` 的 HAR / 加密登录体**，再走 `autoLogin` 或带档案短信登录；无滑块处理 | 完整 `startInit` + 3DES `client_id`，**零抓包直接手机号 + 短信登录**，支持 `214100` 滑块验证代理与后台 `refreshSession` 续期 |
| **存储与安全** | 项目内 `data/panel.db` **明文存储**凭据/密码/推送密钥、环境变量明文传参、无 CSRF/Origin/CSP 校验 | 强制仓库外目录 + `FileCredentialCipher`（`0600` Fernet）加密落库、防密钥分裂、`AccessGate` 8 位密码 + 指数退避 + Origin/CSRF/Nonce CSP + 插件 Ed25519 验签 |
| **凭据复用** | 仅持久 `app_token` 与主 `session_token`，多数脚本按入口反复重新换票 | [CredentialCache](../workspace/accounts/credentials.py) + [WorkspaceSessionCoordinator](../workspace/session_coordinator.py) 按域持久化复用、并发合并恢复、四级代际防脏写 |
| **任务执行与调度** | 每任务独立子进程；Cron 每 0.5s 轮询，离线错过不补跑；存在模块级全局写标记 | 单进程内存调度（16 线程 `SharedBackgroundPool` + 抢购/灵犀专用线程池）；支持晚启动/恢复登录核对官方状态补做与每日失败抑制 |
| **浏览器依赖** | 正常任务已转纯 HTTP/WebSocket，但遗留 5 个 Chrome CDP 模块，且云盘数美 `cloud_device` 仍依赖本机 Chrome CDP 采集 | 零浏览器自动化、零 WebView 业务执行；仅在官方风控 JS 场景使用进程内 `mini-racer` V8 沙箱 + Python 域名白名单网络桥 |

---

## 2. 总体架构与模块落位

### 2.1 六大模块落位建议

本项目提供两类业务承载方式：
- **`features/`**：永久内置核心业务（挂在 [app.py](../app.py)，配套 React/AntD 页面）。
- **`activities/`**：由 [PlatformManager](../workspace/platform_manager.py) 托管的活动包模块（含 `manifest.json`、独立蓝图、自包含前端页、独立功能开关、短期活动到期自动停用、ZIP 导出与清理）。

推荐落位如下：

| 序号 | 目标活动 | `cmcc-panel` 参考源 | 推荐落位 | `temporary` | 理由 |
| --- | --- | --- | --- | --- | --- |
| 1 | **AI 豆苗养成记** | `cmcc-panel/server/cmcc/coc_activities.py`、`coc_task_scope.py` | `activities/ai_seed/` | `true` | 官方页面配置含明确 `startTime`/`endTime`，契合短期活动自动到期机制 |
| 2 | **评价有礼** | `cmcc-panel/server/cmcc/extra_activities.py`（`rate_gift`） | `activities/rate_gift/` | `false` | 长期常规活动，独立 `qwhdhub/assess` 会话域，便于独立开关 |
| 3 | **爱购日秒杀** | `cmcc-panel/server/cmcc/aigou_seckill.py`、`timer_helper.py` | `activities/aigou_seckill/` | `true` | 场次型抢购活动（活动 ID `17523`），易按周期调整或下线 |
| 4 | **灵犀口令自动取词与复查** | `cmcc-panel/server/cmcc/lingxi_activity.py`、`scripts/cmcc/kouling_claim.py` | `activities/lingxi_kouling/`（备选：并入 `features/lingxi/`） | `false` | 独立插件便于独立启停与活动下线；底层仍复用宿主 `features/lingxi` 的鉴权与 SSE 传输层 |
| 5 | **灵犀福利官** | `cmcc-panel/server/cmcc/lingxi_welfare.py`、`lingxi_entry.py`、`lingxi_session.py`、`lingxi_welfare_clockin.py` | `activities/lingxi_welfare/` | `false` | 跨 `qwhdhub` + 灵犀聊天 + `coc3` 三域，周打卡与三档阶梯券有独立状态机 |
| 6 | **移动云盘任务** | `cmcc-panel/server/cmcc/cloud_activity.py`、`cloud_client.py`、`cloud_ai.py`、`cloud_survey.py`、`cloud_h5.py` | `activities/cloud_tasks/` | `false` | 自成体系（139 云盘多域 + 11 项子任务 + 问卷 + 设备指纹），独立活动包最利于灰度启用与隔离 |

### 2.2 全模块统一的底层替换规则

迁入本项目时，以下底层实现必须统一替换，**不得直接搬运 `cmcc-panel` 写法**：

1. **加密库替换（零新增依赖）**：将 `cmcc-panel` 的 `pycryptodome`（`Crypto.Cipher` / `Crypto.PublicKey`）全部改用本项目已有的 `cryptography==50.0.0`（[requirements.txt](../requirements.txt)），覆盖 AES-128/256-CBC、AES-128-ECB、PKCS7 与零填充、RSA PKCS1v15。
2. **HTTP 传输层替换**：将直连 `curl_cffi.requests` 全部改为 `from workspace.http_transport import requests`（[http_transport.py](../workspace/http_transport.py)），自动受 `FeatureSession` 租约保护（功能关闭立即阻断出站业务请求）。
3. **移除全局写标记与项目目录落盘**：
   - 彻底废弃 `cmcc-panel/server/cmcc/execution.py` 中的模块级全局变量 `_BUSINESS_WRITE_STARTED`（长驻多线程服务中会跨账号串扰）。
   - 彻底移除项目内 `data/locks/`、`data/cloud-ai/`、`data/cloud-share/`、`data/panel.db` 与环境变量明文传参。
   - 所有运行状态、写前意图（Write-Ahead Intent）、每日抑制标记、历史记录均通过 `storage.load_activity_data` / `save_activity_data` 写入仓库外加密 SQLite（`activity_state` 表，`BEGIN IMMEDIATE` 原子事务天然取代文件锁）。
4. **调度与并发接入**：
   - 常规每日/周期任务接入宿主 [SharedBackgroundPool](../workspace/feature_runtime.py)（16 线程有界池），用 `Event.wait` 取代阻塞式 `time.sleep`；移除 `@paced` 对页面只读查询的阻塞（仅保留官方要求的 5 秒浏览停留及后台批处理节奏）。
   - 爱购日秒杀保留**独立抢购线程池与高精度校时**（复用 [flash.py](../features/checkin/flash.py)），凭据准备与抢购发送分离。
5. **插件宿主扩展与清理保护**：
   - 在 [platform_manager.py](../workspace/platform_manager.py) 的 `PACKAGE_SAFE_EXTENSIONS` 按需暴露只读/协调依赖；
   - 在 `BUILTIN_CLEANUP` 中**严禁列入跨模块共享凭据 Scope**，防止删除单个活动时误清其他模块的缓存会话。
6. **会话协调器接入**：各模块实现 `busy_login(login_id)`、`forget(login_id)`、`scheduler.login_restored(login_id)`、`stop(wait=True)` 与 `metadata()`，统一纳入 [WorkspaceSessionCoordinator](../workspace/session_coordinator.py)。

---

## 3. 全域凭据复用与缓存矩阵

经逐行核对，这 6 个模块涉及的认证域大多已在现有项目中建立，可高度复用（严格遵循 [AGENTS.md](../AGENTS.md) 同账号、同认证域按官方有效期复用、合并并发获取的约定）：

```mermaid
flowchart LR
    APP["共享 APP 主会话\nUnifiedLogins (cookie / profile / xk)"]

    APP -->|"原有 1 步 sso/jsession"| LX["灵犀 H5 authCode\nSavedLogin.token + lingxi:h5-session"]
    APP -->|"原有 qwhdsso/login"| QW_MARK["qwhdmark:1021122301\n(签到有礼 / 周日追剧 / 福利官 / 口令)"]
    APP -->|"独立 actUrl 换票"| QW_ASSESS["qwhdhub:assess:1024071116\n(评价有礼专用，防串活动)"]
    APP -->|"已有 userLoginV2 ticketType=11"| COC3["national-rights-market:member-benefits\n(会员领取 / AI豆苗 / 爱购秒杀 / 福利官COC3)"]
    APP -->|"getBigNetToken source=001005"| YDRZ["一次性 YDRZ ticket (不缓存)"]

    YDRZ --> CL_ACT["cloud:activity\nm.mcloud.139.com (jwtToken)"]
    YDRZ --> CL_FILE["cloud:file\nyun.139.com 文件/分享 (cpid=292)"]
    YDRZ --> CL_AI["cloud:ai\nai.yun.139.com AI助手 (cpid=255)"]
```

| 认证域 | 缓存 Scope | 复用范围 | 有效期与恢复策略 | 隔离与避坑注意点 |
| --- | --- | --- | --- | --- |
| **COC3 Rights Market** (`dev.coc.10086.cn/coc3`) | **直接复用** [SESSION_SCOPE](../features/member_benefits/_common.py)（`national-rights-market:member-benefits`） | 会员领取 + **AI 豆苗** + **爱购日秒杀** + **灵犀福利官 COC3 打卡** | 保存 `headers=('phone',)`；不臆造 TTL，遇明确失效码或 HTTP 401 时由只读路径单次合并 `recover()`；遇风控码 `10` 明确提示并按日抑制 | **切勿与 `/coc/` 的 `COC_SCOPE = 'seven-day'` 混用**（`/coc/` 使用 `User-Token` Cookie，与 `/coc3/` 的 `phone` 头完全不同） |
| **QWHD 公共活动域** (`wx.10086.cn/qwhdhub`) | **复用** `qwhdmark:1021122301`（参考 [DramaClient._ensure_entry](../activities/sunday_drama/client.py)） | 签到有礼 / 周日追剧 + **灵犀福利官** + **灵犀口令** | 自动提取 `QWHD_SESSION_TOKEN` 的 `Max-Age`；首次进入新 `diy-client` 页按 token 指纹访问一次入口并同步 Cookie；遇 `GOTO_LOGIN`/401 单次恢复 | Phase 0 实测确认福利官 `diyFinishClockIn` 是否接受复用会话（若必须按当日入口单独换票，使用独立临时/专属 Scope，不覆写 `qwhdmark:1021122301`） |
| **QWHD 评价有礼域** (`wx.10086.cn/qwhdhub/assess`) | **新建独立 Scope**：`qwhdhub:assess:1024071116` | 仅 **评价有礼** | 复用 `CheckinClient._authenticate` 换票逻辑，入口设为 `ASSESS_ENTRY`；自动提取 Cookie `Max-Age` | `/qwhdhub/account/query` 与 `/qwhdhub/activity/info` 不传活动 ID，依赖服务端会话绑定；必须独立 Scope 防止污染签到有礼 |
| **灵犀 H5 会话** (`wx.10086.cn` / `h.app.coc.10086.cn`) | **优先复用** `UnifiedLogins` 已有 `saved.token`（`authCode`）+ 可选扩展 `lingxi:h5-session`（存 `sessionId`、`appKey`） | 灵犀对话/定时 + **灵犀口令** + **灵犀福利官** | 复用 [coordinator.ensure_token](../workspace/session_coordinator.py)（每 600s 最多校验一次 `getUserAgreementStatus`），不臆造 TTL | **严禁直接照搬 `cmcc-panel` 的 iOS 专属 `lingxi_auth.py`**（硬编码 `os="iOS"` 与 iPhone 机型表，与本项目 Android `AppLoginSession` 不兼容） |
| **移动云盘活动域** (`m.mcloud.139.com`) | **新建**：`cloud:activity` | **移动云盘任务**（`sourceId=1389`） | 自动提取 `jwtToken` 的 JWT `exp` / Cookie `Expires`；无明确过期字段时 `expires_at=None`，仅按明确失效码恢复 | 任务 `409`(`sourceId=1002`)、`619`(`sourceId=1097`) 须在**独立临时 Session** 换票，禁止覆盖主缓存 `jwtToken` |
| **移动云盘文件/分享域** (`yun.139.com`) | **新建**：`cloud:file` | 云盘任务 `106`、`522`、`434` | 存 `token`、`authToken`、`userDomainId`、区域 `routerInfo`；以官方失效响应为准 | 与现有 [features/checkin/cloud.py](../features/checkin/cloud.py)（`capp.139.com`, `001304`）完全不同域，不可混用 |
| **移动云盘 AI 助手域** (`ai.yun.139.com`) | **新建**：`cloud:ai` | 云盘任务 `609`、`547` | 存 `authToken`、`userDomainId`（`Basic mobile:...`，与文件端 `pc:` 独立） | 独立认证头与渠道 `sourceChannel="10104"` |
| **云盘数美设备档案** (`cloud_device`) | 存加密 SQLite `activity_state`（key: `cloud-tasks-device`） | 云盘每日签到 `startSignIn`、`doTaskPost`、`receiveV3` | 长期按账号持久复用，不因 APP Cookie 版本更新而重算；仅在服务端明确拒签时有界刷新一次 | 独立于共享 APP 凭据版本，按账号差异化指纹种子生成 |

---

## 4. 六个模块逐项移植详细设计

### 4.1 AI 豆苗养成记（`activities/ai_seed/`）

* **认证**：复用公共 COC3 Rights Market 会话（`SESSION_SCOPE`）。
* **核心接口**：
  1. 活动布局（公开无认证）：`GET https://res.coc.10086.cn/res/cdn/coc1/fixedPath/production.rightsmarket-h5-canvas.online.layout.2026dmycj.json` —— 解析唯一 `Rights-GetRightBeanAreaComp` 组件，提取 `activityId`、`signTaskId`、`startTime`、`endTime`，直接驱动 `metadata()` 的 `active`/`ended`/`end_at`。
  2. 首页与状态：`POST /coc3/coc3-market-activity/api/activity/slgCredits/getSlgCreditsHomePage`（返回参与状态 `status`：`1`=正常 / `2`=无资格、`slgTaskListId`、待领阳光值气泡 `unreceivedCreditsVOList`）与 `POST .../queryGrowthValue`（当前阳光值余额）。
  3. 每日签到：`POST .../cmpp-manage/task/getTaskSignInfo` → `accumulateSign`（写后复查 `signToday` 确认）。
  4. 浏览任务：`POST .../cmpp-manage/task/getGrowthTaskList` → `task/visit`（严格沿用 `can_browse` 免费画布任务白名单校验，排除邀请、分享、外链关注、付费消费与需短信验证码的 `3103` 任务；写后轮询确认 `isFinish`）。
  5. 领取阳光值气泡：`POST .../api/activity/slgCredits/getGrowthBubble`（写后双确认：待领记录移出 + `queryGrowthValue` 余额上升）。
* **`AGENTS.md` 适配与页面**：
  * 写前在 `activity_state` 记录当日操作意图；网络中断/超时置 `uncertain`，仅通过只读查询复核，不重复提交。
  * `status == 2` 或登录风控码 `10` 写入当日 `ineligible_date`，当天自动检查最多一次。
  * 每日默认覆盖全部有效共享账号（起始时间默认 `08:05`），晚启动或账号恢复登录先查官方进度再补做。
  * 本地页面展示阳光值余额、今日签到状态、浏览任务进度及排除原因、待领气泡、手动执行与自动调度开关。

### 4.2 评价有礼（`activities/rate_gift/`）

* **认证**：新建独立 Scope `qwhdhub:assess:1024071116`（复用 `CheckinClient._authenticate` 换票逻辑，入口为 `ASSESS_ENTRY`）。
* **核心接口**（基址 `https://wx.10086.cn`）：
  1. `GET /qwhdhub/assess/markStatus`：查本周评价状态。
  2. `POST /qwhdhub/account/query`：查评价币余额。
  3. `GET /qwhdhub/activity/info`：查奖品列表与 `exchangePrice`。
  4. `GET /qwhdhub/assess/prizeStatus`：查剩余次数 `remain` 与各奖品 `stockStatus`/`chanceStatus`。
  5. `GET /qwhdhub/assess/redeem?prizeId=...&time=...`：兑换话费券；写后双查 `account/query` 与 `prizeStatus` 核对扣减与资格变化。
* **`AGENTS.md` 适配与页面**：
  * **资产消耗确认边界**：默认每日仅查询余额与库存，本地页面提供完整奖品列表与手动“确认兑换”入口；另提供**默认关闭**的“余额达标自动兑换指定档位（如 2 元话费券）”配置开关，由用户显式开启后再纳入自动任务。
  * 省份未开放/不支持时写入当日 `ineligible_date`，避免重复换票。
  * `redeem` 响应中断时绝不自动重发，立即进入只读复查，未确认时标 `uncertain` 提示用户在官方核对。

### 4.3 爱购日秒杀（`activities/aigou_seckill/`）

* **认证**：复用公共 COC3 Rights Market 会话（`SESSION_SCOPE`），`Referer` 指向 `yidongaini` 入口页。
* **核心接口**（基址 `https://dev.coc.10086.cn/coc3/coc3-market-activity`）：
  1. `GET /arrange/getProByActId?activityId=17523&selfChannelCode=P0000011939&batchId=0&showLimit=1&seckillType=1&from=page`：读取 `subActivityList`（含 `id`、`activityStatus` `0=未开始/1=进行中/2=已结束`、`startTime`、`endTime`）。
  2. `POST /arrange/seckill`：`{"activityId": 17523, "subActivityId": sub_id}`。
* **抢购精度升级（替换 `timer_helper.py`）**：
  * 废弃 `cmcc-panel` 仅靠本机时钟单发自旋的 `timer_helper.py`，直接复用本项目 [features/checkin/flash.py](../features/checkin/flash.py) 的 **30 样本 HTTP `Date` IQR 校时**（对准 `dev.coc.10086.cn`）与 `run_flash_burst` 并发框架：
    * **凭据准备与抢购发送分离**：提前 90 秒（可配）预热并核验 `SESSION_SCOPE` 会话与目标 `subActivityId`。
    * **保留可配抢购参数**：支持配置每账号抢购次数、发送间隔、并发数与提前量；命中成功、无库存或达上限等明确终态码后立即停止该账号后续请求。
  * 无开放/预告场次时在页面如实展示场次状态，不空转唤醒。

### 4.4 灵犀口令自动取词与复查（`activities/lingxi_kouling/`）

* **双域认证**：
  1. **活动查询域**：复用 `qwhdmark:1021122301` + `_ensure_entry()` 访问 `https://wx.10086.cn/qwhdhub/diy-client/1126037461`（带 `login-check: 1`）。
  2. **灵犀发送域**：**优先复用**本项目 [features/lingxi/client.py](../features/lingxi/client.py) 的 `coordinator.ensure_token()` 产出 `authCode` 与 HTTP/1.1 EOF-tolerant SSE 读取（`chat_lines`，规避 BoringSSL curl 56 断流）。
* **核心业务流**：
  1. `GET /qwhdhub/diyActivity/info/1126037461`：安全解压 `activityPageConfigJson`（明文或 Base64+zlib，限大小），定位唯一 `componentName == "diyLxRedPacket"` 的 `elementId`。
  2. `POST /qwhdhub/api/diyLxRedPacket/diyLottery/queryLxWord`（`{"componentId": ...}`）：识别官方 `STATES`（`SUCCESS` / `WON` / `HAVE_NEW` / `NOT_HAVE_NEW` / `NOT_WON` / `NO_STOCK` / `DAY_TIMES_LIMITED` / `MONTH_TIMES_LIMITED`）与当期 `lxWord`。
  3. `POST /qwhdhub/api/diyLxRedPacket/diyLottery/queryHisWinRecord`：记录历史获奖基线（按唯一 `id`/`esId` 集合去重）。
  4. 仅当状态为 `SUCCESS` 且鉴权后二次确认口令未变时，写前落盘 `(login_id, word, period)` 意图，**单次**调用 `POST https://h.app.coc.10086.cn/lingxi/api/v1/chat`（`type: 100`、`inputType: "Auto"`、`scene.ext` 携带 `pCode="P00000146120"`、`entranceType="前置触点-灵犀口令红包"`、`userAsk=word`）。
  5. 消费完 SSE 后不以文本判奖，执行双复查（`queryLxWord` → `queryHisWinRecord` → `queryLxWord`），与基线集合求差确认新增奖品。
* **关键前置验证与改造**：
  * **前置验证 #1**：实测现有 `POST /api/nguac/model/sso/jsession` 返回的 `authCode` 发送 `type=100` + `pCode="P00000146120"` 能否正常触发口令发奖；若通过则完全无需移植 `cmcc-panel` 的 4 步 SDK 认证；若官方要求原生 SDK 认证，再改写为 Android 参数版本并持久化缓存到 `CredentialCache`。
  * **终态细分**：修正 `cmcc-panel` 将 `NOT_WON`/`NO_STOCK`/`DAY_TIMES_LIMITED`/`MONTH_TIMES_LIMITED` 全归为通用失败的瑕疵，区分“已抢完/达上限（终态+当日抑制）”与“仍返回 `SUCCESS`（有限次只读复查，绝不重发 `chat`）”。

### 4.5 灵犀福利官（`activities/lingxi_welfare/`）

* **三域认证**：
  1. **周记录与领券域**：复用 `qwhdmark:1021122301`（`QWHD_SESSION_TOKEN`）。
  2. **灵犀引导域**：复用 `authCode` + 必要时执行 H5 会话初始化（`getConvertUrl` → `getWhiteUser` → `outSideApiUpdate` → `getAppKey`，`getAppKey` 响应使用 `cryptography` AES-128-CBC 零填充解密，并使用独立空 Cookie `Session`，避免 `curl_cffi` 的 `"Cookie": None` 技巧）。
  3. **当日打卡域**（按灵犀下发的卡片入口二选一）：
     - `wx.10086.cn` 分支：校验 `lingxi_sign_token` 的 RSA-2048 签名及 **50 秒有效窗口** → 可中断等待 **5 秒** → `POST /qwhdhub/api/diyLxWelfareOfficer/diyFinishClockIn?enableSessionTokenTrust=true`（`lxParam`, `channelName="<WEEKDAY>_ACTIVITY"`）。
     - `dev.coc.10086.cn` 分支：复用 `SESSION_SCOPE`（COC3 Rights Market）→ 核验 CDN 页面布局 → 可中断等待 **5 秒** → `POST /coc3/coc3-market-activity/cmpp-manage/task/insertSignRecord`（`{"token": sign_token}`，成功码 `"0"` 或 `"-9014"`）。
* **核心业务流**：
  1. 只读三查询：`diyQueryClockInRecordList`（7 天记录）、`diyQueryAllPrize`（1/2/3 三档奖品，阈值 3/5/7 天）、`diyQueryPrizeList`（已领卡券状态）。
  2. 今日已完成则直接跳过对话与打卡；未完成则发送 `我要参加【灵犀福利官】活动`（`actTag="337"`, `pCode="P00000154511"`），用 `lingxi_entry` 严格白名单解析唯一 `灵犀福利官打卡入口` 卡片与 `lingxi_sign_token`，完成 5 秒浏览打卡并复查周记录确认 `week[today] is True`。
  3. 累计达标（3/5/7 天）且未领/有库存档位：写前落盘意图 → 单次 `POST /qwhdhub/api/diyLxWelfareOfficer/diyLotterySafely`（`{"level": level, "batchFlag": False}`）→ 复查 `diyQueryPrizeList` 确认 `UNUSED`/`USED` 或 `NO_STOCK`。
* **关键改造与前置验证**：
  * **前置验证 #2**：确认 `sso/jsession` 是否同时返回 `bean.sessionId`（供 `getAppKey` 请求头使用），以及 `diyFinishClockIn` 能否直接复用 `qwhdmark:1021122301`（预先复用缓存的 QWHD/COC3 会话，避免冷换票超时突破 50 秒签名窗口）。
  * 用服务器时间（HTTP `Date` / `commonInfo.sysTime`）推算北京时间星期，避免容器时钟偏差导致跨零点传错 `channelName`。
  * 用调度器内每 `login_id` 的 `RLock` 取代项目目录文件锁 `WelfareAccountLock`。

### 4.6 移动云盘任务（`activities/cloud_tasks/`）

该模块跨 5 个子域、含 11 项子任务并涉及数美设备指纹，按 **Phase 3A（纯 HTTP 全量基础设施与无指纹闭环）** → **Phase 3B（嵌入式 V8 替代 Chrome CDP 解锁签到与 `receiveV3`）** 分两步实施。

#### 4.6.1 协议分层与任务边界

* **前置换票**：`POST /leadeon-abilityopen-biz/BN/obtainToken/getBigNetToken`（`sourceid="001005"`, `url=CLOUD_ENTRY`）获取一次性 YDRZ 票据。
  * **参数兼容性注意**：`cmcc-panel` 发送小写 `sourceid` + `appId: ""`，本项目 [tokens.py](../workspace/accounts/tokens.py) 发送驼峰 `sourceId`，须在 Phase 0 实测确认，必要时扩展 `fetch_big_net_token` 支持可选字段。
* **四大子客户端**（全部改用 `cryptography` + `workspace.http_transport` + `CredentialCache`）：
  1. `activity.py`（`m.mcloud.139.com`，Scope `cloud:activity`）：`GET /ycloud/api/timestamp` + `POST /ycloud/auth-service/auth/tyrzLogin`（MD5 防重放签名），负责 `infoV3`、`taskListV3`、`startSignIn`、`doTaskPost`、`task/click`、`receiveTaskExpansion`、`receiveV3`、`querySpecToken`、`getCode`。
  2. `files.py`（`user-njs.yun.139.com` → `personal-*` / `share-*`，Scope `cloud:file`）：`thirdlogin`（`cpid=292`，AES-256-CBC 整包加密 + `mcloud-sign` + SHA1 `secinfo` + AES-128-ECB 解密），负责任务 `106`（每日上传）、`522`（月度 100 文件上传）、`434`（月度 7 天文件分享）。
  3. `ai_helper.py`（`user-njs.yun.139.com` → `ai.yun.139.com`，Scope `cloud:ai`）：`thirdlogin`（`cpid="255"` 明文请求 + AES-128-ECB 解密），负责任务 `609`（AI 助手 SSE 对话 + 中断 `pollingUpdate`）与 `547`（加入公开知识库）。
  4. `h5_survey.py`（隔离 Session，不共享 `jwtToken`）：负责任务 `604`（`h.139.com` 云阅读登录）、`620`（`qqt.cmicrwx.cn` 全球通访问）、`118`（`eva.customer.10086.cn` 调查问卷）。
* **`cloud_device`（数美 `deviceId`）依赖划分**：
  * **零 `cloud_device` 即可闭环**：只读查询（`infoV3`、`taskListV3`）、全部 11 项任务的执行步骤（`106`/`522`/`434`/`609`/`547`/`118`/`409`/`619`/`607`/`604`/`620`）、`task/click` 领奖与 `receiveTaskExpansion`（`cloudType == 1`）领奖。
  * **强依赖 `cloud_device`**：**每日签到 `startSignIn`**、**`receiveV3`（`cloudType in (0, 3)` AI 豆领奖）**（`doTaskPost` 为可选加速同步）。
  * **永久排除项**（诚实展示原因，不伪造）：`585`（AI 相机）、`431`（云手机，独立数美组织）、`105`/`113`/`319`/`548`/`550` 及一切邀请/充值/付费/开会员任务。

#### 4.6.2 零浏览器替代 `cloud_device`（数美 `fp.min.js`）设计

`cmcc-panel` 的 `scripts/cmcc/cloud_device.py` 启动 Chrome CDP 加载 `https://m.mcloud.139.com/portal/mobilecloud/js/fp.min.js` 并上报 `https://slw.h5cmpassport.com:9090` 换取 `B...` 设备 ID，违反 `AGENTS.md` 禁用浏览器自动化约定，且 Docker 镜像无 Chrome。

**推荐方案（镜像本项目 [risk_runtime.py](../features/member_benefits/risk_runtime.py) 的嵌入式 V8 架构）**：

1. **Phase 3B：进程内 `mini-racer` V8 隔离沙箱 + Python 网络桥**
   - 将官方 `fp.min.js` 作为 SHA-256 固定校验的本地静态资产（不动态执行未校验远程 JS）。
   - 复用 [wheel_runtime.js](../recharge/member_benefits_runtime/wheel_runtime.js) + [dfp_runtime.js](../recharge/member_benefits_runtime/dfp_runtime.js) 的沙箱环境（`window`/`document`/`navigator`/`screen`/`Canvas2DStub`/`WebGLStub`/`MemoryStorage`/`CookieJar`/`XMLHttpRequest`/`fetch`/`markNativeFunction`）。
   - 预置 `window._smConf`（`organization: 'FXlyfmWg2AzwbrxDKSv5'`、`appId: 'default'`、`apiHost: 'slw.h5cmpassport.com:9090'`、`protocol: 'https'`），按账号生成确定性差异化指纹种子，避免多账号碰撞。
   - **按需补齐 JSONP `<script>` 拦截**：若 Phase 0 检查发现 `fp.min.js` 通过动态 `<script>` 标签请求 `slw.h5cmpassport.com:9090`，在 `ElementStub.appendChild` 拦截白名单 URL，通过 `__py_http_json` 拉取并在沙箱内执行、触发 `onload`。
   - Python 网络桥严格限制只允许访问 `https://slw.h5cmpassport.com:9090/*`，并发受 `_V8_SEMAPHORE` 与 256 MB 堆上限保护。
   - 产出的 `{"deviceId", "userAgent", "storage"}` 加密持久存入 `activity_state`，**每账号仅生成一次、长期复用**，不因重启或 APP Cookie 更新重算；仅在服务端明确拒签时单次刷新。
2. **远期演进（可选）**：借助 V8 沙箱完整交互样本，可参照 `_run_wheel_python` 进一步提炼纯 Python 编解码协议，彻底移除 V8 内存开销。

#### 4.6.3 需同步修复的 `cmcc-panel` 遗留缺陷

1. **任务 `620` 与星动日隔离**：任务 `620` 访问 `qqt.cmicrwx.cn/sso.action`，必须走独立临时 Session（不共享 Cookie）、遇 `-800` 立即停止并当日抑制，同时提供独立子任务开关（建议默认关闭，避免与星动日 2 小时会话互踢或共享频控）。
2. **任务 `409` / `619` 会话隔离**：两者以 `sourceId=1002` / `1097` 发起 `tyrzLogin`，须在独立临时 Session 中运行，严禁覆写 `CredentialCache` 中主 `cloud:activity`（`sourceId=1389`）的 `jwtToken`。
3. **测试文件历史清理与 1,000 文件翻页上限**：`cmcc-panel` 每年累计约 1,565 个无清理测试文件，且根目录翻页硬上限 1,000 条会导致失败。移植时：
   - 保留当日 `106` 文件（供 `434` 分享校验）与当月 `522` 目录；
   - 核验官方删除接口后，仅清理早于当日/当月且严格匹配工具专属命名规则的历史测试文件与目录，绝不碰用户自有文件。
   - 任务 `522` 放入后台异步队列执行，支持随时取消与进度展示，绝不阻塞 HTTP 请求。
4. **调查问卷 `118` 本地闭环**：禁止虚构答案；在本地页面提供问卷填答与确认表单，由账号本人填好提交并复核官方回执。

---

## 5. 分阶段实施路线图与验收标准

### Phase 0：4 项轻量协议探针核验（编码前必做）

1. **灵犀鉴权核验**：实测现有 `POST /api/nguac/model/sso/jsession` 返回的 `bean` 是否含 `sessionId`，以及现有 `saved.token` 发送 `type=100` 口令/福利官指令是否被官方接受。
2. **`qwhdhub` 会话核验**：实测福利官 `diyFinishClockIn` 能否直接复用 `qwhdmark:1021122301`，核验评价有礼 `assess/1024071116` 的独立换票与失效响应码。
3. **云盘参数与冲突核验**：实测 `getBigNetToken` 对 `sourceId` vs `sourceid` 兼容性、`m.mcloud.139.com` JWT `exp`、云盘任务现网 `receiveV3` 占比，以及任务 `620` 是否影响星动日已有 2 小时会话。
4. **数美 `fp.min.js` 静态审计**：检查真实 `fp.min.js` 上报走 XHR/Fetch 还是 JSONP `<script>`、依赖的 DOM/Canvas/WebGL API，以及 `slw.h5cmpassport.com:9090` 的 TLS 要求。

### Phase 1：公共 COC3 底座 + 3 个低风险活动

1. 抽出最小公共 COC3 Rights Market 会话辅助（复用 `SESSION_SCOPE = 'national-rights-market:member-benefits'`，保持现有 `features/member_benefits` 全量测试通过）。
2. 落地 `activities/ai_seed/`（AI 豆苗养成记）。
3. 落地 `activities/rate_gift/`（评价有礼）。
4. 落地 `activities/aigou_seckill/`（爱购日秒杀，接入 `flash.py` 校时与并发框架）。

### Phase 2：灵犀双活动

1. 落地 `activities/lingxi_kouling/`（或按最终拍板并入 `features/lingxi/`）。
2. 落地 `activities/lingxi_welfare/`（周打卡 + 灵犀引导 + RSA 50s 签名校验 + 5s 可中断等待 + QWHD/COC3 双分支 + 三档领券）。

### Phase 3：移动云盘任务（3A / 3B 灰度）

1. **Phase 3A（纯 HTTP 全量上线）**：落地 `activities/cloud_tasks/` 三缓存域、11 项子任务执行器、问卷 118 本地页面、历史测试文件安全清理、任务 `620`/`522` 独立开关与加密 SQLite 写前防重表，诚实标记「每日签到与 `receiveV3` 领奖待接入设备指纹」。
2. **Phase 3B（嵌入式 V8 数美上线）**：在 Linux/Docker 复用 `mini-racer` + `dfp_runtime.js` 实现无浏览器 `fp.min.js` 指纹生成器并加密持久复用，完整解锁每日签到 `startSignIn`、可选 `doTaskPost` 与全部 `receiveV3` 领奖。

### 统一验收标准

- **自动化测试**：每个模块覆盖认证复用、并发合并恢复、写前意图落盘、网络中断不重放、每日无资格/限流抑制、晚启动补做、`login_restored` 接续、账号退出清理与 `FeatureControl` 开关拦截；全量运行 `python -X utf8 -m unittest discover -s tests`、`npm test`、Docker `build_tools/smoke_docker.py` 零回归。
- **合规核对**：
  - 仓库内零账号文件、零明文凭据、零浏览器进程启动；
  - 页面轮询、程序重启、APP Cookie 版本变更不触发冗余登录或换票；
  - 写接口网络不确定时一律落待核实态并经官方只读接口复查，绝不盲目重放。

---

## 6. 待确认的关键决策点

1. **「灵犀口令自动取词与复查」落位**：独立活动包 `activities/lingxi_kouling/`（推荐，便于独立启停与活动下线），还是并入现有 [features/lingxi/](../features/lingxi/routes.py) 共享 React 页面？
2. **「评价有礼」2 元话费券兑换策略**：默认仅查询余额与库存并在本地页面手动确认兑换、提供默认关闭的「自动兑换」开关（推荐），还是默认开启达标自动兑换？
3. **「移动云盘任务」高副作用子任务默认开关**：`522`（月度上传 100 个测试文件）与 `620`（访问全球通星动日 `qqt.cmicrwx.cn`）是否默认关闭、由用户在云盘页面按需开启？
4. **推进节奏**：是否按 **Phase 0（4 项轻量协议核验）→ Phase 1 → Phase 2 → Phase 3A → Phase 3B** 顺序分批落地？
