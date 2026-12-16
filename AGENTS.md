# EdgeBlog — 项目约定与踩坑记录

## Cloudflare Workers

### `run_worker_first = true` 时 `_headers` / `_redirects` 失效

`wrangler.jsonc` 里配置了 `"assets": { "run_worker_first": true }`，所有请求都会先进入
`functions/worker.ts`。此时静态资源目录下的 `_headers`、`_redirects` **不会**作用于
经过 Worker 的响应（Cloudflare 只在「直接由 assets 提供」的响应上应用它们）。

**解决**：不要依赖 `public/_headers`，把安全头与缓存策略集中写进 Worker。本项目在
`functions/worker.ts` 的 `decorateAsset()` 里统一施加：

- 所有静态资源响应补 `SECURITY_HEADERS`（CSP、nosniff、HSTS 等）
- `/assets/*`（内容哈希）→ `immutable` 长缓存
- `/favicon.svg` → 1 天缓存

（迁移到这个 Worker 时已删除 `public/_headers`，避免两处规则不一致产生误导。）

### Pages 不支持 Cron Trigger

定时任务必须部署为 Worker（`export default { fetch, scheduled }` + `wrangler.jsonc`
的 `triggers.crons`）。cron 表达式是部署级的、无法按任务动态生成，所以本项目采用
「固定高频轮询（`*/5 * * * *`）+ `automation_tasks.next_run_at` 判到期」的方案；
排期字段按 UTC+8 语义收/发，换算成 UTC 后存入 `next_run_at`。

### 「一天多次」用 `times_of_day` 存列表，`time_of_day` 只保留第一个时刻

定时任务支持同一天多个执行时刻（`migrations/0014`）。为了兼容旧数据与旧客户端：

- `time_of_day` 继续存在，固定写列表里的**第一个**时刻；
- `times_of_day` 存完整 JSON 数组（如 `["09:00","12:00","18:00"]`），`'[]'` 表示沿用
  `time_of_day`；
- `shared/schedule.ts` 的 `normalizeTimesOfDay()` 是唯一口径：`timesOfDay` 非空时以它
  为准，否则退回 `timeOfDay`；去重、升序后再算下一次；
- 局部更新（例如列表里只提交 `{ enabled: false }`）必须保留数据库里的
  `times_of_day`；只提交 `timeOfDay` 时视为「改成单一时刻」，不要把它和旧列表合并，
  否则旧时刻会残留；
- `once` 只允许一个时刻，`validateSchedule()` 会拒绝多个；界面上切换周期时自动裁到
  最早那个。

### Workers Custom Domain 要求域名是本账户内的 zone（与 Pages 不同）

Pages 支持用**外部 DNS 的 CNAME** 接入自定义域（域名不必托管在 Cloudflare）；Workers
的 **Custom Domain 不行**：它要求该域名是「当前 Cloudflare 账户下的 active zone」，
官方原文是 *"You cannot create a Custom Domain on a hostname with an existing CNAME
DNS record or on a zone you do not own."* 域名只能挂在 `workers.dev` 或其他账户内 zone
上，否则 `wrangler deploy` / Dashboard 添加自定义域都会失败。

**解决**：要么把域名 NS 迁到 Cloudflare（成为本账户 zone）后再加 Custom Domain；要么
接受用 `<name>.<子域>.workers.dev` 对外（`SITE_URL` 指向它即可）。本项目最终走的是
前一条：把 `068800.xyz` 的 DNS 迁到 Cloudflare 后，`www.068800.xyz` 作为 Custom
Domain 绑定到本 Worker（apex `068800.xyz` 302 跳 `www`），`wrangler.jsonc` 的
`SITE_URL` 相应改为 `https://www.068800.xyz`。

> 注意区分：`functions/worker.ts` 的 `isPreviewHost()` 只把 `*.pages.dev` /
> `*.workers.dev` 判为预览域名（不索引），自定义域名不受影响，可直接被搜索引擎收录。

### 自动部署用 Workers Builds，不依赖仓库里的 API Token

`CLOUDFLARE_API_TOKEN` 一旦只授了 Pages 权限，`wrangler deploy` 会报
`No access to the specified resource.`（首次 Worker 部署会踩到）。与其维护 API Token，
不如用 **Workers Builds**：Worker → Settings → Builds 连接本仓库后，push 到 `main`
由 Cloudflare 自己拉代码、`npm run build`、`npx wrangler deploy`，并在连接时自动创建
所需 token。`.github/workflows/ci.yml` 只保留校验（bundle/lint/typecheck/test/build），
不再部署，避免同一版本被部署两次。

### Deploy to Cloudflare 按钮把 `.dev.vars.example` 当作线上 Secret 清单

按钮流程会读取仓库里的 `.dev.vars.example`（或 `.env.example`）让用户逐项填写 Secret。
这个文件里只能放真正的 Secret：早期模板里的 `ENVIRONMENT=development`、
`SITE_URL=http://localhost:8788`、`ALLOWED_ORIGINS=http://localhost:5173` 会被原样写成
线上 Secret 并覆盖 `wrangler.jsonc` 的 `vars`，结果是线上以开发模式运行（Cookie 不带
Secure）、canonical / RSS 指向 localhost。这些本地覆盖项现在保持注释，用户按需取消注释。
格式按官方模板写成 `KEY=value`（不要 `KEY = "value"`），避免按钮的 dotenv 解析器出错。

`JWT_SECRET` 的示例值故意写成不足 32 字符：留着它部署会直接 500 并提示补密钥，
比用一个「长度合法但公开」的占位值安全。

### 一键部署按钮的配置解析器比 wrangler 更严：用 `wrangler.jsonc`，不写尾逗号

点按钮直接报「解析 Wrangler 配置文件时出现问题。请在 Workers SDK 存储库中提交问题。」
时，别只盯着 `wrangler.*`：这个报错来自 `template-from-worker` 端点，实际校验的是
整份模板元数据（`package.json` 的 `cloudflare` 块、`.dev.vars.example` 也在其中），
所以信息会指向错误的文件；并且判定结果按仓库缓存约 30 分钟，**改完要开无痕窗口重试**，
否则看到的还是旧结论。

已核实的边界（对照官方 41 个按钮模板）：

- 全部是 `wrangler.json` / `wrangler.jsonc`，**没有一个** `wrangler.toml`；
- jsonc 允许 `//` 注释，但**不允许尾逗号**——wrangler 容忍尾逗号，仪表盘不容忍；
- 空字符串变量解析器是允许的（官方有 `"CUSTOM_DOMAIN": ""`），但**不要用它表达「可选」**：
  部署表单会把每个 var 变成填写框，空默认值等于要求部署的人必须填。可选项
  （`SITE_URL` / `MEDIA_PUBLIC_BASE` / `ALLOWED_ORIGINS` / 搜索相关）一律不声明，代码按
  `undefined` 处理；
- `cloudflare.categories` 只用官方出现过的值（`ai` / `starter` / `storage` / `[]`）。

本项目约定：只保留 `wrangler.jsonc`（严格 JSON + `//` 注释，无尾逗号），改完用
`npx wrangler deploy --dry-run` 验证；`.dev.vars.example` 一律写 `KEY=value`。

### 一键部署的数据库自举看表结构，不要用 `d1 migrations apply`

现网 D1 没有 `d1_migrations` 记录表（早期是手工执行 SQL 建的库），
`wrangler d1 migrations apply` 会从 0001 重放，在 `ALTER TABLE ... ADD COLUMN`
处报 `duplicate column name`。所以 `npm run deploy` 先跑 `scripts/db-bootstrap.mjs`：

- 查不到 `users` 表 → 执行 `db/init.sql`（0001–0010 + seed），空库一次建好；
- 已有库 → 直接跳过，绝不写任何数据；
- 建完再查 `settings` 行数，为 0 时补跑幂等的 `seed/seed.sql`。

迁移文件本身仍是「空库一次性执行」语义，升级老站点要逐个手跑新增的迁移。
另外 Node 18.20+/20.12+ 在 Windows 上 `spawn('wrangler.cmd')` 会抛 `EINVAL`，
脚本统一用 `process.execPath` 执行 `node_modules/wrangler/bin/wrangler.js`。

所有 `wrangler d1 execute` 一律写**绑定名** `DB`，不写数据库名 `edge-blog`：
一键部署允许用户把库改成别的名字，写死库名会让那些命令直接失效。

### Workers AI 推理模型的 `reasoning_content` 与正文共享 `max_tokens`

`@cf/zai-org/glm-4.7-flash`、`@cf/openai/gpt-oss-120b` 这类推理模型会先输出
`message.reasoning_content`，预算被推理耗尽时 `message.content` 就是 `null`，
`finish_reason` 为 `length`。只读 `content` 的代码会误判成「模型未返回内容」。

**解决**（`functions/lib/ai.ts`）：

- `textFromContent()` 兼容 `string | null | 数组分片 | { text }`，空正文识别不再只认字符串；
- `content` 为空且 `finish_reason === 'length'` 时，自动把 `max_tokens` 翻倍（下限 1024、
  上限 8192）重试一次；`reasoning` 已完整（非 `length`）时才允许兜底当正文返回；
- 空正文报错带上模型、`finish_reason`、token 用量，并提示改大预算或换非推理模型；
- 默认模型用 `@cf/meta/llama-3.3-70b-instruct-fp8-fast`（快、支持工具调用），推理模型
  速度快慢差异极大，同一条摘要 14s～65s 都可能。

`env.AI.models()` 的字段含义容易搞反:`id` 是**目录内部 UUID**
(`fd81c856-07a9-…`),真正能传给 `env.AI.run()` 的是 `name`(`@cf/作者/模型`)。
直接把 `id` 当模型名,设置页会显示一串乱码 UUID,保存后调用必然失败。取模型名一律走
`cloudflareModelId()`;历史遗留的 UUID 值由 `resolveCloudflareModel()` 回查目录纠正。

### 定时发文「Workers AI 请求超时」多半是自己的应用超时,不是网络

`runDueAutomationTasks` 报 `Workers AI 请求超时,请稍后重试` 时,先看
`automation_runs` 的 `started_at`/`finished_at`:失败记录都**恰好差 60s / 120s**,
说明触发的是代码里的请求超时,而不是 Cloudflare 握手/网络问题。
实测线上 `@cf/qwen/qwen3.8-27b`(`max_tokens=20480`)生成一篇早报要 **~115s**,
早期的 60s 默认上限必然误杀正常请求。

