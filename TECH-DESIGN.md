# 技术设计文档 — OpenClaw DeepSeek Search 插件

面向维护者：本文件解释插件如何接入 OpenClaw 插件体系、它做了什么、以及改动时需要知道的内部约定。**读者应**：已读懂 `README.md`；了解 OpenClaw 插件 manifest / SDK 契约的基础概念。

---

## 1. 目标与非目标

**目标**
- 让 OpenClaw 的 `web_search` 通过 **DeepSeek 原生搜索**（Anthropic 兼容 Messages API + `web_search_20250305`）返回结构化结果（title/url/snippet/siteName）。

**非目标**
- 不做 AI 合成式成段答案（DeepSeek 原生搜索返回结构化条目，不是合成散文）。
- 不引入独立检索端点（DeepSeek 官方无此端点，一次搜索就是一次模型轮次）。
- 不代理 `web_fetch` / 不做浏览器自动化——只做 `web_search`。

---

## 2. 关键设计决策

### 2.1 插件 id ≠ 搜索提供方 id（刻意分离）
| 概念 | 值 | 用途 |
|---|---|---|
| **插件 id**（manifest / `definePluginEntry.id`） | `deepseek-search` | `plugins.entries.deepseek-search.*`、allowlist、enable/disable |
| **搜索提供方 id**（provider 对象的 `id`） | `deepseek` | `tools.web.search.provider: "deepseek"`、`webSearchProviders` 契约声明 |

**为什么**：OpenClaw 已有一个模型提供方插件也叫 `deepseek`（`@openclaw/deepseek-provider`）。如果本插件也用插件 id `deepseek`，会与它在 `plugins.entries.deepseek` / allowlist 上**撞键**。分离后两者井水不犯河水。这是 kimi(`kimi`)/moonshot(`moonshot`) 同款模式：搜索提供方 id 与宿主插件 id 不同。

> 排查/编码时务必分清：`deepseek`（提供方 id / 搜索作用域）与 `deepseek-search`（插件 id / 配置命名空间）。

### 2.2 走 OpenClaw 的 `webSearchProviders` 契约，而非自建工具
- `openclaw.plugin.json` 声明 `contracts.webSearchProviders: ["deepseek"]`。
- `index.js` 里 `api.registerWebSearchProvider(createDeepSeekWebSearchProvider())`。
- 好处：自动获得 OpenClaw 的 web 搜索选择/缓存/凭证/UI 体系，`tools.web.search.provider` 校验天然通过，无需自己写工具注册。

### 2.3 网络与 SSRF：用 `withTrustedWebSearchEndpoint`
- 搜索请求经由 OpenClaw 的托管 fetch 封装 `withTrustedWebSearchEndpoint`（provider-web-search SDK）。
- 该封装会按**请求 URL 自身的 host** 派生 SSRF 允许策略，因此 `api.deepseek.com` 无需额外白名单即可放行。
- **重要经验（曾踩坑）**：`withTrustedWebSearchEndpoint(url, run)` 传给 `run` 的**回调参数是原始 `Response` 对象**，不是 `{ response }`。写成 `({ response }) =>` 会得到 `undefined` 并报 `Cannot read properties of undefined (reading 'ok')`。回调必须写成 `async (response) => response.ok`。

### 2.4 一次搜索 = 一次完整模型轮次
DeepSeek 无专属检索端点，协议是“带 `web_search_20250305` 服务器工具的完整 Messages 调用”。因此：
- 有**模型 token 成本**与额外延迟（属预期行为）。
- 响应可能含 `thinking` / `server_tool_use` / `web_search_tool_result` / `text` 多种块，解析时只取 `web_search_tool_result`，其余忽略。

---

## 3. 架构与数据流

```
agent 调用 web_search({query})
        │
        ▼
OpenClaw 选择 deepseek 提供方（tools.web.search.provider=deepseek）
        │
        ▼
provider.js createTool().execute(ctx, args)
        │  （createLazyRuntimeModule 懒加载 runtime，避免启动时拉入重代码）
        ▼
runtime.js executeDeepSeekWebSearch()
  ├─ mergeScopedSearchConfig(ctx.searchConfig, "deepseek",
  │     resolveProviderWebSearchPluginConfig(ctx.config, "deepseek-search"))
  │     → 合并 scoped 配置(作用域=deepseek) + 插件配置(命名空间=deepseek-search)
  ├─ resolve key / baseUrl / model / maxTokens / maxUses（含默认值兜底）
  ├─ 读缓存（buildSearchCacheKey / readCachedSearchPayload）
  ├─ buildRequestPayload → withTrustedWebSearchEndpoint POST「/messages」
  ├─ mapDeepSeekResponse → 解析 web_search_tool_result → results[]
  ├─ 截断至 maxResults、wrapWebContent、resolveSiteName
  └─ writeCachedSearchPayload 落缓存 → 返回 payload
        │
        ▼
OpenClaw 把 payload 呈现为 web_search 结构化结果
```

---

## 4. 各文件职责

