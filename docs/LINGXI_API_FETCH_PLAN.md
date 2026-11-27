# 灵犀「从 API 获取」统一优化方案与实施计划（v3）

> **文档状态**：已按计划落地实现并通过全量自动化验证  
> **适用范围**：与灵犀对话（`/lingxi` 多账号批量发送同一条 API 候选信息）、灵犀定时发送（`/lingxi/tasks` 发送设置每日定时获取任务 + 单任务内容/时间从 API 获取）、统一 API 协议规范（`Lingxi Feed API v1`）

---

## 1. 目标与已拍板边界

### 1.1 核心业务场景

围绕「移动灵犀活动口令（如不定时或每周二/周四默认 10:00 开抢的口令活动）」建立统一、安全、低延迟的外部 HTTPS API 接入体系：

1. **统一 API 协议规范（`Lingxi Feed API v1`）**：一套标准 JSON 格式覆盖活动口令（`content`）、精确到秒的发送时刻（`run_at`）、多行活动说明描述（`description`）及多条目候选列表（`items`），同时兼容第三方纯文本接口与自定义 JSON 路径提取。
2. **与灵犀对话（`/lingxi`）— 从 API 获取并多账号批量发送**：
   - 从公网 HTTPS API 拉取候选信息列表（展示标题、口令正文、活动时间与活动说明描述）；
   - **单选 1 条候选信息**（仅 1 条时自动选中，支持微调确认），**多选/全选有效共享账号**，一键将**同一条内容**批量发给所选的全部账号；
   - 由 Python 后端受控并发发送、复用各账号有效凭据、实时核对各账号回复，随时可停止。
3. **灵犀定时发送（`/lingxi/tasks`）— 全局定时获取 + 单任务按需获取**：
   - **「发送设置」新增每日定时从 API 获取任务信息**：针对一般不定时默认 `10:00` 活动，**默认每天北京时间 `09:30`（提前半小时）**自动从 API 获取当日定时任务信息（口令、精确到秒的时间、活动说明），支持自定义任意 `HH:MM` 获取时间与手动「立即获取」，幂等创建/更新待执行定时任务（默认覆盖全部有效共享账号，也支持指定账号）；
   - **单任务级「发送内容」与「发送时间」均支持从 API 获取**：新建/编辑与批量调整时可分别选择手动或从 API 获取（标准接口一键同源复用），动态内容采用两阶段准备流水线（`T - fetch_before_seconds` 提前拉取 + Singleflight 3 秒缓存）保全精确到秒与 `0.2s` 连发精度，默认严格中止、可选兜底降级。

### 1.2 已确认的核心安全与行为基线

| 决策项 | 已确认结论 |
|---|---|
| **协议与网络范围** | 仅允许公网 `https://`；严禁 `http://` 及非 HTTP 协议；严格拦截私网、回环、链路本地、多播、CGNAT 与云元数据 IP（含 IPv4-mapped IPv6）；端口允许默认 `443` 及非特权公网端口 `1024..65535` |
| **重定向策略** | 严格禁止 `3xx` 重定向（`allow_redirects=False`），收到 3xx 直接报错提示填写最终 HTTPS 地址 |
| **测试获取与预览** | 保留辅助接口 `POST /api/lingxi/content-source/test`（无缓存实时拉取）与前端即时预览，保存/发送前可核对提取结果与活动说明 |
| **失败重试与兜底** | 单次有界请求，**不自动重试**；定时发送内容拉取默认严格模式（失败/为空中止本轮发送），可选填兜底内容降级发送 |
| **说明描述防 XSS** | 外部 API 的 `description` 可能含 `<a>` 等 HTML 标签，后端净化为纯文本（保留换行与 Emoji、剥离 HTML 标签，上限 4000 字符），前端一律纯文本渲染 |
| **前端改造范围** | 仅改造 React 新版前端（[ui_assets.py](../workspace/ui_assets.py) 默认启用）；旧版模板（[lingxi_tasks.html](../templates/lingxi_tasks.html)）保持后端数据兼容不双写 |
| **工程红线** | 全部外发请求由 Python 经 [http_transport.py](../workspace/http_transport.py) 发起（兼容桌面/安卓并受 `FeatureControl` 开关租约管控）；绝不向外部 API 携带移动 Cookie/Token；入口只校验一次；复用共享账号有效凭据且不损 `0.2s` 连发精度 |