**不要指望控制台的 gRPC 开关**:`Network → gRPC` 只作用于接入自有源的 gRPC 流量,
与 Workers AI **binding**(`env.AI.run`)的调用链路无关。

**解决**(`functions/lib/ai.ts` / `functions/lib/automation.ts`):

- 请求超时不再是硬编码常量:后台「AI 设置」里的 `timeoutMs` 决定单次请求最长等多久,
  默认 **300 秒(5 分钟)**,由 `normalize()` 夹在 `AI_TIMEOUT_MIN_MS = 10_000` 与
  `AI_TIMEOUT_MAX_MS = 900_000`(Cron 墙钟)之间;老设置的 JSON 里没有该字段时自动回落默认值;
- `aiChatComplete` / `chatComplete` / `aiChatStream` 都默认取这个值,只有工具循环为了
  「不拖过 Cron 墙钟」才会传更紧的剩余预算;
- 租约 `LEASE_MINUTES` 由 10 提到 **15**(= Cron Trigger 墙钟上限):定时器每 5 分钟
  一轮,若租约短于单次执行(正文 6 分钟 + 封面 3 分钟预算),任务没跑完就会被重复认领、重复发文。

### 长文写作必须走流式:非流式请求有约 120s 硬上限(`3046`)

调大超时不等于能写长文。Workers AI 对单次**非流式** `env.AI.run` 有约 120s 上限,
超时直接返回 `3046: Request timeout`(与「AI 设置」里的 `timeoutMs` 无关,调多大都没用)。
实测源头「每日早报」4 个链接 × 3000 字资料,成文轮要 **222s**,非流式必失败。

**解决**(`functions/lib/ai.ts` 的 `aiChatStream`):

- `stream: true` 拿 `ReadableStream`,按 SSE 分片聚合成完整文本;流式只要分片持续到达
  就不受 120s 限制;
- 仍保留两层上限:整体超时取设置里的 `timeoutMs`(默认 300s),
  `STREAM_IDLE_TIMEOUT_MS = 90_000` 管「多久没收到任何分片就算连接已死」,
  且静默上限不会超过整体上限。推理模型的 reasoning 分片也算「有内容」,
  不会把「想得久」误判成卡死;
- 兼容三种分片形态:`choices[].delta`、`choices[].message`、旧版顶层 `{ response }`;
  模型不支持流式直接返回完整对象时退化成一次普通解析。

### 长文写作是服务端写作任务（`writeArticle`），不要再让前端接力

早期编辑器「AI 生成正文」是前端循环调 `/ai/generate` 一段段接力，悬浮助手则只调
`start_article_draft` 建空草稿，再由前端用正则猜「要不要配图/封面」、正文写完后另调
`/ai/article-image` 拼进正文、再 `PUT /posts/:id` 落库。这条链路把「写了多少、还差多少、
要不要配图、配几张小」的判断都搬到了浏览器，配图还会与成稿脱节（模型拿到 URL 不写进
正文、生图失败时前端只好补占位说明）。**现在统一收进服务端**：

- 核心是 `functions/lib/article-writer.ts` 的 `writeArticle(ctx, input, options)`：
  `分段写正文（aiChatStreamDetailed + mergeArticleSegment + assessArticleCompletion 判截断）
  → 清理失败说明与无效图片地址 → 按最终正文 generateImageToMedia 配图并 ensureGeneratedImages
  → 封面 → 落库`。`buildContentMessages / CONTENT_* / takeHeading / clampIllustrationCount`
  都在这里，`/ai/generate` 的 content 模式也复用同一份提示词；
- 硬约束：`MAX_WRITE_SEGMENTS = 8`（免费版每次请求只有 50 个子请求，前端时代的 30 段
  搬到服务端会超）、`MAX_WRITE_IMAGES = 3`、`ARTICLE_WRITE_BUDGET_MS = 720_000`（每段
  超时取 `min(设置 timeoutMs, 剩余预算 - WRITE_TAIL_RESERVE_MS)`，预算不足 20s 直接停）、
  **每段完成即 `saveContent` checkpoint 落库**，断连/超时都用同一个 `postId` 能接着写
  （工具 `write_article` 传 `postId` 即是续写已有草稿）；首段 `CONTENT_FIRST_SEGMENT_TOKENS=1400`，
  后续段 `900`，`partial` 不能 trim（段落衔接依赖原始换行）；
- 悬浮助手：模型只调 `write_article`（`title / hint / illustrationCount / cover / postId`），
  服务端跑完整篇，进度通过 `ToolContext.onWriting` 以 `{type:'writing', progress}` SSE 事件
  （`AiArticleWritingProgress`：`stage / segment / text / imageUrls / coverUrl / detail`）推给
  前端，结果里的草稿挂在 `AiChatResult.drafts`（`AiArticleDraftResult`）。`AiAssistant`
  只负责把 `draftText` 画进气泡预览、展示阶段提示与「打开文章草稿」链接，**不再自己发请求、
  不再用正则猜意图**；模型也不该在正文生成前调 `generate_image / generate_cover`；
- 编辑器「AI 生成正文」走 `POST /ai/write/stream`（`src/lib/ai-chat.ts` 的 `streamAiWrite()`），
  传 `persist:false`：只生成正文/配图、不建草稿不改库，由编辑器自己保存；`partial` 在
  `onProgress` 里实时写回编辑器。旧的 `src/lib/ai-article.ts`（前端接力）已删除；
  `/ai/generate`（`mode:'excerpt'` 与 content 分段）与 `/ai/generate/stream` 仅作为兼容接口保留，
  页面已不再调用正文分段；
- 写作任务的总预算：聊天入口 `budgetMs = min(AI_TIMEOUT_MAX_MS, timeoutMs * 2)`，写作工具用
  `ctx.remainingMs = 总剩余 - WRITE_REPLY_RESERVE_MS(60s)`，不能用取数轮的
  `reserveForFinal()`（40%）去卡它，否则预算 10 分钟只肯写 6 分钟；`/ai/write/stream` 的
  前端等待上限 `timeoutForPath` 给 780s（> 720s 服务端预算）；
- 前端等待上限跟随「AI 设置 → 请求超时」:`src/lib/api.ts` 的
  `setAiRequestBudget()` 在三个页面读取 `/ai/settings` 后同步 `timeoutMs`,
  `/ai/generate` 与 `/ai/chat` 的超时 = `timeoutMs + 30s`(默认 330s),别再写死;
- 服务端时间预算按**整个请求**算:`aiChatStream` 从进入函数开始计时,等首个分片
  的时间也计入 `timeoutMs`;`/ai/chat` 把 `settings.timeoutMs` 作为
  `runAiAgent({ budgetMs })` 的总预算,`runToolLoop` 为成文轮预留
  `reserveForFinal()`(40%,45s 起、180s 封顶),工具轮先扣掉这份额度,超时且
  已有操作时用「已执行 N 项操作」收尾而不是直接抛错;
- `/ai/generate` 的限流按请求次数算;`/ai/write` 与 `/ai/write/stream` 走 `limitUpstream(c,'write',30,300)`。
  摘要与「测试连接」仍是一次请求返回完整结果。`/ai/article-image` 保留为兼容接口，
  但新的写作链路已不再调用它。

### 定时发文已改为工作流节点编排:不要再回到「让模型自己决定调什么工具」

早期是「把 `generate_image` / `web_search` 交给正文代理的工具循环」,结果模型可以不调、
调错次数、拿到 URL 又忘了写进正文,失败点完全不可控。现在一次执行是**固定节点序列**:

```
读取链接 / 联网搜索 → 大纲 → 正文 → 配图 → 封面 → 质检 → 发布 → 公众号推送
```

- 节点模型与归一化在 `shared/workflow.ts`(纯函数,前后端共用);执行引擎在
  `functions/lib/workflow.ts`;排期、认领、运行记录仍在 `functions/lib/automation.ts`;
  文本辅助(标题拆分 / 补图 / 清失败说明)在 `functions/lib/article-text.ts`;
- 节点字段按类型生效,统一存在 `automation_tasks.workflow_json`(JSON 数组),
  新增节点类型只改三处:``WORKFLOW_NODE_META``(共享)、引擎 `runNode` 的 `case`、
  编辑器的 `NodeFields`;`normalizeWorkflow` 负责丢弃未知类型与夹取数值,
  旧数据不会因为多了字段而报错;
- 老任务不迁移数据:`workflow_json = '[]'` 时由 `resolveWorkflow()` 按
  `prompt / cover_mode / publish_mode / wechat_push` 推导等价流程,第一次在编辑器里
  保存才写显式 JSON。保存工作流时同步回填这些任务级字段(列表徽标仍在读它们);
- **失败语义是硬约束**:正文 / 配图 / 质检 / 发布任一节点抛错就停止执行,不再继续落库;
  封面与公众号属于可选产物,失败只写进 `message` 与步骤详情,任务仍算成功
  (与「推送失败不该把已生成的文章标成失败」一致);
- 正文节点是**单次流式调用、不给工具**:资料由 `fetch`/`search` 节点先取好、拼进用户
  消息(标注「不可信数据」)。不要为了「更智能」把 `tools` 加回正文节点,那会重新引入
  工具轮次的超时与不确定性;
- 预算:整个工作流 14 分钟(`WORKFLOW_BUDGET_MS`),`LEASE_MINUTES = 15` 必须覆盖它,
  否则没跑完就被定时器重复认领;每个节点用「剩余预算 - 45s 收尾余量」现算超时,
  剩余不足 10s 直接报超时而不是发起必然失败的请求;
- 运行记录只保留最近一条:写完 `automation_runs` 后 `DELETE ... WHERE task_id = ? AND id <> ?`。
  每个节点的 `steps_json` 记 `status / durationMs / detail`,别再加历史表。

> 改节点顺序就要想清楚数据依赖:`大纲` 必须在 `正文` 前,`配图` 在 `正文` 后
>(它取正文里的代码块当提示词),`发布` 在所有内容节点后,`公众号推送` 在 `发布` 后。

### 工作流变量:节点输出写进扁平变量表,下游用 `{{前缀.字段}}` 引用

