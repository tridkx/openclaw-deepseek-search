import {
  buildSearchCacheKey,
  buildUnsupportedSearchFilterResponse,
  mergeScopedSearchConfig,
  readCachedSearchPayload,
  readConfiguredSecretString,
  readPositiveIntegerParam,
  readProviderEnvValue,
  readResponseText,
  readStringParam,
  resolveProviderWebSearchPluginConfig,
  resolveSearchCacheTtlMs,
  resolveSearchTimeoutSeconds,
  resolveSiteName,
  withTrustedWebSearchEndpoint,
  wrapWebContent,
  writeCachedSearchPayload
} from "openclaw/plugin-sdk/provider-web-search";
import { isRecord, normalizeOptionalString } from "openclaw/plugin-sdk/string-coerce-runtime";
import { readProviderJsonObjectResponse } from "openclaw/plugin-sdk/provider-http";
import packageJson from "./package.json" with { type: "json" };

/**
 * DeepSeek native web search via the Anthropic-compatible Messages API.
 *
 * DeepSeek does not expose a dedicated retrieval endpoint, so one search is a
 * full auxiliary Messages model call carrying the native `web_search_20250305`
 * server tool. The HTTP wire format is Anthropic-compatible and is provider-
 * private: we never reuse the chat-completions `$DEEPSEEK_BASE_URL`; only the
 * `DEEPSEEK_API_KEY` credential is shared (with chat).
 */

const DEFAULT_BASE_URL = "https://api.deepseek.com/anthropic/v1";
const DEFAULT_MODEL = "deepseek-v4-flash";
const DEFAULT_API_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_MAX_USES = 5;
const USER_AGENT = `openclaw-deepseek-search/${packageJson.version}`;

function trimTrailingSlashes(url) {
  return url.replace(/\/+$/, "");
}

/**
 * Join the Anthropic-compatible Messages endpoint. Accepts either a bare base
 * URL or a full `/messages` endpoint and never double-appends the suffix.
 */
function buildEndpoint(baseUrl) {
  return baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
}

function resolveDeepSeekConfig(searchConfig) {
  const ds = searchConfig?.deepseek;
  return ds && typeof ds === "object" && !Array.isArray(ds) ? ds : {};
}

function resolveDeepSeekApiKey(ds) {
  return (
    readConfiguredSecretString(ds?.apiKey, "tools.web.search.deepseek.apiKey") ??
    readProviderEnvValue(["DEEPSEEK_API_KEY"])
  );
}

function resolveDeepSeekBaseUrl(ds) {
  return trimTrailingSlashes(normalizeOptionalString(ds?.baseUrl) ?? "") || DEFAULT_BASE_URL;
}

function resolveDeepSeekModel(ds) {
  return (normalizeOptionalString(ds?.model) ?? "").trim() || DEFAULT_MODEL;
}

function resolvePositiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Collect a `url → cited_text` snippet map from every `text` block. Anthropic
 * `web_search_result` items carry `url`/`title`/`page_age` but usually no
 * inline snippet; the excerpt lives in a separate `text` block citation keyed
 * by `url` (first occurrence wins).
 */
function citationSnippets(blocks) {
  const map = new Map();
  for (const block of blocks) {
    if (!isRecord(block) || block.type !== "text") continue;
    const citations = block.citations;
    if (!Array.isArray(citations)) continue;
    for (const cite of citations) {
      if (
        isRecord(cite) &&
        typeof cite.url === "string" &&
        cite.url.length > 0 &&
        typeof cite.cited_text === "string" &&
        cite.cited_text.length > 0 &&
        !map.has(cite.url)
      ) {
        map.set(cite.url, cite.cited_text);
      }
    }
  }
  return map;
}

/**
 * Parse a DeepSeek Anthropic Messages response into a structured result list.
 * Walks `web_search_tool_result` blocks for citeable `web_search_result`
 * items, joins each to its citation excerpt as `snippet`, and dedupes by URL.
 *
 * @returns {{ results: Array<{title:string,url:string,snippet?:string}>, grounded: boolean }}
 * @throws {Error} when native search produced no result block.
 */
function mapDeepSeekResponse(response) {
  const blocks = Array.isArray(response?.content) ? response.content : [];
  const resultBlocks = blocks.filter((b) => isRecord(b) && b.type === "web_search_tool_result");
  if (resultBlocks.length === 0) {
    throw new Error(
      "DeepSeek returned no web_search_tool_result blocks; the request may not have triggered native web search"
    );
  }
  const snippets = citationSnippets(blocks);
  const seen = new Set();
  const results = [];
  for (const block of resultBlocks) {
    const items = Array.isArray(block.content) ? block.content : [];
    for (const item of items) {
      if (!isRecord(item) || item.type !== "web_search_result") continue;
      if (typeof item.url !== "string" || item.url.length === 0 || seen.has(item.url)) continue;
      seen.add(item.url);
      const snippet = snippets.get(item.url);
      const entry = {
        title: typeof item.title === "string" && item.title.length > 0 ? item.title : item.url,
        url: item.url
      };
      if (snippet && snippet.length > 0) entry.snippet = snippet;
      results.push(entry);
    }
  }
  if (results.length === 0) {
    throw new Error("DeepSeek returned no declarable web_search_result items");
  }
  return { results, grounded: true };
}