---

## 2. 统一 API 协议设计：`Lingxi Feed API v1`

支持三种解析模式（`response_type`）：
- **`standard`（推荐默认 · 灵犀标准 API 格式）**：零路径配置，原生解析口令、精确到秒时间、活动说明描述、多条目列表与业务状态码；
- **`text`（纯文本）**：直接取 UTF-8 正文（用于单条口令或单行时间）；
- **`json`（自定义 JSON 路径）**：纯 Python 线性路径解析器提取第三方 JSON 字段（支持点分 `data.content`、数组正负索引 `items[0].text` / `list[-1].word`、引号键 `data["my.key"]`）。

### 2.1 标准请求规范

- **请求方式**：`GET` 或 `POST`（仅公网 `https://`，禁止 `3xx` 重定向）。
- **请求头**：仅附带最小干净头，**严禁携带任何中国移动/灵犀 Cookie、Token 或账号信息**：
  ```http
  Accept: application/json, text/plain, */*
  User-Agent: LingxiWorkspace/FeedClient
  Content-Type: application/json   # 仅 POST 且含请求体时携带
  ```
- **POST 请求体**：可选填合法 JSON（UTF-8 编码 ≤ 8192 字节），留空时发送 `{}`。

### 2.2 标准完整响应示例（HTTPS `200 OK`, `≤ 128 KB`）

```json
{
  "version": 1,
  "code": 0,
  "message": "ok",
  "updated_at": "2026-11-17T09:30:00+08:00",
  "data": {
    "title": "灵犀带你省 · 好运节节高",
    "content": "#甘蔗节节高",
    "run_at": "2026-11-17T10:00:00+08:00",
    "description": "💌灵犀带你省，好运节节高！\n🎁福利焕新！总量🆙70万份\n✅今日活动口令：#甘蔗节节高\n⏰口令有效期：\n11月17日（10：00~23：59）\n<a href=' '>点我打开👉🏻中国移动APP</a >\n参与活动，领至高9元大额话费券\n----------------------------\n📢【重要通知】\n活动将在每周二、周四上午10:00准时在中国移动APP内开抢！\n奖品限量70万份，先到先得，快来和灵犀互动吧🎁",
    "repeat_count": 3,
    "interval": 1,
    "weekly": false,
    "items": [
      {
        "id": "20261117-1000",
        "title": "10点场 · 灵犀带你省",
        "content": "#甘蔗节节高",
        "run_at": "2026-11-17T10:00:00+08:00",
        "description": "💌灵犀带你省，好运节节高！\n🎁福利焕新！总量🆙70万份\n✅今日活动口令：#甘蔗节节高\n⏰口令有效期：\n11月17日（10：00~23：59）\n参与活动，领至高9元大额话费券\n----------------------------\n📢【重要通知】\n活动将在每周二、周四上午10:00准时在中国移动APP内开抢！\n奖品限量70万份，先到先得，快来和灵犀互动吧🎁",
        "repeat_count": 3,
        "interval": 1,
        "weekly": false
      }
    ]
  }
}
```

### 2.3 「今日无活动」与极简写法示例

1. **今日无活动标准返回**（`09:30` 定时获取识别为空活动，记录「今日暂无活动」，不报错、不建任务、当天不再重复自动拉取）：
   ```json
   {
     "version": 1,
     "code": 0,
     "message": "今日暂无活动",
     "updated_at": "2026-11-18T09:30:00+08:00",
     "data": {
       "items": []
     }
   }
   ```
2. **扁平单条极简写法**（免外层信封）：
   ```json
   {
     "title": "灵犀带你省",
     "content": "#甘蔗节节高",
     "run_at": "2026-11-17 10:00:00",
     "description": "11月17日 10:00 开抢，领至高9元大额话费券"
   }
   ```
3. **扁平多条候选极简写法**：
   ```json
   {
     "items": [
       { "id": "a1", "title": "10点场口令", "content": "#甘蔗节节高", "run_at": "2026-11-17 10:00:00", "description": "限量70万份" },
       { "id": "a2", "title": "加场口令", "content": "#好运节节高", "run_at": "2026-11-17 14:00:00", "description": "下午加场" }
     ]
   }
   ```

### 2.4 完整字段规范表