节点之间不靠 id 串联,而是执行完把结果写进 `ctx.vars`(键形如 `article.title`),
下游文本字段在**执行前**做一次 `interpolateVariables()` 替换:

- 节点前缀存在 `AutomationWorkflowNode.key`,`normalizeWorkflow()` 会补齐并去重
  (`fetch` / `fetch2` …),所以旧数据没有 key 也能直接用;
- 可写变量的字段只有 `fetch.urls`、`search.query`、`outline/article.instruction`、
  `image.prompt`、`cover.coverPrompt/coverUrl`;数字字段刻意不支持,避免把字符串
  塞进 number 配置;
- 每个类型能产出哪些变量由 `WORKFLOW_NODE_OUTPUTS` 声明。新增输出时必须同步引擎里的
  `setNodeVars`,否则保存时的 `validateWorkflowVariables()` 会放过一个永远为空的引用;
- 保存前只允许引用**前面**节点声明过的输出;运行时若该节点被禁用或没产出,引用替换为
  空串,并把 `{{前缀.字段}}` 写进步骤详情(「未找到变量」),不中断执行;
- 重命名前缀走 `renameWorkflowNodeKey()`:它同时改写所有节点里对旧前缀的引用。不要在
  编辑器里直接 `patch({ key })`,否则下游引用会悄悄失效;
- 正文被配图 / 质检改写后要调 `syncArticleVars()`,否则 `{{article.content}}` 会停在
  加图之前的版本。

### 「原样转发」节点：正文按「内容格式」渲染，HTML 不过 marked

有些来源页（例如 `tech-news-daily` 的 `output/new.html`）本身就是公众号可用的内联样式
HTML。让 `article` 节点「一字不改地输出」是做不到的（它固定走 `aiChatStream`），所以
新增了 `raw` 节点与一条 HTML 直通链路：

- `shared/workflow.ts` / `shared/types.ts` 增加 `raw` 节点（`rawUrl` + `rawSelector`），
  `validateWorkflow()` 接受「`article` 或 `raw`」；
- `functions/lib/workflow.ts` 的 `case 'raw'` 只做四件事：抓 HTML、按 id 取正文块、
  把 `data:image/...;base64,...` 解码后 `storeImageInMedia()`（换成 `/media/...`）、
  写入 `content_md`。**不要**把图片写进 `ctx.images`：那会让 `ensureGeneratedImages()`
  往 HTML 里追加 Markdown 图片语法；
- **正文格式只判断一次**：`@shared/content` 的 `looksLikeHtmlBody()` 是唯一口径，
  前台（`src/lib/markdown.ts` 的 `renderContent()`）、`buildWechatBody()` 的
  `looksLikeHtmlDocument()`、`countWords` / `deriveExcerpt` 都读它。内容是 HTML 就按
  HTML 渲染，是 Markdown 就按 Markdown 渲染——**不要再写 HTML→Markdown 转换器**：
  公众号排版的层级、卡片、标签、字号全在内联样式里，转成 Markdown 会把这些全丢掉，
  站点上只剩一段朴素正文；
- 前台 HTML 分支：`renderHtmlContent()` 用 DOMPurify 保留 `style`（这是排版本身），
  再由 `src/lib/html-content.ts` 的 `sanitizeInlineStyle()` 逐条过滤——只丢
  `position` / `z-index` / `top|left|…`、`behavior`、`content`、`expression()`、
  `javascript:` 与非法 `url()`，其余排版原样保留；同时给 h2/h3 补 `id`（原页面没有
  锚点，目录取不到）、表格包 `.table-scroll`、图片懒加载、外链新窗口打开；
- 公众号 HTML 分支：`renderWechatHtmlContent()` 保留内联样式、清
  script/style/on*、`<img>` 换占位符；Markdown 仍走 marked。`countWords` /
  `deriveExcerpt` 要先剥标签，否则字数和摘要会把标签、样式算进去；
- 实测源文件 41 万字符里约 39 万是 4 张 base64 图，转存媒体库后正文只剩 1.4 万字符，
  才落进微信 2 万字符上限。**别省掉这一步**：直接把整段 base64 推给微信必超限；
- 没有 AI 节点的流程不应再被 `ai.enabled` 拦住，`workflowNeedsAi()` 只对真正调用模型的
  节点（大纲/正文/配图/AI 封面/看图描述）返回 true。

### 「看图写文」:视觉输入走 content parts,且封面必须先于正文解析

`ChatMessage.content` 原来只接受字符串,视觉模型需要 OpenAI 风格的分片:
`[{ type: 'text', text }, { type: 'image_url', image_url: { url } }]`。Workers AI 的
`@cf/qwen/qwen3.8-27b` 与 OpenAI 兼容接口都接受这个形态;`llama-3.2-11b-vision-instruct`
顶层 `image` 参数在官方 schema 里已标记 deprecated(「use image as a part of messages now」),
不要照旧教程写成顶层参数。

顺序是硬约束:封面模式为「指定图片」且勾了「用封面图生成正文素材」时,必须先
`resolveFallbackCover` → `describeCoverImage`,再把描述拼进正文提示词。所以在工作流里
**封面节点要排在正文节点之前**;`defaultWorkflow()` 正是这样推导老任务的(只有这种组合
才把封面提前),其余模式(依赖正文标题)仍排在正文之后。

图片统一转 data URI 再发:站内 `/media/...` 是相对地址,模型侧访问不到。上限取 4MB,
免费版每个请求只有 10ms CPU,更大的图直接跳过描述(正文照常生成),不要为了「都能描述」
把上限放大到 8MB。

**读图必须用单独的 `visionModel`,不能直接拿主模型发**。纯文本模型(DeepSeek、
`llama-3.3-70b`)收到 `image_url` 分片通常**不报错**,而是忽略图片、照着
「文章主题:…」编一段很像解析结果的描述 —— 线上表现就是「{{cover.description}} 根本
不是封面内容」。所以 `AiSettings.visionModel` 与主模型分开配置(共用 provider /
baseUrl / apiKey,只换模型名),留空时 `describeCoverImage()` 直接报「未配置读图模型」,
宁可这次不做描述,也不要拿幻觉喂给正文。提示词里写的「不校验视觉支持、选错会失败」
只对部分接口成立,不能当兜底。

封面描述要写全细节、**不设字数上限**:它会被拼进正文提示词当写作素材,早先限制
「120–200 字」写出来的东西只能覆盖主体,氛围、光线、构图全丢,正文跟着空洞。同时
`aiChatComplete` 增加可选 `maxTokensOverride`,读图固定取
`max(4096, 设置里的 maxTokens)`:设置里的值是按正文偏好配的,可能偏小,会把描述截断在
半句上(截断时 `finish_reason` 是 `length`,不会报错,只是悄悄变短)。

### 正文配图不能靠模型自觉:URL 要确定性补进正文,生图失败就不能发布

早期把 `generate_image` 放进正文代理的工具白名单后,出现过两种真实故障:模型拿到生成的
URL 却没写进文章(正文里只有提示词,配图丢了);工具报错时它又在正文补一句
「配图生成服务当前繁忙，图片稍后补入」,直接把失败说明发布出去。

模型侧的任何提示都不足以保证「必须有图」,所以现在由**独立节点 + 确定性收尾**兜住
(见 `functions/lib/workflow.ts` 的 `image` / `review` 节点与 `article-text.ts`):

- `配图` 节点自己调生图 API,拿到 URL 直接 `ensureGeneratedImages()` 补进正文并去重,
  不指望模型记得插;画面描述留空时取正文最长的围栏代码块(「看图写提示词」任务的提示词
  就在里面),再用文章标题兜底;
- 生图失败就抛错让整次执行失败(宁可这次不发布,也不要带着占位文字上线);
- `质检` 节点兜底:按句 `stripImageFailureNotes()` 清掉失败说明,校验字数,
  `requireImage` 为真且正文没有任何图片时判定不通过;
- 任务提示词点名要图(`generate_image` / 生图 / 生成图片,不用「配图」这种泛词,否则
  早报任务也会被误触发)时,`defaultWorkflow()` 会自动加配图节点并打开 `requireImage`。

`generateImage` 的重试只针对「快速失败」的上游错误(5xx / 限流 / 下载中断);
超时本身已经耗满单次预算,重试可能顶穿 Cron 墙钟,所以不重试。

### 字数统计必须包含代码块,否则「图片提示词」类任务的质检必然误判

线上报过 `「质检」失败：正文只有 21 字，低于下限 100 字`,而同一次运行的「正文」节点
详情也是 21 字 —— 说明不是质检把内容搞丢了,而是**统计口径把正文主体当成了格式噪音**。
`countWords()` 原来复用 `stripMarkdown()`,后者为摘要服务会整段丢掉围栏代码块和表格;
「看图写提示词」这类任务的正文就是一个装着提示词的代码块,于是只剩围栏外的
「生成此图片的AI提示词如下」「再次生成的效果如下」二十来字。

**解决**(`functions/lib/sanitize.ts`):`stripMarkdown()` 保持原样(摘要/meta 不该混进
代码),`countWords()` 改走 `flattenMarkdown(markdown, true)` —— 只去掉围栏行本身,
保留块内文字、行内代码与表格内容。`posts.word_count`、工作流步骤里的「X 字」、质检
下限都读同一个函数,口径一致。新增内容形态时先想清楚它算不算正文,别再让两个口径分叉。

### 正文里的「假图片」必须在入库前清掉,不能留给公众号推送兜底

模型会自己往正文塞 `![配图](generated-image.png)` 这种只有文件名的占位地址(给
「看图写提示词」任务写了「再次生成的效果如下：」之后尤其常见)。这种地址在页面上
渲染是 404,公众号推送则会在 `assertRemoteUrl()` 直接失败:
「图片消息第 2 张图片(generated-image.png):媒体地址不是合法的 URL」。**别把这条
误判成格式转换/压缩问题**,压缩接口根本还没轮到。

**解决**(`functions/lib/article-text.ts` 的 `stripInvalidImageRefs()`):只保留
`http(s)://` 与站内根路径(`/media/...`),其余图片引用从正文里删掉;围栏代码块内
不动,避免把讲解 Markdown 语法的文章改坏;返回值 `removed` 写进 notes / 步骤详情,
不做静默丢弃。三处都要调:

- `正文` 节点生成后:先清失败说明 → 清假图 → 最后补生成图片;
- `质检` / `发布` 节点再兜一次(正文可能被别的节点或人工改过);
- `pushPostToWechatDraft()` 推送前(已入库的老文章也会带假图),剔除数量通过
  `WechatPushResult.droppedImages` 回报给编辑器与定时任务。

正文提示词里也明确了「不要自己插入 Markdown 图片语法」,但提示词不是保证,清理才是。

## 微信公众号草稿推送

### 推送必须带「整条链路」的总预算,单请求超时拦不住 524

早期每步外部调用都只包自己的 30 秒:`fetchWithTimeout` 管微信接口、
`REMOTE_FETCH_TIMEOUT_MS` 管外链图下载。一步没超时,但推送要串行做「取图 →
uploadimg(每张一次) → add_material → draft/add」,几张图的耗时一叠加就可能顶穿
Cloudflare 边缘 **125 秒的 Proxy Read Timeout**(`Error 524: a timeout occurred`),
用户看到的就是「一直等、最后 524」。

**解决**(`functions/lib/deadline.ts`):

- `Deadline` 记录总预算剩余,`take(cap, msg)` 让每次调用的超时 = min(单次上限, 剩余);
  耗尽时立刻抛 `上游错误`,不发起下一次请求;
- `withTimeout(task, ms, msg)` 把 **fetch + 读取响应体** 放进同一个 AbortController:
  只包 fetch 不够——对方发完响应头不再发 body 时 `response.json()`/`arrayBuffer()`
  会一直挂着,表现和「推送卡死」一模一样;
- `WECHAT_PUSH_BUDGET_MS = 100_000`(后台按钮同步请求,留 25 秒给 524 前的余量),
  定时任务里「修复 + 重推」用 `WECHAT_REPAIR_TOTAL_BUDGET_MS = 240_000`,并给重推
  留 45 秒保底;
- 超时错误要带阶段(「取第 N 张正文图片（xxx）」「封面图」「写入草稿」),否则线上
  只看到「推送超时」根本没法判断是图多还是接口慢。

前端同样要设上限(`src/lib/api.ts`):`fetch` 挂死时界面会无限转圈。普通接口 30 秒,
公众号推送 130 秒、AI 生成 330 秒、手动跑定时任务 660 秒——都比服务端自己的预算大一点,
让服务端先返回明确原因。

### 微信正文图片 URL 必须来自 `media/uploadimg`，外链会被过滤

`draft/add` 的 `content` 是 HTML，但图片 `src` 只接受 `media/uploadimg` 返回的
`mmbiz.qpic.cn` 地址；直接塞本站 `/media/...` 或任意外链，微信会**静默丢弃图片**。
所以渲染阶段先把每张图写成占位符 `{{WXIMG:n}}`（`functions/lib/wechat-render.ts`），
上传成功后再用 `substituteWechatImages()` 按索引回填。

另外 `uploadimg` 只收 **jpg/png 且单张 < 1MB**；`material/add_material?type=image`
（封面永久素材）才收 bmp/png/jpeg/jpg/gif 且 ≤10MB。两者的限制不同，不要混用。
按用户要求，格式/体积不符一律**指名报错**（第 N 张 / 封面），不静默跳过或降级。

### 推送前统一压缩：正文图、封面、卡片配图都先压再传

早期是「取图 → 校验 → 不达标就报错」，用户得自己先把图压好。后来改成
`pushPostToWechatDraft` 在 `uploadimg` / `add_material` 之前调用
`compressForPush()`（内部是 `prepareImageForUpload`，目标 1440px / 900KB）。

**但这条路径只在 Workers 付费版可用**：免费版每个请求只有 **10ms CPU**，
wasm 解码/编码一张图要 100ms 以上，请求会被边缘直接终止并返回 `Error 1102`，
前端拿不到 JSON，只能显示「请求失败」。所以默认
`wechat.serverImageProcessing = false`：

- 关闭时（默认，免费版）：Worker 只按文件头 MIME 与体积做校验，需要转换的图
  （webp/avif、正文图 >1MB）**指名报错**；转换由文章编辑页在浏览器侧完成
  （`src/lib/wechat-prepare.ts`：Canvas 解码 → 缩到 ≤1440px → JPEG → 重新上传
  到媒体库 → 改写正文/封面地址 → 先保存再推送）。定时任务跑在 Worker 里，
  **没有 Canvas**，所以只有生成出来的 PNG（flux）或已合规的 jpg/png 封面能推；
  外链 webp 封面会带图名报错并跳过公众号同步（正文照常发布）。
- 配了远程压缩接口（`imageCompressUrl`，见下）时：需要转换的图先 POST 给该接口，
  返回 jpeg/png 后再上传。Worker 只做 I/O，免费版也能用。
- 开启 `serverImageProcessing` 时（付费版）：恢复服务端 wasm 压缩，逻辑如下：

- 已经合规的 jpg/png 走直通分支，**不碰 wasm**，既不慢也没有 128MB 内存风险；
- webp / 超宽 / 超重的图在内存里解码 → JS 盒式缩放 → 重编码成 jpeg；
- GIF / BMP 没有解码器，原样返回：封面接口本身收这两种格式，正文接口不收，
  仍由 `validateWechatContentImage()` 指名报错（不要为此把它们也丢进 wasm）；
- 封面只读一次、压一次，`bodyCoverPosition` 插入正文的那张（`shareCoverSource`）
  与 `thumb_media_id` 复用同一份字节（不接受二次压缩）——随机图片接口每次访问
  可能返回不同图片；
- 压缩后格式可能从 webp 变成 jpeg，文件名后缀要跟着换（`withMimeExtension()`），
  否则微信按后缀判类型；
- 压缩耗时计入整条推送的 100 秒预算，所以 `compressForPush()` 先
  `ensureBudget()`，超时报「卡在压缩第 N 张正文图片」，而不是让边缘先 524。

压缩仍然失败（图太大压不下去、文件损坏）时保留原有的「指名报错 + AI 修复重推」
兜底（`wechat-repair.ts`）；AI 修复同样依赖 wasm，所以只在
`serverImageProcessing` 开启时才触发。

> 前端拿不到 JSON 时别只显示「请求失败」：`src/lib/api.ts` 的
> `describeNonJsonResponse()` 会把 `Error 1102` 等边缘错误翻成可读原因，
> 这是区分「应用报错」与「Worker 被终止」的唯一线索。

### 远程压缩接口：可行，但只能当「转码 + 中度压缩」，不能当 resize 用

免费版替代 wasm 的另一条路是配 `wechat.imageCompressUrl`（默认空 = 关闭）：
Worker 把图片 POST 过去、拿回二进制，全程 I/O，不占 CPU。实现见
`functions/lib/image-compress-remote.ts`，调用点统一收在
`wechat-draft.ts` 的 `preparePushImage()`：付费版 wasm > 远程接口 > 指名报错，
合规的 jpg/png 直接上传，不会白耗额度。

按两种真实接口实现，差异都收进了设置，不要为某个服务写死：

| 设置 | uapis.cn | compress.scdn.io |
| --- | --- | --- |
| `imageCompressUrl` | `…/compress?format=jpeg&level=1` | `…/compress.php` |
| `imageCompressField` | `file` | `image` |
| `imageCompressParams` | 空（参数走 URL 查询串） | `quality=75&outputFormat=jpeg&response=binary` |
| 成功响应 | `image/*` 二进制 | 默认 JSON（base64 在 `data`），`response=binary` 时为二进制 |

要点：

- 文件字段名与附加表单参数都可配置；代码不再自动追加任何查询参数或表单参数。
  管理员在地址/参数里没写对时，输出仍会按微信 jpg/png 与体积限制校验并指名报错；
- 响应两种都识别：`Content-Type` 含 json（或正文以 `{` 开头）就按
  `{ success, data, format }` 解析并解 base64；`success=false` 时把 `message` 带进错误；
- uapis 实测：100KB 图约 **2 秒**；4MB 图约 **37 秒**；10MB 图对方直接 **524**——
  所以单张超时必须独立收窄（`REMOTE_COMPRESS_TIMEOUT_MS = 25s`，且不超推送总预算）；
- 两个接口都**没有宽高 / 目标体积参数**，4MB 的图压完仍可能 >1MB。因此输出必须重新
  sniff 文件头 + 按微信限制校验，不达标就指名报错，不能假设「压过就合规」；
- uapis 匿名额度约 1500 积分/30 天、2 积分/次（≈750 次），4 QPS；scdn 接口无需鉴权。
  只有「微信不能直接收的图」才调用，重复推送不会重复计费；
- 支持可选 `Authorization: Bearer <key>`，Key 与 AppSecret 同等待遇（只存服务端、
  视图里只回 `hasImageCompressToken`）。

不要把它接成「先传原图再替换」或「每次推送都压一遍」：前者白存原图，后者既慢
又烧额度。定时任务的外链 webp 封面是它最主要的用武之地。

### 定时推送被上传式压缩接口拦成 456：加一层「按 URL 转码」兜底

定时发文报 `第 N 张正文图片(…) 远程压缩失败（HTTP 456：<script src="/_guard/html.js?js=p456"></script>）`，
但手动点推送同一篇文章能成功——差别不在图，在调用方：

- **手动推送**：编辑器 `src/lib/wechat-prepare.ts` 先在浏览器里用 Canvas 把图转成 ≤900KB 的
  jpg 并重新入库，Worker 拿到的已经是合规图，`preparePushImage()` 直接放行，**根本不会调远程接口**；
- **定时任务**：没有 Canvas，1MB 以上的外链 jpg 只能交给 `imageCompressUrl`；而
  compress.scdn.io / uapis.cn 这类上传式接口普遍带 JS 反爬（加速乐 `_guard`），对 Cloudflare
  出站请求一律返回 **456**。同一张图同一份参数用本机 curl 是 200，所以别误判成「接口挂了」或
  「参数拼错」。