### 4.1 `index.js`（插件入口）
- `definePluginEntry({ id, name, description, register })`
- `register(api)` 只做一件事：`api.registerWebSearchProvider(createDeepSeekWebSearchProvider())`
- id 用 `deepseek-search`（见 2.1）。

### 4.2 `provider.js`（提供方工厂）
- `DEEPSEEK_CREDENTIAL_PATH = "plugins.entries.deepseek-search.config.webSearch.apiKey"`（**插件 id 命名空间**）。
- `createDeepSeekWebSearchProvider()` 返回 provider 对象：
  - `id: "deepseek"`（**提供方 id**）
  - `envVars: ["DEEPSEEK_API_KEY"]`（凭证检测）
  - `autoDetectOrder: 45`（自动检测优先级；低于/高于其它 provider 可调）
  - `createWebSearchProviderContractFields({ credentialPath, searchCredential: { type:"scoped", scopeId:"deepseek" }, configuredCredential:{ pluginId:"deepseek-search" } })` —— 挂出凭证 get/set 能力
  - `createTool(ctx)`：定义 tool 的 `description` / `parameters`（DeepSeekSearchSchema）/ `execute`。`execute` 懒加载 `runtime.js` 后调用 `executeDeepSeekWebSearch(ctx, args, executeContext)`。
- SDK 入口：`openclaw/plugin-sdk/provider-web-search-config-contract`、`openclaw/plugin-sdk/lazy-runtime`。

### 4.3 `runtime.js`（核心实现）
SDK 工具来自 `openclaw/plugin-sdk/provider-web-search`、`.../string-coerce-runtime`、`.../provider-http`。

**常量**
- `DEFAULT_BASE_URL = "https://api.deepseek.com/anthropic/v1"`（真正的 Anthropic 兼容基址；**不要**用 chat-completions 基址 `https://api.deepseek.com`）
- `DEFAULT_MODEL = "deepseek-v4-flash"`、`DEFAULT_API_VERSION = "2023-06-01"`、`DEFAULT_MAX_TOKENS = 4096`、`DEFAULT_MAX_USES = 5`

**请求体**（Anthropic Messages 格式）
```jsonc
{
  "model": "deepseek-v4-flash",
  "max_tokens": 4096,
  "messages": [{ "role": "user", "content": [{ "type": "text", "text": "Perform a web search for the query: <query>" }] }],
  "tools": [{ "type": "web_search_20250305", "name": "web_search", "max_uses": 5 }]
}
```
**请求头**
```
x-api-key: <key>
Authorization: Bearer <key>
anthropic-version: 2023-06-01
content-type: application/json
accept: application/json
redirect: error          // 拒绝重定向，防 SSRF 跳转
User-Agent: openclaw-deepseek-search/<version>   // 版本取自 package.json，随版本自动更新
```
端点拼接走 `buildEndpoint(baseUrl)`：`baseUrl` 已以 `/messages` 结尾时不重复拼接（防止用户把完整 endpoint 填进 baseUrl 得到 `/messages/messages`）。

**解析** `mapDeepSeekResponse(response)`
- 取 `response.content[]`
- 保留 `type === "web_search_tool_result"` 的块
- 若没有此类块 → 抛错（严格模式，不降到从文本抓 URL）
- 从 `text` 块的 `citations[]`（`{url, cited_text}`）建 `url → cited_text` 摘要映射（首现优先）
- 遍历 `web_search_tool_result.content[]` 中 `type === "web_search_result"` 的条目，按 URL 去重，拼出 `{title, url, snippet?}`
- 无结果 → 抛错

**输出 payload**（OpenClaw 结构化搜索标准形状）
```jsonc
{
  "query": "...",
  "provider": "deepseek",
  "count": 3,
  "tookMs": 123,
  "externalContent": { "untrusted": true, "source": "web_search", "provider": "deepseek", "wrapped": true },
  "results": [
    { "title": "<wrapped>", "url": "...", "snippet": "<wrapped>", "siteName": "www.scmp.com" }
  ]
}
```
（`title`/`snippet` 经 `wrapWebContent` 包裹，符合 OpenClaw 外部内容安全约定。）

**错误返回**
- 无 key → `{ error: "missing_deepseek_api_key", message, docs }`
- 请求/解析失败 → `{ error: "deepseek_web_search_failed", message, query, provider, model, docs, tookMs }`

### 4.4 `openclaw.plugin.json`（manifest）
- `id: "deepseek-search"`、`providers: ["deepseek"]`
- `contracts.webSearchProviders: ["deepseek"]`
- `providerEndpoints.hosts: ["api.deepseek.com"]`
- `setup.providers[].envVars: ["DEEPSEEK_API_KEY"]`
- `configSchema`：**关键** —— 必须用**嵌套对象** `webSearch: { apiKey, baseUrl, model, maxTokens, maxUses }`。
  ⚠️ 若写成点号平铺键（如 `properties: { "webSearch.apiKey": ... }`），网关校验会报 `invalid config: must not have additional properties: "webSearch"`（曾踩坑）。

