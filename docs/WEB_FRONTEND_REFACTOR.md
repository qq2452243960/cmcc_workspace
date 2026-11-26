# Web 工作台前端重构方案

**建议保留 Flask 多页面入口，按业务页整页迁移到 React 19、Ant Design 6、Vite 和 TypeScript 7.0。** 重构期间直接复用**已启动的本地服务**获取真实只读接口数据，按真实多账号、任务、账单、卡券和活动记录重构信息层级与数据展示，不做旧页面 DOM 的机械照搬。第一批交付登录后的首页、共享导航和整页灵犀任务列表，先验证静态资源、访问控制、真实数据下的表格与弹窗体验及按路由回退。

适用范围为浏览器中的 Web 工作台、Linux 源码运行和 Docker 镜像；本项目不适配 Android、Windows 原生客户端（APK、EXE），无需保留桌面托盘窗口连接或客户端打包兼容。本文是实施方案，盘点基线为 2026-11-26 的提交 `7bb7969`。

## 1. 已验证到哪一步

| 项目 | 证据与边界 |
| --- | --- |
| 前端工具链 | 临时目录内使用 Node 24.18.0、React 19.3.1、antd 6.6.8、Vite 7.3.7、TypeScript 7.0.2，最小 TSX 入口通过 `tsc --noEmit` 和生产构建，并生成 Vite manifest。可将这组版本作为首次实施基线。 |
| Flask 集成 | Flask 测试客户端读取了样例入口和按 manifest 定位的 JS。已登录返回 200，匿名访问受保护的页面和脚本返回 303，首次设置前访问受保护 API 返回 428；已设密码的匿名客户端访问充值 API 返回 401。 |
| 待验证 | 现有业务页面均待迁移。上面的最小样例未覆盖 `Modal`／`Drawer` 滚动锁定等底层动态 `<style>` 注入、深浅色静态变量切换、MPA 静态缓存头、卡券前端风控 SDK、双架构 Docker 镜像或运营商真实结果。 |

## 2. 页面如何接入

| 部分 | 设计决定 |
| --- | --- |
| 路由与模板 | Flask 继续处理原 URL、查询参数、会话初始化、功能开关和 HTTP 状态。统一由模板入口辅助函数按路由配置选择：已启用新视图时从 `static/ui/.vite/manifest.json` 输出 React 挂载点与对应资源（缺少构建产物时给出明确构建提示）；未迁移或显式开启回退的路由使用旧模板。每个路由整页原子切换，不在同一页面内混跑新旧业务视图与双套状态。站内链接沿用原地址，保留书签、刷新和前进后退。 |
| 源码与构建 | 在 `web/` 放置独立的 `package.json`、锁文件、TS 和 Vite 配置；页面按账号、任务、卡券等业务组织。多个页面实际共用的导航外壳、账号选择器和请求处理再提取。根目录现有 npm 依赖（`jsdom`、`@napi-rs/canvas` 及 `net_age` 运行脚本）和测试保持独立。 |
| 静态产物与缓存 | Vite 多入口构建到 `static/ui/`（纳入 `.gitignore`，仓库不提交构建产物），资源基路径为 `/static/ui/`。Flask 从同一次构建的 manifest 递归解析入口、关联 CSS 和共享 chunk。HTML、API 及未登录拦截响应继续使用 `Cache-Control: no-store`；已通过访问控制且带内容哈希的 `/static/ui/assets/*` 返回 `Cache-Control: private, max-age=31536000, immutable`，避免 MPA 切页重复下载框架产物且防止公共代理缓存。 |
| API 与前端特例 | React 管理选择、展示、输入和确认；账号凭据、官方协议请求、加密、资格恢复、排程和提交结果继续由服务端管理。**保留两类前端既有特例**：一是卡券兑换在后端设备采集接通前，继续在前端执行官方 ConstID SDK（`prepare_risk` → `prepareExchangeRisk` → 读取 `_zw_kvani5r` 提交 `risk_token` 与 `risk_lid`）；二是登录与卡券两个官方滑块验证独立页及其 `postMessage` 交互。TS 类型按已启动服务的真实响应定义，保留业务错误码、冷却时间和待核对状态。[请求执行检查](REQUEST_EXECUTION_AUDIT.md) |
| 真实数据与展示优化 | 每迁移一页，先从已启动服务读取真实只读响应（覆盖多账号状态、长回复、账单／余量细项、卡券面额／门槛／折算／效期、活动进度与失败原因），据此优化展示：金额、余量、折扣、预约时间与倒计时统一使用等宽数字（`tabular-nums`）对齐；待处理异常、可领权益与核心指标置顶突出；长文本回复、卡券细则、活动规则与历史流水改为紧凑摘要 + 抽屉／展开详情，消除旧版表格拥挤拼串与原始状态码裸露。真实号码、凭据与账单原文仅用于本机核验，严禁写入仓库代码、文档或测试夹具。 |
| 导航与活动包 | 从现有功能清单读取顺序、启停和活动入口。按 `home` 打开独立活动蓝图，同时兼容导入和导出活动 ZIP（`export_package` 仅打包 `activities/<目录>/` 内文件）。需保持可导出／可导入的活动包（含 `daily-gold`、`seven-day`、`sunday-drama`、`wechat-checkin` 及外部扩展）页面资源继续在各自 `activities/<目录>/static/` 内自包含交付，不依赖主站 `/static/ui/` 的哈希 chunk；仅通过稳定路径接入宿主公共导航、主题和账号弹窗桥接。[活动包打包](../activity_packages.py) |