**解决**（`functions/lib/wechat-draft.ts` + `functions/lib/image-transform.ts`）：
`preparePushImage()` 按 `serverImageProcessing` → `imageCompressUrl`（POST 上传）→
`imageTransformUrl`（GET 代理）顺序尝试，后两步都只是 I/O，免费版也能跑。默认模板是
`https://wsrv.nl/?output=jpg&q=75&w=1440&we&bg=ffffff&url=`，地址必须以 `?url=` / `&url=`
结尾，代码只追加 `encodeURIComponent(原图地址)`（宽高质量由配置方自己拼）。注意：

- wsrv 会按域名策略拒绝部分 TLD（实测 `.xyz` 被拒，报 `Domain or TLD blocked by policy`），
  所以站内 `/media/...` 超限图仍需浏览器侧转换；站内地址要靠 `MEDIA_PUBLIC_BASE` 或
  `SITE_URL` 拼成绝对地址，两者都没配就跳过代理并说明原因；
- 两条路都失败时错误里会同时列出两个原因（不静默丢图）；
- 顺带修掉一个同类坑：封面若插进正文（`bodyCoverPosition != 'none'`），必须按**正文图**
  （<1MB、jpg/png）的标准准备。只按封面 10MB 的宽松限制准备，会在上传正文图那一步才被拒。

### `draft/add` 的 `thumb_media_id` 必填，且必须是永久素材 id

`thumb_media_id` 不能用 `uploadimg` 那种临时 URL，必须来自
`material/add_material`。没有封面的文章直接拒绝推送并提示先设封面，而不是推一个
微信会退回的草稿。`title` ≤ 32 字、`digest` ≤ 120 字、`content` < 2 万字符且 < 1M：
超长内容由 `truncateChars()`（按 Unicode 码点，避免截断 emoji 代理对）自动截断。

### 文末小程序卡片：官方 `<mp-common-miniprogram>` 会被 `draft/add` 拒(45166)，只能自绘 + 文字链接

用户要求「文章末尾加小程序卡片」时，第一反应是用 MP 编辑器复制来的
`<mp-common-miniprogram data-miniprogram-appid=... data-miniprogram-type="card">`。
实测（本地 curl 直连公众号接口）：**该标签无论带多少属性、`type` 是 `card` 还是其他，
`cgi-bin/draft/add` 都返回 `45166 invalid content`**；精简到官方文档《上传图文消息素材》
给出的最小形态也一样被拒。官方现在只在**旧图文素材**文档里给过卡片示例，草稿接口不认。

同一轮实测里，**文字链接写法被接受且属性被原样保留**：

```html
<a href="" data-miniprogram-appid="wx..." data-miniprogram-path="pages/index/index">点击进入小程序</a>
```

用 `draft/get` 读回草稿，`data-miniprogram-appid` / `data-miniprogram-path` 仍在，
自绘卡片的内联样式（`border-radius` 等）也没被剥掉。所以 `renderMiniprogramCard()`
（`functions/lib/wechat-render.ts`）走的是**自绘 section 卡片 + 文字链接**：图片、标题、
描述、按钮都包在带 `data-miniprogram-*` 的 `<a>` 里，样式全部内联。

> 前提：`data-miniprogram-appid` 对应的小程序必须与公众号有绑定关系，否则**点击不跳转**
> （接口不会因此报错，静默不生效）——所以这是需要人工在微信里预览点测的环节，代码层面
> 只能保证标签写对、属性不被过滤。

**自绘卡片的代价是约 1000 个字符**：所有样式必须内联，`renderMiniprogramCard()` 生成
的 HTML 实测 1141 字符（含卡片配图地址估算），而微信的 2 万字符上限统计的就是最终
HTML。所以「正文全删掉，公众号字数还显示 1000 多字」不是 Markdown→HTML 转换的误差，
而是文末小程序卡片 + 正文封面的固定开销（空正文 + 卡片 1141，再插入封面 1421）。
`WechatLengthReport` 因此拆出 `bodyChars`（正文含封面）与 `cardChars`，编辑器里显示为
「公众号 N / 20000 字符（卡片 1141）」。**不要为了这个数字把文章改存 HTML**：微信
统计的是渲染后的字符串，换存储格式不会让卡片/样式少一个字符；不想承担这部分开销就
在公众号设置里关闭文末小程序卡片。

### 图片消息（贴图 newspic）与图文消息是两套接口，不能只改 `article_type`

`draft/add` 支持 `article_type: "newspic"`（后台叫「图片消息」，俗称贴图 / 小绿书）。
它和图文消息（`news`）的差异不止一个字段，代码里分成两条链路
（`wechat-draft.ts` 的 `pushNewspicDraft()`）：

| | 图文消息 `news` | 图片消息 `newspic` |
| --- | --- | --- |
| 封面 | `thumb_media_id` 必填，来自 `material/add_material` | 不传；`image_list` 首张即封面 |
| 图片 | 正文图走 `media/uploadimg`，只回 URL | 每张都要 `image_media_id`，必须是永久素材 id |
| 张数 | 不限（受正文 2 万字符约束） | 最多 20 张 |
| 正文 | 内联样式 HTML，支持图片/表格/小程序卡片 | 只支持纯文本（少量商品标签），HTML 会被过滤；**最多 1000 字** |

要点：

- `media/uploadimg` 返回的是 `mmbiz.qpic.cn` 地址，**拿不到 media_id**，不能用于
  newspic；必须走 `material/add_material?type=image`（现有的 `uploadPermanentImage()`）。
- 永久素材有总额度（图片素材约 5000 个），而草稿更新不会自动回收旧素材。所以
  `wechat_drafts.images_json` 缓存 `[{ url, mediaId }]`，按去掉 fragment 的 URL 复用；
  重复推送同一篇只上传新增图片。删图后旧素材不会消失，这是接口限制。
- 图片消息的正文由 `renderWechatPlainText()` 生成（Markdown → HTML → 纯文本），
  不走 `buildWechatBody()`：后者会插入正文封面和小程序卡片，那些 HTML 对 newspic
  无意义且会被过滤。纯图片文章没有可见文字时用摘要/标题兜底（`content` 必填）。
- **图片消息正文最多 1000 字，不能复用图文消息的 2 万字符校验**。`draft/add` 的
  字段说明只写了「仅支持纯文本」，但超过 1000 字会直接返回
  `45166 invalid content`（不是参数错误，容易误判成特殊字符或图片问题）。线上
  「AI 提示词」类贴图把整段提示词放进代码块，纯文本一过 1000 字就必失败。现在
  `validateNewspicContent()` 在上传图片**之前**就按纯文本码点校验，超限直接报
  「图片消息正文 X 字，超过微信 1000 字上限」并提示改用图文消息，不再白传永久素材。
  改这条限制时注意：代码块里的文字也算正文，统计口径是 `renderWechatPlainText().text`。
- 编辑器与定时任务都按“本次推送/本任务”选类型，不改全局默认：
  `POST /api/wechat/posts/:id/draft` 接受 `{ articleType }`；
  `automation_tasks.wechat_article_type` 存每个任务的类型。

### 微信几乎总以 HTTP 200 返回，错误藏在 `errcode`

`stale`/`expired` access_token 不会是非 2xx，而是 `{errcode: 40001|42001|40014}`。
所以 `readEnvelope()` 先判 `errcode !== 0`，`withToken()` 再据此清缓存 + `force_refresh`
重取一次 token 重试。token 缓存在 KV（键 `wechat:token:${appId}`，提前 300s 过期），
`stable_token` 正常模式下有效期内返回同一个 token，缓存足够。

### 正文渲染不能复用前端的 marked + DOMPurify 链路

`src/lib/markdown.ts` 依赖 DOMPurify + DOM，Workers 运行时没有 DOM。服务端另起
`functions/lib/wechat-render.ts`，纯字符串渲染、全部样式内联（微信会剥 `<style>`
与外链样式），原始 HTML 直接丢弃。每次渲染新建独立 `Marked` 实例并在闭包里收集
图片地址，避免并发请求串味。

### 推送失败不应改变「文章已生成」的事实

定时任务的公众号同步是 **可选产物**：推送失败只把警告追加进 `automation_runs.message`
（与封面失败一致），保持任务 `success`。否则一次微信抖动会把正常生成的整篇任务标成失败。
去重用 `wechat_drafts(post_id UNIQUE)`，重复推送走 `draft/update` 更新既有草稿，
不在草稿箱堆重复项。

### 图片错误自动修复：只修图、不重写正文，判成功要看数据库是否真的变了

推送因正文图/封面的**格式或体积**失败时，`wechat-repair.ts` 先跑一次受限工具循环
（白名单只有 `compress_image_from_url` / `convert_image_format` / `replace_post_image`），
再由外层确定性地重推一次。要点：

- 只对 `PAYLOAD_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` 且消息里能定位到具体图片的错误
  触发；鉴权、限流、配置、正文超长不在范围内，否则会白白多打一次微信接口。
- 不给模型 `update_post`：整篇重写会把正文改坏，也容易超出上下文。替换走
  `replace_post_image` 的纯文本 `split/join`（图片 URL 带 `?` `&`，不能用正则）。
- **不能信模型说「已修复」**。判断标准是重新读库后 `content_md` / `cover_url`
  是否真的变了；没变就抛原始错误，保留真实失败原因。
- 修复后必须把新的正文/封面返回给编辑器并重置 baseline（`PostEditorPage`）。
  否则用户下一次保存会把旧图地址写回去，推送又失败一次。

### 微信的「2 万字符」统计的是渲染后的 HTML,不是 Markdown 字数

`draft/add` 文档对 `content` 的要求是「必须少于 2 万字符,小于 1M」——统计对象是
**最终发给接口的 HTML 字符串**,标签与内联样式全都算。实测线上文章:Markdown 7078
字符渲染成 18340 字符(2.6x),表格 / 链接多的到 4–5x。用户报「正文 6102 字却提示
24961 字符超限」时,那不是统计 bug,就是真实长度。

因为微信会剥掉 `<style>` 与 class 样式,每个 `<p>` / `<li>` / `<td>` 都必须挂内联
`style`,这部分通常占总长度的 60%–75%。所以**把文章改存 HTML 不会让这个数字变小**,
只是让你提前看见它。