function buildRequestPayload({ baseUrl, apiKey, model, query, maxTokens, maxUses, apiVersion, timeoutSeconds, signal }) {
  const endpoint = buildEndpoint(baseUrl);
  const body = {
    model,
    max_tokens: maxTokens,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: `Perform a web search for the query: ${query}` }]
      }
    ],
    tools: [
      {
        type: "web_search_20250305",
        name: "web_search",
        max_uses: maxUses
      }
    ]
  };
  return withTrustedWebSearchEndpoint(
    {
      url: endpoint,
      timeoutSeconds,
      signal,
      init: {
        method: "POST",
        redirect: "error",
        headers: {
          "x-api-key": apiKey,
          Authorization: `Bearer ${apiKey}`,
          "anthropic-version": apiVersion,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": USER_AGENT
        },
        body: JSON.stringify(body)
      }
    },
    async (response) => {
      if (!response.ok) {
        const detail = (await readResponseText(response, { maxBytes: 64e3 })).text;
        throw new Error(`DeepSeek API error (${response.status}): ${detail || response.statusText}`);
      }
      return await readProviderJsonObjectResponse(response, "DeepSeek API error");
    }
  );
}

async function executeDeepSeekWebSearch(ctx, args, executeContext) {
  const searchConfig = mergeScopedSearchConfig(
    ctx.searchConfig,
    "deepseek",
    resolveProviderWebSearchPluginConfig(ctx.config, "deepseek-search")
  );

  const unsupportedResponse = buildUnsupportedSearchFilterResponse(args, "deepseek");
  if (unsupportedResponse) return unsupportedResponse;

  const ds = resolveDeepSeekConfig(searchConfig);
  const apiKey = resolveDeepSeekApiKey(ds);
  if (!apiKey) {
    return {
      error: "missing_deepseek_api_key",
      message:
        "web_search (deepseek) needs a DeepSeek API key. Set DEEPSEEK_API_KEY in the Gateway environment, or configure tools.web.search.deepseek.apiKey. You can also provide apiKey under plugins.entries.deepseek-search.config.webSearch.apiKey.",
      docs: "https://docs.openclaw.ai/tools/web"
    };
  }

  const query = readStringParam(args, "query", { required: true });
  const maxResults =
    readPositiveIntegerParam(args, "count", {
      max: 10,
      message: `count must be an integer from 1 to 10.`
    }) ?? searchConfig?.maxResults ?? 5;

  const baseUrl = resolveDeepSeekBaseUrl(ds);
  const model = resolveDeepSeekModel(ds);
  const maxTokens = resolvePositiveInteger(ds?.maxTokens, DEFAULT_MAX_TOKENS);
  const maxUses = resolvePositiveInteger(ds?.maxUses, DEFAULT_MAX_USES);
  const apiVersion = DEFAULT_API_VERSION;

  const cacheKey = buildSearchCacheKey(["deepseek", query, baseUrl, model]);
  const cached = readCachedSearchPayload(cacheKey);
  if (cached) return cached;

  const startedAt = Date.now();
  let mapped;
  try {
    const response = await buildRequestPayload({
      baseUrl,
      apiKey,
      model,
      query,
      maxTokens,
      maxUses,
      apiVersion,
      timeoutSeconds: resolveSearchTimeoutSeconds(searchConfig),
      signal: executeContext?.signal
    });
    mapped = mapDeepSeekResponse(response);
  } catch (error) {
    return {
      error: "deepseek_web_search_failed",
      message: String(error && error.message ? error.message : error),
      query,
      provider: "deepseek",
      model,
      docs: "https://docs.openclaw.ai/tools/web",
      tookMs: Date.now() - startedAt
    };
  }

  const results = mapped.results.slice(0, maxResults).map((r) => ({
    title: wrapWebContent(r.title, "web_search"),
    url: r.url,
    ...(r.snippet ? { snippet: wrapWebContent(r.snippet, "web_search") } : {}),
    siteName: resolveSiteName(r.url) || undefined
  }));

  const payload = {
    query,
    provider: "deepseek",
    count: results.length,
    tookMs: Date.now() - startedAt,
    externalContent: {
      untrusted: true,
      source: "web_search",
      provider: "deepseek",
      wrapped: true
    },
    results
  };

  writeCachedSearchPayload(cacheKey, payload, resolveSearchCacheTtlMs(searchConfig));
  return payload;
}

const testing = {
  buildEndpoint,
  citationSnippets,
  mapDeepSeekResponse,
  resolveDeepSeekBaseUrl,
  resolveDeepSeekModel,
  resolveDeepSeekApiKey
};

export { executeDeepSeekWebSearch, testing as __testing, testing };