| 层级 | 字段 | 类型 | 必填 | 格式与校验规则 |
|---|---|---|---|---|
| 顶层 | `version` | `int` | 否 | 协议版本号，当前为 `1` |
| 顶层 | `code` | `int \| str` | 否 | 业务状态码；缺省视作成功，存在时仅 `"0"` 或 `"200"` 视作成功，其余按业务失败处理（防止错误 JSON 被当正文发送） |
| 顶层 | `message` | `str` | 否 | 上游说明信息；报错或空活动时脱敏截断（≤ 120 字符）展示 |
| 顶层 | `updated_at` | `str` | 否 | 数据更新时间（ISO-8601），用于预览与同步状态显示 |
| `data` / 顶层 / `items[]` | `id` | `str` | 否 | 条目稳定标识（1～64 字符），用于每日自动同步幂等去重及单任务精准绑定 |
| `data` / 顶层 / `items[]` | `title` | `str` | 否 | 活动/候选标题（≤ 80 字符），用于列表与候选卡片展示 |
| `data` / 顶层 / `items[]` | `content` | `str \| int \| float` | 按场景 | 发送给灵犀的口令/正文；有限数字自动转文本，去首尾空白后须为 **1～8000 字符**；拒绝 `null`/`bool`/`object`/`array` |
| `data` / 顶层 / `items[]` | `run_at` | `str \| int` | 按场景 | **精确到秒**的预约发送时间；接受 `YYYY-MM-DDTHH:MM:SS+08:00`、`YYYY-MM-DDTHH:MM:SSZ`、`YYYY-MM-DD HH:MM:SS`（按北京时间解析）及 10 位秒级 / 13 位毫秒级 Unix 时间戳；**拒绝缺少秒位的模糊格式**（如 `2026-11-17` 或 `2026-11-17 10:00`），统一归一化为 `+08:00` |
| `data` / 顶层 / `items[]` | `description` | `str` | 否 | 活动说明/通知描述（支持多行与 Emoji）；后端使用标准库安全剥离 HTML 标签（如 `<a href='...'>点我打开👉🏻中国移动APP</a>` 净化为纯文本 `点我打开👉🏻中国移动APP`），长度上限 **4000 字符**，仅用于展示，**不发送给灵犀** |
| `data` / 顶层 / `items[]` | `repeat_count` | `int` | 否 | 建议连发次数（1～20）；未提供时采用发送设置中的默认值（默认 `3`） |
| `data` / 顶层 / `items[]` | `interval` | `float` | 否 | 建议发送间隔秒数（0.2～3600）；未提供时采用默认值（默认 `1` 秒） |
| `data` / 顶层 / `items[]` | `weekly` | `bool` | 否 | 建议是否每周重复（默认 `false`） |
| `data` / 顶层 | `items` | `array` | 否 | 候选/排期列表，上限 **50 条**；无 `items` 但存在顶层/`data.content` 时自动封装为单元素列表；`items: []` 且无 `content` 视作「暂无活动」 |

---

## 3. 整体架构与三大核心流程

```mermaid
flowchart TD
    subgraph "前端 React 页面"
        ChatUI["/lingxi 即时对话页\nAPI 获取候选 -> 单选1条 -> 多账号批量发送"]
        SettingsUI["/lingxi/tasks 发送设置弹窗\n并发上限 + 每日定时 API 获取(默认09:30)"]
        TaskUI["/lingxi/tasks 定时任务页\n今日活动公告 + 任务列表 + 单任务API内容/时间"]
        HomeUI["/ 首页\n近期任务摘要"]
    end

    subgraph "后端业务模块 (features/lingxi)"
        Routes["routes.py\n/content-source/test\n/settings & /settings/sync-now\n/tasks/save|adjust|sync-schedule\n/chat/batch/*"]
        Feed["content_source.py\n校验 + 公网HTTPS/SSRF + 协议/路径解析\nHTML说明净化 + Singleflight(3s)"]
        Batch["instant_batch.py\nLingxiInstantBatchRunner\n同一条内容 -> 多账号受控并行发送"]
        Sched["scheduler.py\nLingxiScheduler\n每日定时API同步 + 两阶段精准发包"]
    end

    subgraph "基础底座 (workspace)"
        HTTP["http_transport.py\nFeatureSession (桌面curl/安卓Native)"]
        Coord["session_coordinator.py\n共享账号凭据复用 ensure_token"]
        DB["accounts/storage.py\nSQLite 加密 BLOB (零DDL迁移)"]
    end

    ChatUI --> Routes
    SettingsUI --> Routes
    TaskUI --> Routes
    HomeUI --> Routes
    Routes --> Feed
    Routes --> Batch
    Routes --> Sched
    Batch --> Coord
    Sched --> Feed
    Sched --> Coord
    Sched --> DB
    Feed --> HTTP
```

