# OpenClaw DeepSeek Native Search

一键为 OpenClaw 提供使用 **DeepSeek 原生 `web_search_20250305`**（Anthropic 兼容 Messages API）的 `web_search` 搜索提供方。

> 插件 id：`deepseek-search` ｜ 搜索提供方 id：`deepseek` ｜ 面向 OpenClaw ≥ 2026.7.1

> [!NOTE]
> **AI 生成声明**：本项目由 AI 辅助生成（含插件代码与本文档），并在后续进行过人工审阅与实地部署验证。使用时请自行评估与测试。

---

## 它是什么

OpenClaw 自带的可选 `web_search` 提供方（Kimi / Grok / Gemini / Brave / Perplexity…）里**没有 DeepSeek**。本插件新增一个 `deepseek` 搜索提供方：

- 调用 DeepSeek 的 **Anthropic 兼容端点**：`POST https://api.deepseek.com/anthropic/v1/messages`
- 请求体携带原生服务器工具 `web_search_20250305`（`name: "web_search"`）
- 从响应里的 `web_search_tool_result` 结构化块解析出标题 / URL / 摘要
- 复用 DeepSeek **模型 API key**（`DEEPSEEK_API_KEY`），不需要额外密钥

一次搜索 = 一次完整的辅助模型轮次（DeepSeek 没有独立检索端点），返回**结构化结果**（与 Brave/Perplexity 同类，非 AI 合成成段答案）。

---

## 文件结构

```
openclaw-deepseek-search/
├── index.js              # 插件入口：definePluginEntry + register(api)
├── provider.js           # 提供方工厂：id="deepseek" + createTool
├── runtime.js            # 核心：调用 DeepSeek Messages API + 解析结果
├── openclaw.plugin.json  # manifest：contracts/configSchema/凭证声明
├── test/                 # 单元测试（mock 掉 openclaw/plugin-sdk，可离线运行）
└── package.json          # 包定义（id=deepseek-search，ESM，peer openclaw）
```

---

## 安装

### 1. 打包
```bash
cd /path/to/openclaw-deepseek-search
npm pack          # 产出 openclaw-deepseek-search-<version>.tgz（安装时 OpenClaw 自动以 @dsh-local/ 命名空间装入）
```

### 2. 安装到 OpenClaw
```bash
openclaw plugins install "npm-pack:$(ls -1 *.tgz | head -1)" --force
```
- 会安装到 `~\.openclaw\npm\projects\dsh-local-openclaw-deepseek-search-...`
- 自动加入 `plugins.allow`，并写入 `plugins.entries.deepseek-search.enabled=true`

### 3. 重启网关
```bash
openclaw gateway restart     # 加载/重载插件
```
> 若遇到 `Startup-folder login item ... does not match` 类报错，说明网关当前启动命令与启动项持久化命令不一致，先停掉运行中的 gateway 进程再通过 `gateway.cmd` 启动对齐。

---

## 配置

### 开关 + 选它做默认搜索
在 `~/.openclaw/openclaw.json`：

```jsonc
{
  "tools": { "web": { "search": { "provider": "deepseek", "timeoutSeconds": 60 } } }
}
```

### 提供方专属配置（可选，不配就走默认）
```jsonc
{
  "plugins": {
    "entries": {
      "deepseek-search": {
        "enabled": true,
        "config": {
          "webSearch": {
            "apiKey": "sk-...",                       // 可选，见“凭证”
            "baseUrl": "https://api.deepseek.com/anthropic/v1", // 默认
            "model": "deepseek-v4-flash",             // 默认
            "maxTokens": 4096,                        // 默认
            "maxUses": 5                              // 默认
          }
        }
      }
    }
  }
}
```

### 凭证（API key）三种放法，优先级从高到低
1. `plugins.entries.deepseek-search.config.webSearch.apiKey`（插件配置，**最高**——运行时经 `mergeScopedSearchConfig` 合入 `deepseek` 作用域，覆盖同键 scoped 值）
2. `tools.web.search.deepseek.apiKey`（scoped 配置，OpenClaw 的搜索配置面）
3. **`process.env.DEEPSEEK_API_KEY`**（回退）

> 最省事做法：把 `DEEPSEEK_API_KEY` 放进 `~/.openclaw/openclaw.json` 的 `env` 块（OpenClaw 官方认可的 provider 凭证位置，网关会注入到进程环境）或系统环境变量。本插件回退路径读的就是这个 env。

---

## 使用

在 agent 里正常调用 `web_search` 即可，OpenClaw 会路由到 deepseek 提供方：

```
await web_search({ query: "latest DeepSeek AI news", count: 5 });
```

返回结构化 `results[]`：`title` / `url` / `snippet`（有引用摘要时）/ `siteName`。

参数：`query`（必填）、`count`（1–10，默认 5）。`country`/`language`/`freshness`/`date_after`/`date_before` 均**不支持**（DeepSeek 原生搜索无这些维度）。

---

## 卸载

```bash
openclaw plugins uninstall deepseek-search     # 或先 --dry-run 预览
openclaw gateway restart
```

---

## 故障排查

| 现象 | 原因 / 处理 |
|---|---|
| `missing_deepseek_api_key` | 没找到 key —— 见上方“凭证”三处放法，配好 `DEEPSEEK_API_KEY` 后重启网关 |
| `deepseek_web_search_failed: ... web_search_tool_result blocks ...` | DeepSeek 未触发原生搜索（限流/查询异常），重试或换个查询 |
| `DeepSeek API error (HTTP 4xx/5xx)` | key 无效/额度耗尽/端点不可达，检查 `baseUrl` 与 key |
| `Cannot read properties of undefined (reading 'ok')` | 旧版 bug，已修复；确保安装的是最新 tgz 并重启网关 |
| `plugins.entries.deepseek-search.config: invalid config: ... additional properties: "webSearch"` | manifest 的 `configSchema` 需用**嵌套 `webSearch` 对象**（非点号平铺键），检查已安装版本是否为嵌套结构 |
