# Web 工作台前端重构方案

**建议保留 Flask 多页面入口，按业务页整页迁移到 React 19、Ant Design 6、Vite 和 TypeScript 7.0。** 第一批交付登录后的首页、共享导航和整页灵犀任务列表。选这个起点可以先验证静态资源、访问控制、表格与弹窗组件及按路由回退，且不触碰运营商实时协议与支付链路。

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
| 路由与模板 | Flask 继续处理原 URL、查询参数、会话初始化、功能开关和 HTTP 状态。统一由模板入口辅助函数判断：该路由已启用新视图且 `static/ui/.vite/manifest.json` 存在时输出 React 挂载点与对应资源；否则回退旧模板。每个路由整页原子切换，不在同一页面内混跑新旧业务视图与双套状态。站内链接沿用原地址，保留书签、刷新和前进后退。 |
| 源码与构建 | 在 `web/` 放置独立的 `package.json`、锁文件、TS 和 Vite 配置；页面按账号、任务、卡券等业务组织。多个页面实际共用的导航外壳、账号选择器和请求处理再提取。根目录现有 npm 依赖（`jsdom`、`@napi-rs/canvas` 及 `net_age` 运行脚本）和测试保持独立。 |
| 静态产物与缓存 | Vite 多入口构建到 `static/ui/`（纳入 `.gitignore`，仓库不提交构建产物），资源基路径为 `/static/ui/`。Flask 从同一次构建的 manifest 递归解析入口、关联 CSS 和共享 chunk。HTML、API 及未登录拦截响应继续使用 `Cache-Control: no-store`；已通过访问控制且带内容哈希的 `/static/ui/assets/*` 返回 `Cache-Control: private, max-age=31536000, immutable`，避免 MPA 切页重复下载框架产物且防止公共代理缓存。 |
| API 与前端特例 | React 管理选择、展示、输入和确认；账号凭据、官方协议请求、加密、资格恢复、排程和提交结果继续由服务端管理。**保留两类前端既有特例**：一是卡券兑换在后端设备采集接通前，继续在前端执行官方 ConstID SDK（`prepare_risk` → `prepareExchangeRisk` → 读取 `_zw_kvani5r` 提交 `risk_token` 与 `risk_lid`）；二是登录与卡券两个官方滑块验证独立页及其 `postMessage` 交互。TS 类型按真实响应定义，保留业务错误码、冷却时间和待核对状态。[请求执行检查](REQUEST_EXECUTION_AUDIT.md) |
| 导航与活动包 | 从现有功能清单读取顺序、启停和活动入口。按 `home` 打开独立活动蓝图，同时兼容导入和导出活动 ZIP（`export_package` 仅打包 `activities/<目录>/` 内文件）。需保持可导出／可导入的活动包（含 `daily-gold`、`seven-day`、`sunday-drama`、`wechat-checkin` 及外部扩展）页面资源继续在各自 `activities/<目录>/static/` 内自包含交付，不依赖主站 `/static/ui/` 的哈希 chunk；仅通过稳定路径接入宿主公共导航、主题和账号弹窗桥接。[活动包打包](../activity_packages.py) |

现有主站、活动包和充值子应用各有页面入口。充值挂载点为 `/recharge/`，会话 Cookie 的路径为 `/recharge`；统一工作台下的任务标签使用 `/recharge/?tab=tasks`（并保留 `/recharge/static/tasks.html` 的兼容跳转）。[主站入口](../app.py) · [充值子应用](../recharge/app.py) · [功能开关](../workspace/feature_control.py) · [活动包规范](ACTIVITY_PLUGIN.md)

### 登录、全局协议与样式要在第一阶段验证