### 3.1 「与灵犀对话（`/lingxi`）」：API 获取候选 → 多账号批量发送同一条信息

```mermaid
sequenceDiagram
    participant User as "用户 (/lingxi)"
    participant API as "后端 routes.py"
    participant Feed as "content_source.py"
    participant Runner as "LingxiInstantBatchRunner"
    participant Coord as "session_coordinator"
    participant Lingxi as "灵犀聊天 SSE"

    User->>API: "1. POST /api/lingxi/content-source/test (purpose=feed)"
    API->>Feed: "无缓存拉取公网 HTTPS API"
    Feed-->>User: "返回候选列表 (title + content + run_at + 净化后description)"
    User->>User: "2. 单选 1 条候选信息 + 多选/全选有效共享账号"
    User->>API: "3. POST /api/lingxi/chat/batch/start {login_ids, content, new_session}"
    API->>Runner: "校验有效账号列表与正文(1..8000)，创建 batch_id"
    par "多账号受控并行 (上限 min(4, global_concurrency))"
        Runner->>Coord: "各账号复用 ensure_token (隔离互不影响)"
        Runner->>Lingxi: "每账号发送同一条 content 并流式收集回复/卡片"
        Lingxi-->>Runner: "保存各账号状态与完整回复"
    end
    User->>API: "4. 轮询 GET /api/lingxi/chat/batch/<id> (随时 POST stop)"
    API-->>User: "展示各账号进度/回复，支持将当前账号回复同步到对话窗"
```

设计要点：
- **单条候选 × 多账号**：拉取到多条候选时，用户通过单选卡片选中 **1 条**（仅 1 条时自动选中），同时可查看该条目的完整 `description` 活动说明，并支持微调发送正文后确认发往所有已勾选的有效共享账号。
- **快捷复用 API 地址**：若「发送设置」已配置过公网 HTTPS API 地址，抽屉打开时自动预填该地址，免去重复输入。
- **凭据复用与隔离**：各账号严格调用 `coordinator.ensure_token(saved)` 复用有效凭据；单个账号鉴权失败或网络异常仅标记该账号失败，不影响其他账号；随时点击「停止后续发送」仅取消尚未发出的账号，保留已在接收的回复，绝不自动重发。

### 3.2 「发送设置」：每日定时从 API 获取定时任务信息（默认 `09:30` 对应 10:00 活动）

```mermaid
sequenceDiagram
    participant Tick as "调度循环 tick"
    participant Sync as "每日 API 同步器 (LingxiScheduler)"
    participant Feed as "ContentFetchCoordinator"
    participant ExtAPI as "公网 HTTPS API"
    participant Store as "SQLite 加密存储"

    Note over Tick,Sync: "到达每日设定北京时间 (默认 09:30，支持 00:00..23:59 自定义)"
    Tick->>Sync: "检查 enabled && last_fetch_date != today && now >= fetch_time"
    Sync->>Store: "先标记今日检查记录 (每日自动最多 1 次，防失败循环重试)"
    Sync->>Feed: "单次有界 HTTPS 请求 (禁3xx, 128KB, 不重试)"
    Feed->>ExtAPI: "GET / POST"
    ExtAPI-->>Feed: "返回 Lingxi Feed API v1 数据"
    alt "返回 items 为空 / 无活动"
        Sync->>Store: "记录 status=empty (今日暂无活动)，不建任务"
    else "返回有效活动条目"
        loop "遍历条目 (仅处理 run_at > now 的未来条目)"
            Note over Sync: "若缺 run_at 则按默认开抢时刻(默认 10:00:00)补全并校验未来"
            loop "覆盖目标有效共享账号 (默认全部有效账号)"
                Sync->>Store: "按 api_sync_key 幂等创建或更新 waiting 任务 (附带 title/description)"
            end
        end
        Sync->>Store: "保存同步结果与当日活动说明 last_description，唤醒调度线程"
    end
```