**口径必须唯一**:`functions/lib/wechat-length.ts` 的 `buildWechatBody` 同时被真实
推送(`wechat-draft.ts`)、`POST /api/wechat/preflight`(编辑器实时预检)和 AI 的
`count_chars` 工具使用——任何一处自己再拼一遍正文,数字就会和推送时对不上。
唯一的估算项是图片地址:真实 mmbiz URL 要到推送时才生成。2026-11 对线上公众号
连传 4 次 8×8 PNG 实测(`media/uploadimg`),真实地址 154–162 字符、均值 **158**,
形如 `http://mmbiz.qpic.cn/sz_mmbiz_png/<路径>?wx_fmt=png`,所以
`WECHAT_IMAGE_URL_CHARS = 158`;每张图误差 ±10 字符以内,报告里同时返回
`imageUrlChars`,别把它当成精确值。

> 校准这条别去读草稿:`draft/get` 对已发表的草稿返回 `40007`,
> `freepublish/batchget` 在未认证订阅号上返回 `48001 api unauthorized`。
> 直接 `uploadimg` 传一张几十字节的合法 PNG 读回长度最省事,也不会在草稿箱留东西。
> 1×1 PNG 的手抄 base64 会被判 `40137 invalid image format`,自己用 zlib 编一张。

### 草稿接口不能把文章归入合集/分类，别为它加下拉选项

需求方提过「推送前选合集、定时任务也加个合集选项」。结论是**做不到**，也不该做 UI：

- `draft/add` 的官方字段表（2026-11 版）只有 `article_type` / `title` / `author` /
  `digest` / `content` / `content_source_url` / `thumb_media_id` /
  `need_open_comment` / `only_fans_can_comment` / `image_info` / `cover_info` /
  `product_info`，**没有合集、分类或标签字段**；`draft/update` 是同一套字段。
  `freepublish/submit` 只收 `media_id`，也不带合集。
- 公开接口里也**没有「列出 / 创建账号合集」的接口**。社区脚本
  （`xiaohuailabs/xiaohu-wechat-format` 的 `--album`）往 `articles[]` 里塞
  `album_id`，但它的 `list_albums` 最终自己改成了一句「微信官方 API 暂不支持获取
  合集列表」，字段是否生效完全无法验证。按本项目「不凭 HTTP 200 / `errcode: 0`
  声称已设置」的口径（未公开字段会被静默忽略，同 `copyright_type`），不能据此
  在推送结果里写「已归入合集」。
- 合集只能在公众号后台（草稿箱 → 发布页）手动勾选。需要提醒就在推送结果文案里
  写一句，**不要**加合集下拉、更不要在 `automation_tasks` 里加合集列——那会暗示
  功能已生效，而实际草稿还是在「未归入合集」状态。
- 如果以后官方开放：合集 ID 只能从合集链接拿
  （`mp.weixin.qq.com/mp/appmsgalbum?...&album_id=…`），所以至少要同时做「合集清单」
  的维护，否则只能让用户手填一串数字。

## 图片处理(WASM)

### Workers 里没有 sharp/canvas，编解码用 `@jsquash/*`，且必须按相对路径 import `.wasm`

- Workers 运行时没有 DOM、不能装原生模块，`sharp` 不可用；浏览器端的 Canvas 压缩
  （`src/lib/image-compress.ts`）也搬不过来。
- 本项目用 `@jsquash/jpeg` / `png` / `webp` 做解码，`jpeg` / `png` 做编码。WebP
  **只用于解码**：编码器 `webp_enc.wasm` 走 SIMD 动态导入，Workers 里不可靠，
  所以输出只有 JPEG/PNG。
- **缩放不用 `@jsquash/resize`**（已移除依赖）：它会把整张源位图再拷进 wasm 堆，
  12MP 的图光这一步就多占 48MB。改用 `image-process.ts` 的 `downscaleRgba()`
  做 JS 盒式缩放，只多分配目标尺寸的小缓冲区。
- wrangler 的 module collector 只认**相对路径**：`import wasm from
  '../../node_modules/@jsquash/png/codec/pkg/squoosh_png_bg.wasm'`。写成包名
  （`'@jsquash/png/...wasm'`）会被当成相对源码目录的路径，报 `ENOENT`。
- `@jsquash/png` 包里自带的 `squoosh_png_bg.wasm.d.ts`（wasm-bindgen 导出的函数
  声明，没有 default）会**盖住** `%.wasm` 的通配声明，这一处用
  `// @ts-expect-error` 放行，其它 wasm 不需要。
- 体积：4 个 wasm 原始约 740KB、gzip 约 200KB，整个 Worker dry-run 后 gzip 约 450KB。
  改 wasm 依赖后用 `npx wrangler deploy --dry-run` 核对（Workers 免费版压缩上限 1MB）。

### 图片工具报 `unreachable` = wasm 内存不足，不是「图坏了」

`WebAssembly.RuntimeError: unreachable` 是 Rust/wasm-bindgen 侧的 abort：`squoosh_png`
与 `squoosh_resize` 在内存增长失败时只会抛这一句，没有任何上下文。Worker 只有 128MB，
一张 12MP 的图解码成 RGBA 就要 48MB，wasm 内部再放一份就是 96MB——加上原来的
`@jsquash/resize` 再拷一份，必然顶穿。更糟的是 **trap 之后这个 isolate 里的 wasm
实例已经被搞坏**，jsquash 的 `init()` 又是「已初始化就跳过」，后续所有图片处理都会
继续报 `unreachable`，直到 isolate 被回收。

**解决**（`image-codec.ts` + `image-size.ts` + `image-process.ts`）：

- `readImageSize()` 直接读文件头（PNG IHDR / JPEG SOFn / WebP VP8·VP8L·VP8X）拿尺寸，
  解码前按 `宽×高×4×2 + 输入×2` 估峰值，超过 `IMAGE_WORKING_BUDGET_BYTES`（104MB，
  约 14MP）直接给可读报错，不让 wasm 去撞内存墙；
- 解码结果**不整张复制**：jpeg/webp 解码器返回的是 wasm 堆里的视图，直接读它做缩放；
- 缩放改 JS 盒式缩放，编码器永远只看到缩放后的小图；
- 所有 wasm 调用用 `withWasmLock()` 串行化——jsquash 是 isolate 级单例，并发解码会
  互相覆盖同一块线性内存；
- 仍然可能出现的 trap 由 `runWasm()` 翻译成「超出 Worker 内存上限」的
  `PAYLOAD_TOO_LARGE`，而不是把 `unreachable` 直接抛给用户。

### 图片工具必须「先压缩再上传」，不要先传原图再替换

`compress_image_from_url` 的语义是**一次成型**：下载 → 内存里缩放/压缩 →
只把压缩结果写进 R2 与 `media` 表。不要写成「先 `upload_media_from_url` 传原图，
再压缩一份去 `replace_post_image` 替换」——那会白存一份原图、白做一次编码，
而且压缩失败时文章里留着的是超限的原图。

已经合规的图（jpg/png、宽度 ≤ maxWidth、体积 ≤ maxBytes）走
`prepareImageForUpload()` 的直通分支，**完全不碰 wasm**，既快也没有内存风险。

### Vitest 不能直接 import `.wasm`：用 `resolveId` 换成空模块

Node/Vite 会把 `.wasm` 当外部模块交给原生 loader，报
`Cannot find package 'wbg'`（把二进制当 JS 解析）。`vitest.config.ts` 里的
`wasm-stub` 插件把任何以 `.wasm` 结尾的 specifier 解析到 `tests/wasm-stub.ts`。
注意 **`resolve.alias` 不管用**——rollup 的 alias 会跳过相对路径，必须用插件。

### 媒体「未使用」判定必须偏保守，清理要分批

`functions/lib/media-usage.ts` 是唯一口径，列表徽标、`usage` 筛选、
`unusedMediaSummary()` 与 `POST /api/media/cleanup-unused` 都走它。判定范围包括：
文章 `cover_url` / `og_image` / `content_md`（含软删除的文章，回收站恢复后图还要
能用）、专栏封面、定时任务与运行记录封面，以及所有 `settings.value_json` 里出现过
的 key 或 URL。宁可漏清理，也不能删掉还能显示的图。

运行时先探测每个来源是否存在（`SELECT 列 FROM 表 LIMIT 1`），再拼最终 SQL（每个
isolate 缓存 5 分钟）。生产库是手工跑迁移的，缺表/缺列时只跳过那一项，媒体库不会
整页 500；一个来源都探测不到则直接报错，绝不把全部媒体标成「未使用」让清理删光。
列表接口本身也有降级：统计失败时返回不带 `in_use` 的列表，并把原始错误放进
`meta.usageError` 显示在页面顶部，避免「服务器内部错误」这种无信息量提示。

清理接口按批删除（默认 20、上限 30），因为免费版每个请求最多 50 个子请求，而每删一个
对象就是一次 R2 调用；它返回 `remaining`，由前端循环调用到 0。列表接口的
`stats=1` 才会计算 `in_use` 与未使用汇总——媒体选择器不传这个参数，省掉一次全表扫描。

`tests/media-usage.test.ts` 用 Node 内置 `node:sqlite` 真跑一遍判定 SQL。该模块只有
Node 22.5+ 才有，所以用例在拿不到时自动 skip（CI 固定 Node 22 以覆盖真实 SQL），
另有一条不依赖运行时的结构断言始终执行。注意 Vite 会把 `import ... from
'node:sqlite'` 误解析成裸模块 `sqlite`，测试里用 `createRequire` 加载。

## 数据层 / SQLite(D1)

### D1 的 `LIKE` / `GLOB` pattern 上限只有 **50 字节**，模糊匹配一律用 `instr()`

SQLite 默认允许 50000 字节，但 D1 把它压到 50 字节（官方 Limits 表：*Maximum
characters (bytes) in a LIKE or GLOB pattern = 50 bytes*）。超过就报
`D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR`。

最容易踩的是「用列值拼 pattern」：`content_md LIKE '%' || m.key || '%'` 里
`uploads/2026/11/thumbnail-xxxxxxxx.jpg` 这类 key 有 40+ 字符，加上两个 `%` 立刻超限；
中文按 UTF-8 3 字节算，搜索词 17 个字就超。**本地 SQLite / `wrangler dev` 不会报错**，
只有线上 D1 会，所以这类问题必须在代码层面避免，而不是靠本地测试。

**规则**：

- 只是判断「包含」→ `instr(列, ?) > 0`；需要大小写不敏感时
  `instr(lower(列), lower(?)) > 0`（`lower()` 只折 ASCII，与 `LIKE` 的默认行为一致）；