### 4.5 `package.json`
- `type: "module"`、`name: "@dsh-local/openclaw-deepseek-search"`
- `openclaw.extensions: ["./index.js"]`、`compat.pluginApi / minGatewayVersion >= 2026.7.1`
- `peerDependencies.openclaw >= 2026.7.1`

---

## 5. 凭证解析优先级（代码内 `resolveDeepSeekApiKey`）
1. **插件配置**：`plugins.entries.deepseek-search.config.webSearch.apiKey`（**最高**——`resolveProviderWebSearchPluginConfig` 取出 `webSearch` 对象，`mergeScopedSearchConfig` 合入 `deepseek` 作用域时覆盖同键 scoped 值）
2. scoped 配置：`tools.web.search.deepseek.apiKey`（`readConfiguredSecretString(ds.apiKey, ...)`）
3. 进程环境回退：`readProviderEnvValue(["DEEPSEEK_API_KEY"])` → 读 `process.env.DEEPSEEK_API_KEY`

> 维护提示：`ds.apiKey` 是**合并后**的 `deepseek` 作用域值（`{...scoped, ...pluginConfig}`，后者赢）。两处都配时**插件配置优先**，与直觉相反——文档与代码注释须按此真实语义书写。

> 维护提示：key 的**来源命名空间**以**插件 id** 为准（scoped 作用域 `deepseek` + 插件命名空间 `deepseek-search`），别把两者混写成同一层。

---

## 6. 缓存
- 遵循 OpenClaw 搜索缓存（`buildSearchCacheKey` / `readCachedSearchPayload` / `writeCachedSearchPayload`）。
- 默认 TTL 15 分钟，可经 `tools.web.search.cacheTtlMinutes` 调整。
- 缓存键含 `provider/query/baseUrl/model`。

---

## 7. 维护 / 迭代清单
- **改代码后重装**：`npm pack` → `openclaw plugins install "npm-pack:<tgz>" --force` → 重启 gateway。（仅改源码不重装不会生效。）
- **重启 gateway 失败**：多数是启动命令与启动项不一致，见 README 故障排查。
- **新增配置项**：同步改 `manifest.configSchema`（嵌套结构）+ `runtime.js` 的解析。
- **改提供方 id**：要同步改 `provider.js` 的 `id`、`manifest.contracts`、`manifest.providers`、`runtime.js` 里的 `mergeScopedSearchConfig` 作用域与 `buildUnsupportedSearchFilterResponse`。
- **改插件 id**：要同步改 `index.js`、`manifest.id`、`provider.js` 的 `DEEPSEEK_CREDENTIAL_PATH` 与 `configuredCredential.pluginId`、`runtime.js` 的 `resolveProviderWebSearchPluginConfig` 第二参。

---

## 8. 测试方式
- **单元（推荐）**：`npm test` → `test/runtime.test.mjs`。用 `node:module` 的 `registerHooks` 把 `openclaw/plugin-sdk/*` 导入重定向到 `test/mocks/openclaw-sdk.mjs`，**无需安装 openclaw 即可离线运行**（Node ≥ 22.14）。覆盖 `citationSnippets`/`mapDeepSeekResponse`/`buildEndpoint`/`resolveDeepSeek*`/缺 key 错误分支。
- **可选**：在已安装 openclaw 的环境里，`runtime.js` 的 `testing` 导出（含 `citationSnippets`/`mapDeepSeekResponse`/`buildEndpoint`/`resolveDeepSeek*`）可被测试直接引用。
- **手工端到端**：
  ```bash
  openclaw agent --agent main --message "Use web_search for <query> and report titles+URLs"
  ```
  应看到结构化结果；若报 `deepseek_web_search_failed`，看具体 message。
- **直接打 API 验证后端**（不经过插件）：
  ```bash
  curl -sS -X POST https://api.deepseek.com/anthropic/v1/messages \
    -H "x-api-key: $DEEPSEEK_API_KEY" -H "Authorization: Bearer $DEEPSEEK_API_KEY" \
    -H "anthropic-version: 2023-06-01" -H "content-type: application/json" \
    -d '{"model":"deepseek-v4-flash","max_tokens":4096,"messages":[{"role":"user","content":[{"type":"text","text":"Perform a web search for the query: test"}]}],"tools":[{"type":"web_search_20250305","name":"web_search","max_uses":5}]}'
  ```
  期望响应含 `web_search_tool_result` 块，说明后端/协议 OK。

---

## 9. 已知限制
- 每搜索一次完整模型轮次：有 token 成本与延迟（DeepSeek 无检索端点，属协议特性）。
- 不支持 `country/language/freshness/date_*` 过滤参数。
- 摘要 snippet 仅在 DeepSeek 返回文本块引用时存在；无引用则无 `snippet`。
- 超出 `maxUses` 的多次内部搜索会累积 token，结果由 `maxResults` 事后截断。
- 严格模式：未触发原生 `web_search_tool_result` 会报错，而非退化为文本抓取。