关键边界与约定（严格契合 `AGENTS.md`）：
1. **默认提前半小时 + 自由自定义**：
   - 每日自动获取时间 `fetch_time` 默认为北京时间 **`09:30`**（契合一般不定时默认 `10:00` 活动提前半小时准备），可自定义为 **`00:00`～`23:59`** 任意分钟；
   - 默认活动时间 `default_run_time` 为 **`10:00:00`**（精确到秒）：当外部 API 返回了精确 `run_at` 时优先使用 API 的 `run_at`；若外部 API 仅提供口令正文未提供时间，则使用当日 `default_run_time`。
2. **每日最多自动拉取 1 次 + 晚启动补检**：
   - 若程序在 `09:30` 之后（如 `09:45`）启动且当天未检查过，自动补拉 **1 次**并立刻写入 `last_fetch_date = today`；
   - 仅对 `run_at > now` 的未来活动创建待执行任务，已过期的活动绝不补发；
   - 遇到网络失败或解析异常记录清晰状态，**绝不循环重试**；用户可随时点击「立即获取」（手动触发不受每日一次限制）。
3. **幂等去重与账号自动纳入**：
   - 自动生成的任务记录来源标识 `api_sync_key = "{date}:{item_key}"`（其中 `item_key` 优先取 `item.id`，其次取 `run_at`）：
     - 再次同步（例如手动点「立即获取」刷新口令或改期）时，若该账号对应的任务仍处于 `waiting` 状态，直接**原地更新**其 `content` / `run_at` / `next_run_at` / `description`；
     - 若任务已执行、执行中或被用户主动停止，**绝不重复创建**也不干扰执行！
   - 目标账号默认采用 `'all'`（覆盖共享账号池所有有效账号），同步成功后当天若新增或恢复登录了共享账号，通过 `register_login_restored_hook` 直接复用本地已保存的今日有效活动缓存为该账号补建未来任务，**无需再次请求外部 API**；同时也支持在发送设置中切为「仅指定账号」。
   - 若同步生成任务数量加上现有任务会超过 50 项上限，优先跳过并给出清晰提示「任务数已达 50 上限，请清理已结束任务后重新同步」。

### 3.3 「定时发送」单任务两阶段准备流水线（保全精确到秒与 `0.2s` 连发）

```mermaid
sequenceDiagram
    participant Tick as "调度 tick (T-30s)"
    participant Worker as "任务线程 _worker"
    participant Coord as "共享账号 prepare"
    participant Fetch as "ContentFetchCoordinator (Singleflight+3s)"
    participant ExtAPI as "公网 HTTPS API"
    participant Queue as "并发队列 (1..1024)"
    participant Lingxi as "灵犀 SSE"

    Tick->>Worker: "T-30s 启动准备 (state=preparing)"
    Worker->>Coord: "复用/核验共享账号 Token"
    Coord-->>Worker: "账号就绪"
    alt "content_mode == api"
        Worker->>Worker: "_wait_until(T - fetch_before_seconds)"
        Worker->>Fetch: "resolve_content(source, budget)"
        alt "命中并发 Singleflight 或 3s 正缓存"
            Fetch-->>Worker: "复用同源结果 (cache_hit=true)"
        else "首次拉取"
            Fetch->>ExtAPI: "公网 HTTPS + 禁3xx + 128KB (不重试)"
            ExtAPI-->>Fetch: "HTTP 2xx"
            Fetch-->>Worker: "返回口令正文 (1..8000字符)"
        end
        alt "失败或内容为空"
            alt "已填兜底内容"
                Worker->>Worker: "降级发送 fallback_content 并记录原因"
            else "严格模式"
                Worker->>Worker: "标记本轮 failed，中止不发灵犀"
            end
        end
    end
    Worker->>Worker: "核验 (now - target) <= 2s 后进入 running"
    loop "repeat_count 次连发 (0.2s..3600s)"
        Worker->>Queue: "按 planned_at 入队同一轮已锁定正文"
        Queue->>Lingxi: "携带账号 Token 独立发起流式发送"
    end
```

---

## 4. 存储与安全设计细节（零 SQLite DDL 迁移）

### 4.1 加密持久化存储