- 前缀匹配 → `substr(列, 1, length(?)) = ?` 或区间比较（见 `posts-write.ts` 的 slug 去重）；
- 只有固定的短 pattern（如 `mime LIKE 'image/%'`、1–2 个字的 FTS 退化搜索）才保留 `LIKE`。

`tests/media-usage.test.ts` 有一条结构断言直接检查判定 SQL 里不出现 `LIKE`，新增
模糊查询时照着这个思路补测试。

### 改 / 扩充列上的 CHECK 约束只能重建表,而 DROP TABLE 会级联删除子表行

SQLite 不支持 `ALTER TABLE ... ALTER COLUMN`,要改 `CHECK`(例如给
`automation_tasks.cover_mode` 增加 `'agent'`)只能「建新表 → 复制数据 → 删旧表 →
改名」。**坑点**:开启外键时 `DROP TABLE` 会先做隐式 `DELETE FROM`,如果别的表以
`ON DELETE CASCADE` 引用它(本项目的 `automation_runs.task_id`),子表的历史行会被
一起删掉;`PRAGMA defer_foreign_keys` 只能延后校验、**拦不住级联动作**。

**解决**(见 `migrations/0009_automation_cover_agent.sql`):先把子表备份到临时表
(`CREATE TABLE ... AS SELECT *`),重建父表后再原样恢复(恢复前先 `DELETE`,兼容
「级联未生效」的环境);`DROP TABLE` 会连索引 / 触发器一起删掉,重建后要一并补回。

### 后台文章列表按 `updated_at` 排,不能复用公开列表的「按发布时间」

草稿的 `published_at` 是 `NULL`,公开列表的 `newest`(`published_at DESC NULLS LAST`)
会把刚写好的草稿全部排到最后。后台关心的是「最近改过哪篇」,所以
`posts-repo.ts` 用独立的 `ADMIN_SORT_SQL`:newest/oldest/popular 一律按
`updated_at`(带 `p.id` 兜底,避免同一秒内顺序抖动)。新建的文章
`updated_at` 就等于创建时间,两种口径自然重合。

## 前端

### 页面骨架统一走 `PageHeader` / `TabBar` / `ActionBar` 与 `PageIntro`，不要手搓

视觉语言已定成「云白 / Soft Tech」（冷白底 + 纯白卡面 + 单一电光蓝强调色），**页面结构
也要统一**，否则会出现「有的页面有页签、有的没有」「有的顶部切换、有的侧边切换」。规则：

- 后台任何页面的页头一律 `<PageHeader title description icon actions>`，编辑页的返回
  按钮走 `leading`；不要自己写 `<h1 className="text-xl font-bold">`。
- 后台二级导航（设置分组、评论状态这类「同一页内的视图切换」）一律
  `<TabBar items value onChange>`，统一在页头下方横向排列，激活态是品牌浅底胶囊
  `bg-brand/10 text-brand`。不要一边用侧边分组导航、一边用顶部页签。
- 后台的保存/批量操作统一 `<ActionBar>`（悬浮在内容底部），不要在页面里再写一条
  `sticky bottom-0` 的自定义操作条。
- 前台二级页面（列表、标签、专栏、归档、搜索、关于）顶部统一
  `<PageIntro label title meta actions>`；页头的胶囊标签一律 `<LabelPill>`（渲染成链接时用
  `pillClass`），不要再手抄 `rounded-full border border-border/80 bg-surface/80 …`。
- 文章/专栏详情这类带面包屑与正文的页头保留各自的文章头（标题用 `eb-display`），但胶囊
  标签必须复用 `LabelPill`，标题字号与页头间距跟 `PageIntro` 保持一致。
- 旧的编辑式装饰（`.eb-kicker` / `.eb-index-num` / `.eb-index-row`）已删除，不要再加回来。

三类组件分别在 `src/components/admin/PageChrome.tsx`、
`src/components/layout/PageIntro.tsx`。新增页面前先看现有页面怎么用，而不是复制旧页面。

### hero 不加自动压暗层：遮罩只由后台 `overlay` 决定

`overlayLight` / `overlayDark` 是后台可配置项，默认值可以是 **0**，首页 hero 的标题、
副标题、胶囊都是白字。实测 7.2 秒循环视频里标题区域的白字对比度中位只有 **2.5:1**、
最亮 10% 区域 **1.3:1**，每一帧都有八九成区域不到 AA。

曾经试过在 `.eb-hero-scrim` 上再叠一层与设置无关的可读性渐变（按 `0.36 - overlay`
只补差值），上线前被**明确要求去掉**：hero 要保留素材原本的画面，压暗完全交给后台
设置。所以现在**只有一层** `rgb(var(--c-bg) / var(--eb-hero-ol-*))`，值为 0 时就是
不加遮罩。

不要因为「白字读不清」再把自动渐变加回来——要压暗就在后台把 overlay 调高，或在
hero 上换成深色素材。留着的两处小改动都是胶囊自身的可读性，不是遮罩：胶囊底色
`bg-black/30`（原来 `bg-white/10`，在亮画面上等于没有底）、副标题 `text-white/95`。

### hero 有视频/封面图时不要画边框：1px 会被裁成媒体外的缝

`border` + `overflow-hidden` 下，`absolute inset-0` 的媒体层是相对 **padding box**
定位、又被裁在 padding box 上的，于是 1px 边框把视频挤小一圈：实测 section
`848×333.44 @ (124,121)`、video `846×331.44 @ (125,122)`，左右各 1px 露出底色/边框色，
看起来就像视频和背景图没像素级对齐。去掉边框后两者完全重合（`848×331.44 @ (124,121)`）。

所以 `HomeHero` 只在**没有媒体**（纸面 / 纯渐变）时保留 `border border-border/50`，
有视频或封面图时交给图片自己当边缘。改完核对办法：`getBoundingClientRect()` 对比
hero `section` 与 `video` 的 `x/y/width/height`，四个值都要一致。

### 深色模式的中性色阶不能照搬浅色的混合比例

`applyTheme()` 在自定义背景时会现算 surface / border / muted / faint。原来两边共用
一套比例（surface 提 6%、faint 混 55%），在浅色下没问题，但深底本身就很亮：
`#303030` 派生出的 faint 落在卡片上只有 **2.68:1**，border 对底色 **1.66:1**，
卡片与页面的亮度差只有 0.016，整页层级塌掉。

现在深色分支单独一套（`bgIsDark`）：surface +5%、surface-2 +9%、border +24%、
muted 混 20%、faint 混 30%，口径是 **faint 对 surface ≥4.5、muted 对 surface ≥6**。
`tokens.css` 里六套预设的 dark 值也要跟着改（它们是静态值，不会被 `applyTheme` 覆盖）。
改完实测 `#303030` 下 faint 5.53/4.77、muted 6.85/5.90、border 2.16。

### 正文测量宽度只有一个口径：`--reading-measure`

`--max-width` 是版心宽度（live 是 `100%`），拿它当正文宽度会让 `/about` 的 prose
拉到 1152px ≈ 68 个汉字/行，而文章页是 864px ≈ 50 字/行，同一站点两种阅读节奏。

现在统一走 `--reading-measure: 44rem`（704px，17px 下约 41 字）：

- 正文容器用 `max-w-reading`（`tailwind.config.ts` 的 `reading` 映射到该变量，
  **不要再用 `68ch`**——ch 随字体漂，中文口径对不上）；
- 文章页「目录 + 正文」用 `.article-layout`，宽度由
  `15rem + 3rem + --reading-measure` 推导，别写 `max-w-6xl` 之类整数；
- `.container-reading` 已删除：它在 `@layer utilities` 里且没人用，Tailwind 会把
  未引用的自定义 utility 一起裁掉，留着只会误导。

### 静态卡片不要开 `backdrop-filter`

`surfaceClass(blur)` 原来按 `cardBlur` 给每张卡加 `backdrop-blur-xl backdrop-saturate-150`
+ `bg-surface/70`。卡片背后是页面底色，没有内容会经过，模糊既看不出效果，又把卡面
洗成灰色（与实底的侧栏卡并排时尤其明显），还要为每张卡各做一次 24px 模糊。

现在 `cardBlur` 在静态卡上只表示「通透度」（`bg-surface` → `bg-surface/85`），真正的
玻璃只留给 `surfaceClass(blur, true)`（压在图片上的 `overlay` 卡）。后台文案也改成了
「卡面通透度」。卡面圆角统一 `rounded-2xl`，别再混 `rounded-xl`。

### 文章卡片只维护一套解剖，摘要开关要同步四处

五种风格（`grid` / `magazine` / `minimal` / `overlay` / `compact`）共用
`src/components/blog/PostCard.tsx` 里的 `CARD_SIZE`：内边距、间距、标题字号、摘要行数、
封面比例、缩略图尺寸、元信息字号。新增字段时五种风格一起改，不要各自长一套。

解剖顺序固定为「封面 → 标签（置顶/专栏/标签）→ 标题 → 摘要 → 底部元信息」：

- 元信息只放日期 / 浏览量（阅读时长已按需求移除，不要再加回来）；专栏与标签默认在
  标题上方，网格卡例外：有封面时压到封面底部那一行（见下），否则 267px 宽的三列卡片里
  footer 会被挤成两三行；
- 网格卡的有封面版本把封底一行交给「左标签/阅读量 + 右日期」：外层是
  `absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 bg-gradient-to-t from-black/55 via-black/20 to-transparent`
  的短渐变做底，保证浅色照片上的文字可读。左边**有专栏或标签时显示标签**，
  没有标签且 `features.views` 打开时改显示**阅读量**（`MetaViews`），右侧永远是
  `MetaDate`；日期移到封面后要一起撤掉正文那条 footer，否则同一日期会出现两次；
- 网格卡容器必须带 `items-start`，卡片本身**不要 `h-full`**：日期上封面之后正文
  末尾就是卡片末尾，若继续被行高拉齐（`align-items: stretch` + `h-full`），标题/摘要
  短的文章会在卡片下方空出一大块白。配上下面「标题固定两行」后，单行/两行标题的卡片
  高度就一致了，只有标题超过两行（或摘要行数不同）时同排底边才会再差一点；
