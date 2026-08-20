/**
 * Unit tests for runtime.js, runnable offline (no openclaw install needed).
 *
 * `node:module`'s registerHooks (Node >= 22.14) redirects every
 * `openclaw/plugin-sdk/*` import to ./mocks/openclaw-sdk.mjs, which reimplements
 * only the glue the runtime touches; network/cache paths are stubbed.
 *
 * Run: npm test
 */
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("openclaw/plugin-sdk/")) {
      return {
        url: pathToFileURL(path.join(import.meta.dirname, "mocks", "openclaw-sdk.mjs")).href,
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  }
});

const { __testing: t, executeDeepSeekWebSearch } = await import("../runtime.js");

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name} -> ${error?.message || error}`);
  }
}

/* ------------------------- citationSnippets ------------------------- */

await check("citationSnippets: collects url -> cited_text pairs", () => {
  const map = t.citationSnippets([
    {
      type: "text",
      citations: [
        { url: "https://a", cited_text: "aa" },
        { url: "https://b", cited_text: "bb" }
      ]
    },
    { type: "other" },
    null
  ]);
  assert.deepEqual([...map.entries()], [
    ["https://a", "aa"],
    ["https://b", "bb"]
  ]);
});

await check("citationSnippets: first occurrence wins", () => {
  const map = t.citationSnippets([
    { type: "text", citations: [{ url: "https://a", cited_text: "first" }] },
    { type: "text", citations: [{ url: "https://a", cited_text: "second" }] }
  ]);
  assert.equal(map.get("https://a"), "first");
});

await check("citationSnippets: ignores invalid citations", () => {
  const map = t.citationSnippets([
    {
      type: "text",
      citations: [
        { url: "", cited_text: "x" },
        { url: "https://ok", cited_text: "" },
        "junk",
        null,
        { url: 42, cited_text: "y" }
      ]
    }
  ]);
  assert.equal(map.size, 0);
});

/* ------------------------- mapDeepSeekResponse ------------------------- */

const synthOk = {
  content: [
    {
      type: "text",
      text: "summary",
      citations: [{ url: "https://a/1", cited_text: "alpha" }]
    },
    {
      type: "web_search_tool_result",
      content: [
        { type: "web_search_result", url: "https://a/1", title: "Alpha" },
        { type: "web_search_result", url: "https://a/2", title: "Beta" },
        { type: "web_search_result", url: "https://a/1", title: "Alpha dup" }
      ]
    }
  ]
};

await check("mapDeepSeekResponse: parses, joins snippets, dedupes by URL", () => {
  const { results: parsed, grounded } = t.mapDeepSeekResponse(synthOk);
  assert.equal(grounded, true);
  assert.deepEqual(parsed, [
    { title: "Alpha", url: "https://a/1", snippet: "alpha" },
    { title: "Beta", url: "https://a/2" }
  ]);
});

await check("mapDeepSeekResponse: empty title falls back to URL", () => {
  const { results: parsed } = t.mapDeepSeekResponse({
    content: [
      {
        type: "web_search_tool_result",
        content: [{ type: "web_search_result", url: "https://x", title: "" }]
      }
    ]
  });
  assert.equal(parsed[0].title, "https://x");
});

await check("mapDeepSeekResponse: throws when no web_search_tool_result block", () => {
  assert.throws(() => t.mapDeepSeekResponse({ content: [{ type: "text", text: "hi" }] }), /web_search_tool_result/);
});

await check("mapDeepSeekResponse: throws when no declarable web_search_result items", () => {
  assert.throws(
    () => t.mapDeepSeekResponse({ content: [{ type: "web_search_tool_result", content: [] }] }),
    /web_search_result/
  );
});

/* ------------------------- buildEndpoint ------------------------- */

await check("buildEndpoint: appends /messages to a bare base URL", () => {
  assert.equal(t.buildEndpoint("https://api.deepseek.com/anthropic/v1"), "https://api.deepseek.com/anthropic/v1/messages");
});

await check("buildEndpoint: never double-appends /messages", () => {
  assert.equal(t.buildEndpoint("https://api.deepseek.com/anthropic/v1/messages"), "https://api.deepseek.com/anthropic/v1/messages");
});

/* ------------------------- resolveDeepSeek* ------------------------- */

await check("resolveDeepSeekBaseUrl: default", () => {
  assert.equal(t.resolveDeepSeekBaseUrl({}), "https://api.deepseek.com/anthropic/v1");
});

await check("resolveDeepSeekBaseUrl: strips trailing slashes", () => {
  assert.equal(t.resolveDeepSeekBaseUrl({ baseUrl: "https://x.example/anthropic/v1///" }), "https://x.example/anthropic/v1");
});

await check("resolveDeepSeekModel: default and trim", () => {
  assert.equal(t.resolveDeepSeekModel({}), "deepseek-v4-flash");
  assert.equal(t.resolveDeepSeekModel({ model: "  deepseek-v4-pro  " }), "deepseek-v4-pro");
});

await check("resolveDeepSeekApiKey: scoped config beats env", () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "sk-env";
  try {
    assert.equal(t.resolveDeepSeekApiKey({ apiKey: "sk-scoped" }), "sk-scoped");
  } finally {
    if (prev === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prev;
  }
});

await check("resolveDeepSeekApiKey: env fallback", () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "sk-env";
  try {
    assert.equal(t.resolveDeepSeekApiKey({}), "sk-env");
  } finally {
    if (prev === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prev;
  }
});

await check("resolveDeepSeekApiKey: blank scoped value falls through to env", () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "sk-env";
  try {
    assert.equal(t.resolveDeepSeekApiKey({ apiKey: "" }), "sk-env");
  } finally {
    if (prev === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prev;
  }
});

/* ------------------------- executeDeepSeekWebSearch ------------------------- */

await check("executeDeepSeekWebSearch: missing key returns structured error (no network)", async () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try {
    const result = await executeDeepSeekWebSearch({ searchConfig: {}, config: {} }, { query: "test" }, {});
    assert.equal(result.error, "missing_deepseek_api_key");
    assert.equal(typeof result.message, "string");
    assert.ok(result.docs);
  } finally {
    if (prev !== undefined) process.env.DEEPSEEK_API_KEY = prev;
  }
});

/* ------------------------- summary ------------------------- */

const passed = results.filter((r) => r.startsWith("PASS")).length;
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(results.join("\n"));
console.log(`\n${passed} passed / ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