- **定时任务（`lingxi_tasks` 表）**：现有加密 JSON BLOB 零改表结构，任务字典向后兼容扩展：
  - `title`（`str`，默认 `""`）、`description`（净化后纯文本 `str`，默认 `""`）
  - `api_sync_key`（`str`，由每日定时获取生成的幂等键，手动任务为 `""`）
  - `content_mode`（`'manual' | 'api'`，旧任务缺省 `'manual'`）、`content_source`（`dict | None`）、`content_resolution`（`dict | None`，并归档至 `history`）
  - `time_mode`（`'manual' | 'api'`，旧任务缺省 `'manual'`）、`schedule_source`（`dict | None`）、`schedule_resolution`（`dict | None`）
  - 保持 `content` 恒为 `str`、`ACTIVE` 状态集合不变，列表轮询裁剪大正文与 `description` 并脱敏 URL Query 值。
- **发送设置扩展（`activity_state` 表键 `'lingxi-api-settings'`）**：
  - 原 `lingxi_settings(id=1, concurrency)` 保持不变；
  - 新增的 `api_sync` 配置（含可能带密钥参数的 HTTPS URL、自定义获取时间 `fetch_time`、默认开抢时间 `default_run_time`、账号范围、默认次数/间隔及当日已拉取活动缓存与 `last_description`）统一经 `storage.save_activity_data('lingxi-api-settings', data)` 加密存储，零 DDL 变更且自带静态加密保护。

### 4.2 SSRF 与内容安全清单

1. **公网 HTTPS 强校验**：强制 `scheme == 'https'`、禁止 `user:pass@`、禁止空白与控制字符、长度 ≤ 2048、端口限定 `443` 或 `1024..65535`。
2. **DNS 双重公网检验**：保存时拒绝明文非公网 IP，每次连接前经 `socket.getaddrinfo` 检查所有解析地址（含 `ip.ipv4_mapped or ip`），必须全部满足 `is_global and not is_multicast`。
3. **禁止重定向与大小/时间有界**：`allow_redirects=False`；流式读取硬顶 `128 KB`；超时 `1..15s`（连接 ≤ `min(3, timeout)`）；单次请求绝不自动重试。
4. **HTML 说明安全净化**：使用 Python 标准库 `html.parser.HTMLParser` 剥离 `<script>`/`<style>` 内容与其他 HTML 标签，保留纯文本与换行，截断至 `4000` 字符；前端禁止 `dangerouslySetInnerHTML`。
5. **凭据零外泄与功能开关联动**：独立 `workspace.http_transport.requests.Session` 发起请求，自动受 `FeatureControl('lingxi')` 租约管控，绝不附带任何移动 Cookie/Token。

---

## 5. 拟变更文件清单

### 5.1 后端模块

| 文件 | 变更 | 核心职责 |
|---|---|---|
| [content_source.py](../features/lingxi/content_source.py) | **[NEW]** | `validate_api_source`、公网 HTTPS/DNS SSRF 防护、`allow_redirects=False`、128KB 流式截断、`Lingxi Feed API v1` 与纯文本/JSON 路径解析、精确到秒 `parse_api_time`、`sanitize_description_text` HTML 净化、`ContentFetchCoordinator`（Singleflight + 3s 正缓存）、`sanitize_url_for_display` |
| [instant_batch.py](../features/lingxi/instant_batch.py) | **[NEW]** | `LingxiInstantBatchRunner`：同一条候选内容向多个共享账号受控并行发送（复用 `ensure_token`，跨账号并发 `min(4, global_concurrency)`，随时停止保留在途回复，最多留存 5 批，联动账号退出与停机清理） |
| [scheduler.py](../features/lingxi/scheduler.py) | **[MODIFY]** | 扩展 `validate_plan`/`adjust_batch`/启动加载支持 `content_mode` + `time_mode` + `title`/`description`；扩展 `settings()`/`update_settings()` 管理 `api_sync` 配置（默认 `09:30`、可自定义）与持久化；在 `tick()` 中加入每日一次定时/晚启动自动同步逻辑与 `sync_from_api_now()`；新增 `sync_schedule()`；新增 `on_login_restored()` 复用当日已拉取活动自动补建新账号任务；`_worker` 落地两阶段准备流水线与 `history` 归档 |
| [routes.py](../features/lingxi/routes.py) | **[MODIFY]** | 装配共享 `ContentFetchCoordinator` 与 `LingxiInstantBatchRunner`；扩展 `GET/POST /api/lingxi/settings`；新增 `POST /api/lingxi/content-source/test`（并发信号量 4，无缓存）、`POST /api/lingxi/settings/sync-now`、`POST /api/lingxi/tasks/sync-schedule`、`POST /api/lingxi/chat/batch/start`、`GET /api/lingxi/chat/batch/<batch_id>`、`POST /api/lingxi/chat/batch/<batch_id>/stop` |
| [app.py](../app.py) & [lifecycle.py](../workspace/lifecycle.py) | **[MODIFY]** | 绑定 `lingxi_batch_runner` 到 `FeatureControl('lingxi')` 与优雅停机；注册 `coordinator.register_login_restored_hook` 联动当日 API 活动自动覆盖新恢复账号 |