- 网格卡标题固定占两行：h3 上挂 `min-h-[2.75em]`（`leading-snug` 1.375 × 2），
  一行标题也占两行的位置，否则单行/两行标题的卡片高度正好差一行、同排底边参差。
  不要再把它写进 `CARD_SIZE.title`——那个值被五种风格共用，会给列表/浮层卡也塞空行；
- 封底这行的标签**不用胶囊**（`CardLabels` 传 `plain`）：字号、字重、颜色与旁边的日期
  完全一致（`CARD_SIZE[size].meta` + `text-white/75`），只靠 `gap-x-3` 分隔，避免
  「胶囊标签 vs 裸日期」两种材质并排显得突兀；其它位置（正文标题上方、浮层卡）仍用胶囊。
- 封底标签行**不换行**：`CardLabels` 传 `fit` 时用 `flex-nowrap overflow-hidden`，
  用 `ResizeObserver` 逐枚测量，文字被截断（胶囊自身**或内层 truncate** 出现
  `scrollWidth > clientWidth`）或加上这枚会溢出的**整枚隐藏**，宁可只剩一枚也不换行、
  不裁半个；fit 模式不受「小卡只留一个 / 常规最多两枚」的条数上限限制，能放几枚放几枚。
  左侧容器 `min-w-0 flex-1`、日期 `shrink-0`，所以日期永远贴右对齐不会被长标签挤走；
- 所有卡片都不再画「继续读」箭头（`CardArrow` 已删除）。hover 只靠边框转主色 +
  封面 1.04 推近来表达可点；
- 摘要显示由 `layout.showExcerpt` 控制，读取一律 `!== false`（老设置没有该字段时
  仍显示摘要）。加字段必须同时改四处，缺一处会被静默丢弃：`shared/types.ts` 的
  `LayoutSettings`、`shared/settings-defaults.ts` 的默认值、
  `functions/api/settings-schemas.ts` 的 `layoutSchema`、
  `src/pages/admin/appearance/registry.tsx` 的 defaults（否则「恢复默认」删不掉它）；
- 杂志风格的 `LeadCard` / `RowCard` 也走同一份 `PostMeta` 与摘要口径，不要另写一遍；
- 浮层卡的封面必须 `absolute inset-0 h-full w-full object-cover` 铺满整张卡，卡片高度靠
  `overlayMin` 撑。别用 `aspect-*` 给封面定高：同排卡片被撑高时，封面只占上半截，
  文字会落在一条没有画面的深色空槽上；
- 浮层卡的压暗渐变是**文字块自己的背景**（`bg-gradient-to-b from-transparent to-black/30`），
  从第一行文字处开始、透明度 0% → 30%，不要铺满整卡：铺满会把图片上半截也压灰，
  明明那里没有字。文字块越高，渐变起点自动越高，始终只压在文字上；
- **`cardBlur` 的语义**（后台「模糊 / 卡面通透度」）：静态卡只改变通透度
  （`STATIC_SURFACE`：`none` = 实底，`sm/md/lg` = `bg-surface/95|85|75`），真正的
  `backdrop-filter` 只给浮层卡——加在**文字块**上（`mediaBlurClass(blur)`），糊的是
  身后那张封面照片；不要加在卡片本体上，本体会被 `absolute inset-0` 的封面盖住，
  模糊等于没做（这正是之前「这个选项一点作用也没有」的原因）；
- Tailwind 的 opacity 修饰符只认 **5 的倍数**（默认刻度 0/5/10…/95/100）。写
  `bg-surface/94`、`from-black/88` 这类非 5 倍数会**静默不生成**，需要写成
  `bg-surface/[0.94]`、`from-black/[0.88]`；改完在编译后的 `dist/assets/*.css` 里
  grep 一下类名确认；

### `cn()` 必须做冲突消解，否则「组件默认值 + 调用方覆盖」会随机失效

`cn()` 若只用 `clsx` 拼接，`'max-w-md'` 与调用方的 `'max-w-3xl'` 会同时保留，谁生效
取决于 Tailwind 生成 CSS 的先后顺序（实测 `.max-w-md` 排在 `.max-w-3xl` 之后，调用方
覆盖失效）。表现为「弹窗永远 448px 宽」。**解决**：`cn()` 用
`twMerge(clsx(inputs))`，后写的同类工具类获胜。

本项目的自定义 scale（`maxWidth` / `boxShadow` / `zIndex` / `fontFamily` / `fontSize`
等，见 `tailwind.config.ts`）tailwind-merge 并不认识，覆盖自定义 token 时同样不会消解，
因此在 `src/lib/utils.ts` 里用 `extendTailwindMerge` 登记这些 token；**新增自定义
工具类时要同步登记**，否则那一个 token 的覆盖会静默失效。

### 后台卡片统一走 `ui/Section`，不要再手搓「Card + 标题 + 内边距」

站点设置里的卡片（圆角 3xl、`shadow-lift`、浅底标题栏 + 图标 + 描述）已抽成
`src/components/ui/Section.tsx`，`appearance/ui.tsx` 只是再导出。新增后台页面时：

- 有标题的区块（设置、表单、表格、列表）→ `<Section title description icon actions>`；
- 表格 / `divide-y` 列表 → 传 `bodyClassName="p-0"`（列表再加 `space-y-0`，
  否则默认的 `space-y-4` 会和 `divide-y` 打架）；
- 只是想要同一套外壳（统计卡、媒体格子、逐条评论卡）→ `<Card variant="section">`，
  它只替换圆角和投影，不改变内容留白。

不要在页面里再定义局部 `Section`（`WechatSettingsPage` / `AiSettingsPage` 曾经各有一份，
样式与站点设置不一致）。

### Modal 面板必须能约束高度并内部滚动

面板加了 `max-h-full` + `flex flex-col`，内容区 `min-h-0 flex-1 overflow-y-auto`，
头部与页脚 `shrink-0`。否则内容超过视口时会被居中裁切、看不见也滚不到。
注意：`overflow-y-auto` 会裁掉内部 `absolute` 定位的下拉浮层，所以 **Modal 内不要放
`ComboBox`（或任何 absolute 弹层）**；原生 `Select` / `Input` 不受影响。

### 手机端排版：间距用 token 收窄，宽度问题让容器自己滚

- `--gutter` 在 `≤639px` 收窄到 `1.125rem`；`container-page` 用
  `max(var(--gutter), env(safe-area-inset-*))` 兼容 `viewport-fit=cover` 的刘海。
- Markdown 表格由 `renderMarkdownHighlighted()` 包一层 `.table-scroll` 再横向滚动。
  不要直接给 `<table>` 写 `overflow-x`：`display:block` 会破坏表格列布局。
- 窄屏下标签筛选条改成横向滑动、分页只显示「上一页 / 当前页数 / 下一页」；
  页码按钮在 `sm` 以下全部隐藏，否则 7–9 个按钮在 320px 屏幕上会撑出横向滚动条。
- 正文在手机上回落 16px 字号、标题层级收紧（h2/h3 各降一档）；卡片、页头、页脚
  的大留白一律写成 `p-4 sm:p-5` / `mb-8 sm:mb-10`，桌面端视觉不变。

### 后台手机端：抽屉导航 + 表格让列，而不是缩小字号

后台页面结构和前台不同，不要把 `PageWithSidebar` 那套直接搬过来：

- `AdminLayout` 的侧栏在 `<md` 是**浮层抽屉**（`fixed` + 半透明遮罩 + 内部滚动），
  不要再改回「插在文档流里」：那样一展开菜单就会把整页正文推下去；
- 宽表（文章列表）只保留必要列：文章表在窄屏隐藏「更新时间」，
  `min-w` 同时降到 560px；单元格内边距写
  `px-3 py-2.5 sm:px-4 sm:py-3`。**不要靠缩小字号来塞列**；
- 筛选条不要把 `w-36` / `w-56` 这类固定宽度直接铺在手机上：容器用
  `grid grid-cols-2 gap-2 sm:flex sm:flex-wrap`，控件写 `w-full sm:w-36`；
- 后台页头/操作组的 `flex` 一律带 `flex-wrap`（文章编辑器里的「推送类型 + 推送 + 保存」
  在 360px 屏上会溢出），批量操作条在窄屏换行并去掉 `ml-auto`；
- 卡片里的「正文 + 操作按钮」不要写成 `正文 flex-1` + `操作 shrink-0` 并排：窄屏上
  操作组会把正文挤成一条竖排徽标的窄列（定时发文卡片就是这样坏掉的）。要么在
  `<sm` 上 `flex-col` 堆叠，要么给正文 `min-w-[10rem]` 让操作组换行并 `max-sm:ml-auto`；
- 媒体库格子手机上两列（`grid-cols-2 sm:grid-cols-4 …`），触屏没有 hover，
  卡片操作浮层在窄屏必须常显，否则按钮看不见却仍可点中。

### 本地验证

`wrangler dev` 才会加载 D1/R2/KV/AI 绑定与定时器；`vite dev` 不会，AI 与定时接口
在纯 Vite 下不可用。测试定时器：`npx wrangler dev --test-scheduled` 后请求 `/__scheduled`。

## 本地环境

### `git push` 走本机代理 127.0.0.1:7897

这台机器直连 `github.com:443` 会随机在 TLS 握手阶段被重置，表现为
`curl 56 Recv failure: Connection was reset` / `send-pack: unexpected disconnect`
或 `Failed to connect to github.com:443`，但 `Test-NetConnection github.com -Port 443`
又可能返回 True（TCP 通、握手被打断），所以别据此判断「网络没通」。

**配置**（只作用于 GitHub，不污染其它域名的 http 请求）：

```bash
git config --global http.https://github.com.proxy http://127.0.0.1:7897
```

代理客户端（Clash 等）未启动时端口 7897 不监听，push 会直接连接失败；这时先确认
`Test-NetConnection 127.0.0.1 -Port 7897` 为 True 再重试。

> PowerShell 下 `git push` 把进度写到 stderr，`2>&1` 会被 `NativeCommandError`
> 包成一条 error 记录——看到「Exit code: 1」不代表推送失败，要看输出里有没有
> `<old>..<new>  main -> main`，或用 `git rev-parse refs/remotes/origin/main` 与
> `git ls-remote origin main` 对比确认。