现有主站、活动包和充值子应用各有页面入口。充值挂载点为 `/recharge/`，会话 Cookie 的路径为 `/recharge`；统一工作台下的任务标签使用 `/recharge/?tab=tasks`（并保留 `/recharge/static/tasks.html` 的兼容跳转）。[主站入口](../app.py) · [充值子应用](../recharge/app.py) · [功能开关](../workspace/feature_control.py) · [活动包规范](ACTIVITY_PLUGIN.md)

### 登录、全局协议与样式要在第一阶段验证

- **访问密码页。** 初期沿用 `/access`。P5 迁移登录页时为其配置独立构建入口，并在 Vite 分包策略中约束 `/access` 的依赖闭包不混入任何业务页模块；从 manifest 递归收集登录必需的 JS、CSS 后精确加入匿名放行集合，用未登录浏览器验证首次设密、登录、冷却、退出及返回原地址，确认业务入口和业务 chunk 仍受 `AccessGate` 保护。[访问控制](../workspace/access_security.py)
- **登录失效、功能停用与全局事件。** 公共请求处理在收到 `X-Workspace-Access` 及对应 401／428 时跳转 `/access?next=...`，收到匹配当前页的 `X-Workspace-Feature-Disabled`（423）时重载页面以显示功能关闭页；业务账号失效留在当前页处理。两种登录恢复后都先重新读取状态；原操作涉及支付、领取或发短信时，由用户核对结果后决定下一步。共享外壳兼容跨组件窗口事件（`accounts-changed`、`shared-accounts-changed`、`features-changed`、`platforms-changed`、`member-benefits-changed`、`net-age-counts-changed`、`coupon-reminders-changed`）。[共享外壳脚本](../static/workspace.js) · [导航问题角标](../static/navigation-issues.js)
- **组件样式与深浅色主题。** 主站和充值页的普通文档都使用 `script-src 'self'` 和 `style-src 'self'`。P0 直接用含 `Table`、`Modal`、`Drawer`、`Select`、`Tooltip`、`message` 的交互样例在实际响应头下验证：重点检查 `@rc-component/util`（如弹层滚动锁定 `updateCSS`）是否动态插入 `<style>`，以及构建期预生成的亮／暗两套静态 CSS 变量能否随 `html[data-theme="dark|light"]` 和 `localStorage['workspace-theme']` 正常切换。若底层组件确需运行时 `<style>` 注入，则在 P0 统一拍板按请求生成 CSP `nonce`（同步传入响应头与 `ConfigProvider csp`），解决前不切换业务页。在旧页面内嵌入新组件（如账号弹窗）时，须用 CSS `@layer` 或作用域隔离避免全局重置污染旧页样式。验证码页面沿用原有独立 CSP。[主站响应头](../app.py) · [主题脚本](../static/theme.js) · [Ant Design 样式兼容说明](https://ant.design/docs/react/compatible-style/)
- **开发与真实数据接入方式。** 第一阶段直接复用本机已启动的服务实例，采用 Vite 构建监听输出到 `static/ui/`，Flask 按文件修改时间动态读取 `.vite/manifest.json`；浏览器从同一服务地址读取页面、脚本和真实 API 数据，既保留 Origin、Cookie 和 CSRF 真实行为，又无需重复启动同数据目录的第二个调度进程或频繁重启服务。对已启动服务仅执行只读查询（优先读本地状态接口；账单、卡券等触发官方请求的接口按正常打开页面频次单次读取，严格遵守凭据复用、星动日每日限制与不强制续期规则），不对真实服务自动触发发短信、领取、兑换、支付或退订。[Vite 后端集成](https://v7.vite.dev/guide/backend-integration)

## 3. 迁移顺序与交付条件

| 阶段 | 页面与交付内容 | 完成条件 |
| --- | --- | --- |
| P0　建立基线 | 盘点内置页面、活动包、URL 别名、模板注入元数据（`workspace-features`、`workspace-network`、充值 `csrf-token`）、全局窗口事件与旧脚本。从已启动服务采样各模块真实只读响应结构、空值／异常态与展示痛点（脱敏核对，敏感数据不入库）。接入 `web/` TS 检查、静态构建、manifest 热读取、按路由回退开关及 `/static/ui/assets/*` 私有长缓存头。 | 新入口受鉴权保护，带哈希静态资源返回 `private, max-age=31536000, immutable`；前端重新构建后无需重启 Python 服务即可生效；未构建 `static/ui/` 时给出明确提示；含弹层、表格、下拉和深浅色切换的样例在真实浏览器中零 CSP 报错。 |
| P1　首页、导航与任务页 | 迁移 `/` 首页、共享导航外壳（含动态菜单排序、问题角标、版本更新弹窗入口、主题与网络状态）及**整页 `/lingxi/tasks`**（列表、搜索筛选、左侧账号定位、批量调整／停止／删除、5 个弹窗与 `?new=1` 深链）；基于真实任务与账号数据优化概览卡片、状态优先级、预约时间对齐及长回复折叠／详情展示。 | 真实数据下首页统计、待办提示、导航排序清晰一致；`/lingxi/tasks` 长内容与多次回复阅读紧凑不撑行，整页独立完成读写与 `?new=1` 跳转，不做同页新旧混跑；单页只有一组刷新定时器和事件订阅，可按路由切回旧模板。 |
| P2　账号与信息查询 | 先迁移嵌入式账号管理组件并保留固定入口 `/static/account-window.js` 作为加载桥，再切换独立 `/accounts` 页，随后迁移 `/information` 及别名 `/bills`，结合真实账单、套餐余量、已订业务返回结构重构费用构成、余量进度与业务明细展示。 | 未迁移旧页和独立活动包无需感知 Vite 哈希路径即可打开新账号弹窗，样式不污染宿主旧页；保留 `requestSharedRelogin`、滑块验证、`accounts-changed` 与 `BroadcastChannel`。真实账单／余量／业务层级清晰；A 切 B 慢响应不串显，重复点击 B 正常查询，登录恢复接续刷新。 |
| P3　平台与日常业务 | 迁移 `/platforms`（功能开关、菜单排序、活动包导入导出、访问密码、网络监听与更新设置面板）、`/lingxi`（`POST /api/chat` SSE 流式对话与中断控制）、`/checkin`（赚金豆子任务、合作方登录与组队）、`/monthly-coupon`、`/net-age`，按真实多账号进度优化子任务汇总与异常定位；核对内置活动包与新外壳兼容。 | 流式对话分段显示流畅且切号可安全中断；签到、月券、网龄的真实多账号进度与失败原因一目了然；活动开关、排序、导入、导出与重启生效可复验；微信渠道独立登录执行；内置活动包导出再导入仍自包含可用。 |
| P4　领取、兑换与支付 | 逐页迁移 `/star-day`、`/coupons`、`/mobile-rights`、`/member-benefits`、`/recharge/`（含 `?tab=tasks` 与旧任务链接跳转）。按真实卡券与活动记录优化到手面额、门槛折扣、临期提醒排序及执行流水呈现；每完成一页单独切换。 | 通过下节请求与状态回归；真实卡券筛选、折扣对比与待支付订单状态清晰；`/coupons` 完整保留 `prepareExchangeRisk` 风控 SDK、滑块验证及锁单／查单／取消闭环；`/recharge/` 兼容主站挂载与独立子应用单测；后端定时精度、并发与轮次无退化。 |
| P5　登录与收尾 | 核验 `/access` 依赖 chunk 边界后迁移 `/access`，核对 `feature_disabled.html`、旧链接和两个验证码入口。清理已无调用方的旧模板与旧脚本，同步更新根目录 `package.json` 检查命令、`smoke_docker.py` 资源探针及源码／镜像说明。 | 全部目标路由在已启动服务与本地测试镜像均可直达、刷新、登录和操作；真实数据展示在桌面与窄屏下无溢出、错位或原始错误码裸露；活动包和外部扩展可正常打开；记录最终保留的兼容入口及原因。 |

**账号弹窗桥接约束。** 旧页面和活动包模板硬编码加载 `/static/account-window.js`，原实现会请求 `/accounts` 抽取 `.account-shell` 挂载。P2 应保留 `/static/account-window.js` URL 作为稳定兼容层，由其按后端注入或固定桥接元数据挂载新版账号弹窗，兼容 `[data-account-window]`、`open-account-manager` 事件、`requestSharedRelogin` 的成功与取消回调、`accounts-changed` 及跨标签 `BroadcastChannel`，并与 `/accounts` 独立页共用同一套表单与验证码状态机，防止同一次操作重复发短信。[现有账号弹窗](../static/account-window.js)

## 4. 业务回归用例

测试分两条轨道执行并同时记录用户动作、预期请求次数与最终页面状态：**展示与只读查询**直接在已启动服务上用真实账号与历史记录核验，确保多账号规模、空值、长文本及异常提示呈现准确；**会改变业务结果或需注入故障的操作**（发短信、领取、兑换、支付、退订、断网／响应丢失）在指向项目外独立临时 `LINGXI_DATA_DIR` 的测试实例中用脱敏测试模型和可计数模拟响应验证，不污染运行中服务的数据与有效凭据；运营商真实回执按用户授权的操作单独记录。

| 场景 | 操作与预期结果 |
| --- | --- |
| 主动查询与凭据复用 | 打开页面、切换账号、再次点击或手动刷新，按该页规则发起只读查询。同账号并发恢复合并一次；凭据仍有效时复用。组件重新挂载、浏览器聚焦和后台轮询遵守原有触发条件。限流或需要人工验证时显示后端提示。 |
| 提交、风控与结果不确定 | 打开或关闭确认框产生 0 次提交；一次确认产生 1 次提交请求，双击期间锁定同一动作。卡券兑换完整走通 `prepare_risk` → 官方 ConstID SDK（`risk_token` + `_zw_kvani5r`）二次确认且失败保留已通过短信态。支付、兑换、验证码与当前账号及会话绑定。模拟服务端已受理但响应丢失，页面先查订单或官方记录，保留“待核对”，不自动重发。 |
| 星动日 | 分别计数 `/api/star-day/open` 与 `/api/star-day/status`，再核对后端调用。自动刷新仅读本地；今天已签到且本月已领取的账号跳过活动凭据准备。覆盖活动会话最长 2 小时、错过准备时间、每日资格限制、`-800` 当日停试和跨日／跨月恢复。 |
| 每日任务与周三充值 | 使用模拟时钟验证晚启动、晚登录先查官方进度，已完成任务跳过。微信渠道用自身已登录号码。周三按北京时间 07:55 准备、08:00 领取，关闭页面仍由 Python 调度。充值写请求携带本次子应用会话的 `X-CSRF-Token`。 |
| 活动权限、导出包与验证页 | 已禁用功能返回禁用页面或 API 423（带 `X-Workspace-Feature-Disabled` 触发已打开页重载），已删除活动保留 410 语义。远程用户不能执行受本机权限限制的导入、导出。活动包导出 ZIP 解压核对不漏静态资源。保留登录与卡券验证独立页、`postMessage` 来源检查和人工取消流程。 |

优先移植现有测试中的行为断言。有些 JS 测试用 VM 直接加载旧脚本并模拟 DOM；对应页面迁移后改由新组件测试覆盖相同场景，再移除对应旧断言。目录内活动包的用例也应单独执行。[星动日用例](../tests/test_star_day_workflow.mjs) · [卡券用例](../tests/test_coupon_workflow.mjs) · [充值工作台用例](../tests/test_recharge_workspace.mjs) · [鉴权用例](../tests/test_access_security.py)

## 5. 源码、Docker 与回退

**源码运行与已启动服务衔接。** 计划在仓库根目录提供以下前端构建与启动流程（需安装 Node.js 24+，实施时同步更新 [Linux 运行说明](LINUX.md)）。前三条 `npm` 命令属于 P0 拟新增的前端工程，`static/ui/` 不提交到 Git。当本机已有正在运行的服务时，日常前端开发直接执行构建或 `npm --prefix web run build:watch` 更新 `static/ui/`，复用该已启动服务核对真实数据渲染，**严禁对同一数据目录启动第二个调度进程**；仅当修改了 Python 路由／模板入口需要加载时，在确认当前无执行中的定时任务、验证或待核对支付后静默重启该服务（后台保持安静，不自动打开或聚焦浏览器）。未执行前端构建而缺少 `static/ui/` manifest 时，服务给出明确的构建命令提示（迁移期间显式切回旧模板的路由除外）。自动化写操作测试则单独将 `LINGXI_DATA_DIR` 指到项目外临时目录运行。

```bash
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web run build
./start.sh
```

**Docker 构建。** 增加独立前端构建阶段，显式固定构建机原生架构 `FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web-build`（避免在 GitHub Actions 构建 `linux/arm64` 镜像时通过 QEMU 模拟执行 TypeScript 7.0 Go 原生编译器与打包器），按 `web/package-lock.json` 安装依赖、执行类型检查和生产构建，将产物复制到最终镜像的 `/app/static/ui/`。现有根目录 Node、`jsdom`、`@napi-rs/canvas` 和后端业务资源继续按原阶段装入镜像。当前 `.dockerignore` 从 `**` 开始排除，且缺少根 `package*.json`、`workspace/`、`features/` 等有效输入（同时残留了已迁移的旧根路径 JSON 白名单）；实施时逐项补齐 `!/package.json`、`!/package-lock.json`、`!/workspace/**`、`!/features/**`、`!/web/**`，继续排除运行数据、密钥、各级 `node_modules` 及宿主机 `static/ui/`，从干净上下文构建。Compose 用户继续使用预构建镜像及原 `/data` 卷。[Dockerfile](../Dockerfile) · [构建上下文](../.dockerignore) · [镜像工作流](../.github/workflows/docker-image.yml) · [Docker 部署说明](DOCKER.md)

**验收分三层记录。**

1. 在隔离数据目录运行既有 Python、Node 和活动包回归，加上新页面的类型检查、构建和请求次数用例。每个迁移页面都核对登录态、URL、查询参数、缓存响应头、错误及取消。
2. 连接已启动服务，在真实多账号与业务数据下以桌面和窄屏宽度检查导航、表格密度、等宽数字对齐、长文本折叠／抽屉详情、深浅色主题、键盘焦点和异常状态可读性。核对网络请求次数（遵守凭据复用与各活动限流规则）及 CSP 控制台输出，记录首屏压缩资源大小，确认首页没有预载全部活动代码。
3. 用本地测试镜像和专用临时卷扩展现有 Docker 冒烟检查。除健康检查外，登录后按实际 HTML／manifest 请求 JS 和 CSS，校验内容类型与 `Cache-Control`；检查动态活动页及充值 API，再用同一测试卷重建容器，核对合成账号、密钥和任务仍可读取。[镜像冒烟脚本](../build_tools/smoke_docker.py)

**按页回退。** 每批切换保留该页旧模板、旧资源及 Flask 路由级回退配置（如环境变量或回退列表）。遇到登录循环、CSP 拦截、账号串显或重复提交时，无需回滚代码提交即可将受影响路由切回旧模板，再用同一地址、同一测试账号复验；镜像部署也可切回上一已验证镜像并复用原卷。回退前后均应对待确认交易查单，保留凭据、订单和任务记录。

## 6. 进度记录

| 工作项 | 当前状态 | 完成时记录 |
| --- | --- | --- |
| 工具链与 Flask 最小样例 | 已在临时目录验证 | 见第 1 节 |
| P0、P1 | 已完成（2026-11-26） | 已建立 `web/`（React 19.3.1 / antd 6.6.8 / Vite 7.3.7 / TS 7.0.2）与 `workspace/ui_assets.py`（manifest `mtime_ns` 热读、按路由 `LINGXI_UI_LEGACY_ROUTES` 回退、缺失产物 503 构建提示、`/static/ui/assets/*` 私有长缓存、`/.vite/*` 404 屏蔽）；拍板请求级 `style-src 'self' 'nonce-...'` 并在构建期为 `@rc-component/util/es/Dom/dynamicCSS.js` 补齐默认 nonce 回退以覆盖 `@rc-component/portal` 滚动锁定。已切换 `/`、`/lingxi/tasks` 及验证路由 `/_ui/p0-sandbox`；通过 `tsc --noEmit`、`vite build`（`home` 4.83 kB / `lingxi-tasks` 8.95 kB / `workspace-shell` 8.80 kB gzip）、`antd lint`（0 问题）、Vitest、Python 全部单测、Node 298 项测试，以及无头 Chromium 实测（51/51 动态 `<style>` 均带 nonce、0 CSP 报错、桌面 1440px 与窄屏 390px 零横向溢出）。已同步更新 `Dockerfile`（`--platform=$BUILDPLATFORM` `web-build` 阶段）、`.dockerignore`、`build_tools/smoke_docker.py` 与 `docs/LINUX.md`。待本地重启既有 `app.py` 进程后可在真实运行服务直达新页，剩余 P2–P5 待按批次实施。 |
| P2、P3 | 已完成（2026-11-26） | 已迁移共享账号管理（`AccountManagerCore` + `/accounts` + `/static/account-window.js` 动态桥接入口，旧页与活动包通过 `<StyleProvider layer>` 隔离挂载并复用请求级 CSP nonce）、`/information`（含别名 `/bills` 及 F-05 退订多生效时间选择）、`/platforms`（含功能开关、拖拽／按钮排序、活动包导入导出、访问密码、网络监听与更新设置）、`/lingxi`（SSE 流式对话与切号中断）、`/checkin`（金豆子任务、组队与合作方渠道）、`/monthly-coupon`（修复 F-06 行内自动开关覆盖时间）、`/net-age`（修复 F-04 单权益确认前不自动发短信）。通过 `tsc --noEmit`、`antd lint`（0 问题）、Vitest（`p2AccountsAndInfo`、`p3DailyPages`）与活动包导出再导入测试。 |
| P4、P5 | 已完成（2026-11-26） | 已逐页迁移 `/star-day`（修复 F-02 仅首载与显式刷新调 `/open`、F-03 不自动发短信）、`/coupons`（保留 ConstID `prepare_risk` → `_zw_kvani5r`、F-07 充值面额选择与支付宝域校验）、`/mobile-rights`（修复 F-08 非贵州账号单条资格提示）、`/member-benefits`（F-10 抽屉分步向导）、`/recharge/`（F-09 `X-CSRF-Token` 及仅幂等 403 重试、保留独立模式 `unified_login=false`）、独立无外壳 `/access`（Vite `workspace-core` 独立分包，`access_public_assets()` 精确放行登录闭包，匿名访问 `workspace-shell` 及业务 chunk 仍拦截 303，且不输出 `workspace-features`/`workspace-network`）及 `feature-disabled` 提示页。已同步更新根目录 `package.json`（`npm run check` / `test:all`）与 `build_tools/smoke_docker.py` 全路由与 `/access` 闭包探针。实测通过：`npm run check`（TS 0 错 + Vite 18 入口构建，单页入口 0.29–12.83 kB gzip、`workspace-core` 2.47 kB / `workspace-shell` 13.11 kB gzip）、`antd lint` 0 问题、Node 298/298、Vitest 23/23、Python `unittest` 1589/1589（9 skipped）、无头 Chromium 全 14 业务页 + `/access` + `feature-disabled` + `/daily-gold` 活动包 React 账号弹窗桥接（桌面 1440px 与窄屏 390px 均零横向溢出、全部动态 `<style>` 带 nonce、0 CSP 报错、0 异常、`/static/ui/assets/*` 返回 `private, max-age=31536000, immutable`）。 |

### 最终保留的兼容入口及原因

| 保留文件 / 路由 | 原因 |
| --- | --- |
| `templates/theme_head.html`、`templates/workspace_account_index.html`、`static/{theme,workspace,mobile,network,navigation-issues,updates,portal,checkin,workspace-accounts,workspace-account-index}.*`、`static/navigation-icons.svg` | 内置可导出／可导入活动包（`daily-gold`、`seven-day`、`sunday-drama`、`wechat-checkin`）及外部扩展的稳定宿主接入面，不依赖 `/static/ui/` 哈希 chunk。 |
| `/static/account-window.js`（Flask 动态路由 + `static/account-window.js` 回退副本） | 活动包与旧模板固定引用路径；默认返回新版 React 账号弹窗（`<StyleProvider layer>`）动态桥接器，支持 `LINGXI_UI_LEGACY_ROUTES=account-bridge` 一键回退。 |
| `static/login-captcha.{html,js,css}`、`static/coupon-captcha.{html,js}` | 官方滑块验证独立 iframe 页及其独立 CSP、`postMessage` 来源校验，被新版 `LoginCaptchaFrame` 与 `CouponCaptchaFrame` 直接复用。 |
| `recharge/templates/index.html`、`recharge/static/{activity.html,workspace.html,app.js,activity.js,workspace.js,style.css}` | 独立运行模式（`unified_login=false`）及周三充值日按路由回退入口；保留 `/recharge/static/tasks.html` → `/recharge/?tab=tasks` 重定向。 |
| `templates/{home,lingxi_tasks,accounts,bills,platforms,index,checkin,monthly_coupon,net_age,star_day,coupons,mobile_rights,member_benefits,access,feature_disabled}.html` 及对应 `static/*.js`、`static/*.css` | 支撑 `LINGXI_UI_LEGACY_ROUTES` 按页即时回退（无需代码回滚）以及 298 项既有 Node VM 行为回归测试；待本地重启服务并完成各运营商真实业务回执核验后，再按需分批下线。 |

每批完成后在本表记录日期、已切换的 URL、执行过的检查和剩余问题。构建成功、浏览器行为、容器运行和官方业务回执各自记录，便于下一批判断能否移除旧模板与旧脚本。