### 5.2 前端模块（React + Ant Design v6）

| 文件 | 变更 | 核心职责 |
|---|---|---|
| [lingxi.ts](../web/src/api/lingxi.ts) & [lingxiChat.ts](../web/src/api/lingxiChat.ts) | **[MODIFY]** | 补齐 `LingxiApiSource`、`LingxiFeedItem`（含 `description`）、`LingxiApiSyncSettings`、`LingxiInstantBatch` 等类型及对应请求函数 |
| [ApiSourceForm.tsx](../web/src/components/ApiSourceForm.tsx) | **[NEW]** | 跨「发送设置」「新建/编辑任务」「批量调整」「即时对话批量发送」复用的公网 HTTPS API 配置与「测试获取」即时预览组件（含 `description` 活动说明预览与多条目选择） |
| [BatchApiSendDrawer.tsx](../web/src/pages/lingxi-chat/BatchApiSendDrawer.tsx) & [LingxiChatPage.tsx](../web/src/pages/lingxi-chat/LingxiChatPage.tsx) | **[NEW] / [MODIFY]** | `/lingxi` 顶部新增「API 批量发送」入口；抽屉内拉取候选列表（默认预填发送设置中的 API 地址）、单选 1 条候选信息并查看活动说明、多选/全选有效共享账号、确认后批量发送、实时查看各账号回复与停止控制，并支持将当前账号本条回复同步到对话窗 |
| [TaskModals.tsx](../web/src/pages/lingxi-tasks/TaskModals.tsx) | **[MODIFY]** | **1. `SendSettingsModal`**：保留并发上限，新增「定时从 API 获取任务信息」配置区（开关、API 地址与协议、每日获取时间 `HH:MM` 默认 `09:30`、默认开抢时刻 `HH:MM:SS` 默认 `10:00:00`、默认次数/间隔、目标账号范围「全部有效账号 / 指定账号」、最近同步状态与「立即获取」按钮）；**2. `TaskEditorModal` & `BatchAdjustModal`**：内容与时间均支持手动/API 切换（同源一键复用）、提前获取秒数与可选兜底内容；**3. `DeleteConfirmModal`**：复用摘要工具展示 API 任务 |
| [taskModel.ts](../web/src/pages/lingxi-tasks/taskModel.ts)、[LingxiTasksPage.tsx](../web/src/pages/lingxi-tasks/LingxiTasksPage.tsx)、[ExecutionDrawer.tsx](../web/src/components/ExecutionDrawer.tsx)、[HomePage.tsx](../web/src/pages/home/HomePage.tsx) | **[MODIFY]** | 列表页新增当日同步状态与可折叠「今日活动说明」条、内容/时间 `API` 标签、批量/单条「同步时间」及「立即获取」操作；执行抽屉完整展示纯文本 `description` 活动说明、每轮实际发送正文（含 `history`）及缓存复用/降级原因；首页清晰展示 API 任务摘要 |

---

## 6. 验证计划

### 6.1 自动化测试

1. **`[NEW] tests/test_lingxi_content_source.py`**：
   - 安全与 SSRF：拦截 `http://`、`file://`、控制字符、`user:pass@`、超长 URL、非法端口、非公网字面 IP 与 DNS 解析出的全部私网/回环/链路本地/多播/CGNAT/云元数据/IPv4-mapped IPv6 地址；拦截 `301/302/307/308`；128KB 截断；零移动 Cookie/Token；失败恒仅请求 1 次（无重试）。
   - `Lingxi Feed API v1` 解析：完整信封（含用户真实活动示例 `#甘蔗节节高` + 含 `<a href=' '>` 的多行 `description` 净化验证）、今日无活动 `items: []`、极简对象/数组、`code != 0` 拦截；`run_at` 精确到秒校验（通过 `+08:00`/`Z`/`YYYY-MM-DD HH:MM:SS`/10 位与 13 位时间戳，拒绝缺秒 `2026-11-17` 与 `2026-11-17 10:00`）；自定义 JSON 路径提取；10 线程 Singleflight + 3s 正缓存验证。