- **访问密码页。** 初期沿用 `/access`。P5 迁移登录页时为其配置独立构建入口，并在 Vite 分包策略中约束 `/access` 的依赖闭包不混入任何业务页模块；从 manifest 递归收集登录必需的 JS、CSS 后精确加入匿名放行集合，用未登录浏览器验证首次设密、登录、冷却、退出及返回原地址，确认业务入口和业务 chunk 仍受 `AccessGate` 保护。[访问控制](../workspace/access_security.py)
- **登录失效、功能停用与全局事件。** 公共请求处理在收到 `X-Workspace-Access` 及对应 401／428 时跳转 `/access?next=...`，收到匹配当前页的 `X-Workspace-Feature-Disabled`（423）时重载页面以显示功能关闭页；业务账号失效留在当前页处理。两种登录恢复后都先重新读取状态；原操作涉及支付、领取或发短信时，由用户核对结果后决定下一步。共享外壳兼容跨组件窗口事件（`accounts-changed`、`shared-accounts-changed`、`features-changed`、`platforms-changed`、`member-benefits-changed`、`net-age-counts-changed`、`coupon-reminders-changed`）。[共享外壳脚本](../static/workspace.js) · [导航问题角标](../static/navigation-issues.js)
- **组件样式与深浅色主题。** 主站和充值页的普通文档都使用 `script-src 'self'` 和 `style-src 'self'`。P0 直接用含 `Table`、`Modal`、`Drawer`、`Select`、`Tooltip`、`message` 的交互样例在实际响应头下验证：重点检查 `@rc-component/util`（如弹层滚动锁定 `updateCSS`）是否动态插入 `<style>`，以及构建期预生成的亮／暗两套静态 CSS 变量能否随 `html[data-theme="dark|light"]` 和 `localStorage['workspace-theme']` 正常切换。若底层组件确需运行时 `<style>` 注入，则在 P0 统一拍板按请求生成 CSP `nonce`（同步传入响应头与 `ConfigProvider csp`），解决前不切换业务页。在旧页面内嵌入新组件（如账号弹窗）时，须用 CSS `@layer` 或作用域隔离避免全局重置污染旧页样式。验证码页面沿用原有独立 CSP。[主站响应头](../app.py) · [主题脚本](../static/theme.js) · [Ant Design 样式兼容说明](https://ant.design/docs/react/compatible-style/)
- **开发方式。** 第一阶段采用 Vite 构建监听，浏览器始终从 Flask 的同一地址读页面、脚本和 API，保留 Origin、Cookie 和 CSRF 的真实行为。先用现有浏览器访问方式跑通，再评估是否需要热更新。[Vite 后端集成](https://v7.vite.dev/guide/backend-integration)

## 3. 迁移顺序与交付条件

| 阶段 | 页面与交付内容 | 完成条件 |
| --- | --- | --- |
| P0　建立基线 | 盘点内置页面、活动包、URL 别名、模板注入元数据（`workspace-features`、`workspace-network`、充值 `csrf-token`）、全局窗口事件与旧脚本。记录打开、刷新、切号、提交调用的接口及次数。接入 `web/` TS 检查、静态构建、manifest 解析、按路由回退开关及 `/static/ui/assets/*` 私有长缓存头。 | 隔离数据目录中，新入口受鉴权保护，带哈希静态资源返回 `private, max-age=31536000, immutable`；未构建 `static/ui/` 时给出明确构建提示；含弹层、表格、下拉和深浅色切换的样例在真实浏览器中零 CSP 报错。 |
| P1　首页、导航与任务页 | 迁移 `/` 首页、共享导航外壳（含动态菜单排序、问题角标、版本更新弹窗入口、主题与网络状态）及**整页 `/lingxi/tasks`**（列表、搜索筛选、左侧账号定位、批量调整／停止／删除、5 个弹窗与 `?new=1` 深链）。 | 首页统计、功能入口禁用提示、导航排序一致；`/lingxi/tasks` 整页独立完成读写与 `?new=1` 跳转，不做同页新旧脚本混跑；单页只有一组刷新定时器和事件订阅，可按路由切回旧模板。 |
| P2　账号与信息查询 | 先迁移嵌入式账号管理组件并保留固定入口 `/static/account-window.js` 作为加载桥，再切换独立 `/accounts` 页，随后迁移 `/information` 及别名 `/bills`（覆盖账单、余量、已订业务查询与退订验证）。 | 未迁移旧页和独立活动包无需感知 Vite 哈希路径即可打开新账号弹窗，样式不污染宿主旧页；保留 `requestSharedRelogin`、滑块验证、`accounts-changed` 与 `BroadcastChannel`。A 切 B 后慢响应不覆盖 B；重复点击 B 正常查询；查询期间完成登录能接续刷新。 |
| P3　平台与日常业务 | 迁移 `/platforms`（功能开关、菜单排序、活动包导入导出、访问密码、网络监听与更新设置面板）、`/lingxi`（`POST /api/chat` SSE 流式对话与中断控制）、`/checkin`（含赚金豆子任务、合作方登录与组队）、`/monthly-coupon`、`/net-age`；核对内置活动包（`/checkin/wechat`、`/daily-gold`、`/seven-day`、`/sunday-drama`）与新外壳兼容。 | 对话按 SSE 分段显示且切号能安全中断；活动开关、排序、导入、导出与重启生效流程可复验；微信渠道独立登录和执行；各内置活动包导出 ZIP 后再导入仍自包含可用，不依赖主站 `/static/ui/` 哈希 chunk。 |
| P4　领取、兑换与支付 | 逐页迁移 `/star-day`、`/coupons`、`/mobile-rights`、`/member-benefits`、`/recharge/`（含 `?tab=tasks` 与旧任务链接跳转）。每完成一个页面单独切换。 | 通过下节请求与状态回归；`/coupons` 完整保留 `prepareExchangeRisk` 风控 SDK、滑块验证及待支付订单锁定／查单／取消闭环；`/recharge/` 同时兼容主站挂载与独立子应用测试实例；原有定时精度、并发和轮次通过后端回归。 |
| P5　登录与收尾 | 核验 `/access` 依赖 chunk 边界后迁移 `/access`，核对 `feature_disabled.html`、旧链接和两个验证码入口。清理已无调用方的旧模板与旧脚本，同步更新根目录 `package.json` 检查命令、`smoke_docker.py` 资源探针及源码／镜像说明。 | 全部目标路由在源码与本地测试镜像可直达、刷新、登录和操作；活动包和外部扩展仍可打开；记录最终保留的兼容入口（如供活动包引用的桥接资源）及原因。 |

**账号弹窗桥接约束。** 旧页面和活动包模板硬编码加载 `/static/account-window.js`，原实现会请求 `/accounts` 抽取 `.account-shell` 挂载。P2 应保留 `/static/account-window.js` URL 作为稳定兼容层，由其按后端注入或固定桥接元数据挂载新版账号弹窗，兼容 `[data-account-window]`、`open-account-manager` 事件、`requestSharedRelogin` 的成功与取消回调、`accounts-changed` 及跨标签 `BroadcastChannel`，并与 `/accounts` 独立页共用同一套表单与验证码状态机，防止同一次操作重复发短信。[现有账号弹窗](../static/account-window.js)

## 4. 业务回归用例

测试记录应同时写出用户动作、账号、预期请求次数和最终页面状态。对会改变业务结果的操作，使用测试账号模型和可计数的模拟响应；运营商结果的验收另列实际回执。

| 场景 | 操作与预期结果 |
| --- | --- |
| 主动查询与凭据复用 | 打开页面、切换账号、再次点击或手动刷新，按该页规则发起只读查询。同账号并发恢复合并一次；凭据仍有效时复用。组件重新挂载、浏览器聚焦和后台轮询遵守原有触发条件。限流或需要人工验证时显示后端提示。 |
| 提交、风控与结果不确定 | 打开或关闭确认框产生 0 次提交；一次确认产生 1 次提交请求，双击期间锁定同一动作。卡券兑换完整走通 `prepare_risk` → 官方 ConstID SDK（`risk_token` + `_zw_kvani5r`）二次确认且失败保留已通过短信态。支付、兑换、验证码与当前账号及会话绑定。模拟服务端已受理但响应丢失，页面先查订单或官方记录，保留“待核对”，不自动重发。 |
| 星动日 | 分别计数 `/api/star-day/open` 与 `/api/star-day/status`，再核对后端调用。自动刷新仅读本地；今天已签到且本月已领取的账号跳过活动凭据准备。覆盖活动会话最长 2 小时、错过准备时间、每日资格限制、`-800` 当日停试和跨日／跨月恢复。 |
| 每日任务与周三充值 | 使用模拟时钟验证晚启动、晚登录先查官方进度，已完成任务跳过。微信渠道用自身已登录号码。周三按北京时间 07:55 准备、08:00 领取，关闭页面仍由 Python 调度。充值写请求携带本次子应用会话的 `X-CSRF-Token`。 |
| 活动权限、导出包与验证页 | 已禁用功能返回禁用页面或 API 423（带 `X-Workspace-Feature-Disabled` 触发已打开页重载），已删除活动保留 410 语义。远程用户不能执行受本机权限限制的导入、导出。活动包导出 ZIP 解压核对不漏静态资源。保留登录与卡券验证独立页、`postMessage` 来源检查和人工取消流程。 |

优先移植现有测试中的行为断言。有些 JS 测试用 VM 直接加载旧脚本并模拟 DOM；对应页面迁移后改由新组件测试覆盖相同场景，再移除对应旧断言。目录内活动包的用例也应单独执行。[星动日用例](../tests/test_star_day_workflow.mjs) · [卡券用例](../tests/test_coupon_workflow.mjs) · [充值工作台用例](../tests/test_recharge_workspace.mjs) · [鉴权用例](../tests/test_access_security.py)

## 5. 源码、Docker 与回退

**源码运行。** 计划在仓库根目录提供以下流程（需安装 Node.js 24+，实施时同步更新 [Linux 运行说明](LINUX.md)）。前三条 `npm` 命令属于 P0 拟新增的前端工程，`static/ui/` 不提交到 Git；启动服务继续使用现有脚本。未执行前端构建而缺少 `static/ui/` manifest 时，服务应给出明确的构建命令提示（迁移期间显式切回旧模板的路由除外），避免直接返回裸 500。前端开发时可用 `npm --prefix web run build:watch` 持续生成静态资源。测试期间将 `LINGXI_DATA_DIR` 指到项目外独立目录，只启动一个调度实例。

```bash
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web run build
./start.sh
```

**Docker 构建。** 增加独立前端构建阶段，显式固定构建机原生架构 `FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web-build`（避免在 GitHub Actions 构建 `linux/arm64` 镜像时通过 QEMU 模拟执行 TypeScript 7.0 Go 原生编译器与打包器），按 `web/package-lock.json` 安装依赖、执行类型检查和生产构建，将产物复制到最终镜像的 `/app/static/ui/`。现有根目录 Node、`jsdom`、`@napi-rs/canvas` 和后端业务资源继续按原阶段装入镜像。当前 `.dockerignore` 从 `**` 开始排除，且缺少根 `package*.json`、`workspace/`、`features/` 等有效输入（同时残留了已迁移的旧根路径 JSON 白名单）；实施时逐项补齐 `!/package.json`、`!/package-lock.json`、`!/workspace/**`、`!/features/**`、`!/web/**`，继续排除运行数据、密钥、各级 `node_modules` 及宿主机 `static/ui/`，从干净上下文构建。Compose 用户继续使用预构建镜像及原 `/data` 卷。[Dockerfile](../Dockerfile) · [构建上下文](../.dockerignore) · [镜像工作流](../.github/workflows/docker-image.yml) · [Docker 部署说明](DOCKER.md)

**验收分三层记录。**

1. 在隔离数据目录运行既有 Python、Node 和活动包回归，加上新页面的类型检查、构建和请求次数用例。每个迁移页面都核对登录态、URL、查询参数、缓存响应头、错误及取消。
2. 浏览器以桌面和窄屏宽度检查导航、表格、弹窗、深浅色主题、键盘焦点和状态提示。核对网络请求及 CSP 控制台输出，记录首屏压缩资源大小，确认首页没有预载全部活动代码。使用模拟响应的部分标注为本地回归。
3. 用本地测试镜像和专用临时卷扩展现有 Docker 冒烟检查。除健康检查外，登录后按实际 HTML／manifest 请求 JS 和 CSS，校验内容类型与 `Cache-Control`；检查动态活动页及充值 API，再用同一测试卷重建容器，核对合成账号、密钥和任务仍可读取。[镜像冒烟脚本](../build_tools/smoke_docker.py)

**按页回退。** 每批切换保留该页旧模板、旧资源及 Flask 路由级回退配置（如环境变量或回退列表）。遇到登录循环、CSP 拦截、账号串显或重复提交时，无需回滚代码提交即可将受影响路由切回旧模板，再用同一地址、同一测试账号复验；镜像部署也可切回上一已验证镜像并复用原卷。回退前后均应对待确认交易查单，保留凭据、订单和任务记录。

## 6. 进度记录

| 工作项 | 当前状态 | 完成时记录 |
| --- | --- | --- |
| 工具链与 Flask 最小样例 | 已在临时目录验证 | 见第 1 节 |
| P0、P1 | 待实施 | 基线盘点、弹层／主题 CSP 实测、缓存头、首页与整页 `/lingxi/tasks` 结果 |
| P2、P3 | 待实施 | 账号弹窗桥接兼容、已切换页面与活动包独立导出／导入复验结果 |
| P4、P5 | 待实施 | 逐页业务与风控验收、待核对事项、镜像冒烟、回退演练及旧资源清理记录 |

每批完成后在本表记录日期、已切换的 URL、执行过的检查和剩余问题。构建成功、浏览器行为、容器运行和官方业务回执各自记录，便于下一批判断能否移除旧模板与旧脚本。