2. **`[NEW] tests/test_lingxi_instant_batch.py`**：
   - 同一条候选正文发往多个有效共享账号（并行上限 `min(4, concurrency)`、凭据复用、单账号失败不影响其他账号、`stop` 取消未发账号保留在途回复、账号退出联动、功能关闭 `423`、CSRF/Origin 拦截）。
3. **`[MODIFY] tests/test_lingxi_scheduler.py`**：
   - 发送设置 `api_sync` 加密持久化与校验（默认 `09:30` / 自定义时间 `HH:MM` / 非法时间拒绝）；
   - 每日 `09:30` 自动同步 1 次（创建多账号任务并附带 `description`、当天不再重复自动拉取、晚启动补检 1 次且跳过过期条目、重复手动同步幂等更新 `waiting` 任务不重复建单、今日无活动静默记录、账号恢复登录复用本地当日缓存补建任务零额外外网请求）；
   - 单任务 `content_mode='api'` 两阶段提前拉取与 `0.2s` 精度、严格中止 vs 兜底降级、`time_mode='api'` 校验与 `sync_schedule`、每周多轮 `history` 存档、老静态任务加密恢复兼容。
4. **前端测试 `[MODIFY] web/src/test/homeAndLingxiTasks.test.tsx` & `[NEW] web/src/test/lingxiChatBatch.test.tsx`**：
   - `/lingxi` 批量抽屉（拉取候选、展示活动说明、单选 1 条 + 多选账号、确认发送、进度轮询与停止）；
   - `/lingxi/tasks` 发送设置 `api_sync` 配置与立即获取、任务编辑内容/时间 API 切换、执行抽屉纯文本展示 `description`（验证含 `<a href>` 文本不产生真实 `<a>` DOM 节点，防 XSS）。

实施后执行：

```bash
pytest tests/test_lingxi_content_source.py tests/test_lingxi_instant_batch.py tests/test_lingxi_scheduler.py tests/test_lingxi_queue.py tests/test_p2_wave2c_ssrf.py
python3 -m unittest discover -s tests -p "test_*.py"
npm --prefix web run typecheck && npm --prefix web run build && npm --prefix web test && npm test
```

### 6.2 手工验收清单

1. 在 `/lingxi/tasks` 打开「发送设置」，配置标准 HTTPS 测试接口与每日获取时间（默认 `09:30` 并测试自定义如 `09:45`），点击「立即获取」，核对页面展示的「今日活动说明」（无原始 `<a>` 标签）、各有效共享账号自动生成的 `10:00:00` 定时任务及幂等二次点击不重复建单。
2. 在 `/lingxi` 点击「API 批量发送」，确认自动带出接口地址，拉取候选后单选 `#甘蔗节节高` 并全选有效共享账号，确认发送后核对各账号实时回复及「停止」控制。
3. 在 `/lingxi/tasks` 新建单条任务，测试内容/时间切换 API（同源复用）、兜底降级与严格中止，核对 `http://`、私网 IP、`302` 重定向及缺秒时间均被明确拦截。

---

## 7. 实施分期

1. **阶段 1**：`features/lingxi/content_source.py`（协议、精确到秒时间、HTML 说明净化、SSRF 防护、Singleflight）+ `tests/test_lingxi_content_source.py`。
2. **阶段 2**：`features/lingxi/scheduler.py` + `routes.py` + `app.py`（发送设置每日定时 API 同步、单任务内容/时间 API、两阶段流水线、`test`/`sync-now`/`sync-schedule` 接口）+ `tests/test_lingxi_scheduler.py`。
3. **阶段 3**：`features/lingxi/instant_batch.py` + `routes.py` + `lifecycle.py`（多账号发送同一条候选信息）+ `tests/test_lingxi_instant_batch.py`。
4. **阶段 4**：`ApiSourceForm.tsx`、`BatchApiSendDrawer.tsx`、`SendSettingsModal`、`TaskEditorModal`、`LingxiTasksPage`、`ExecutionDrawer`、`LingxiChatPage`、`HomePage` + 全量自动化构建与回归验证。
