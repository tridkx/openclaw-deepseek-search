import { createWebSearchProviderContractFields } from "openclaw/plugin-sdk/provider-web-search-config-contract";
import { createLazyRuntimeModule } from "openclaw/plugin-sdk/lazy-runtime";

const DEEPSEEK_CREDENTIAL_PATH = "plugins.entries.deepseek-search.config.webSearch.apiKey";

const loadDeepSeekRuntime = createLazyRuntimeModule(() => import("./runtime.js"));

const DeepSeekSearchSchema = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Search query string."
    },
    count: {
      type: "integer",
      description: "Number of results to return (1-10).",
      minimum: 1,
      maximum: 10
    },
    country: {
      type: "string",
      description: "Not supported by DeepSeek native search."
    },
    language: {
      type: "string",
      description: "Not supported by DeepSeek native search."
    },
    freshness: {
      type: "string",
      description: "Not supported by DeepSeek native search."
    },
    date_after: {
      type: "string",
      description: "Not supported by DeepSeek native search."
    },
    date_before: {
      type: "string",
      description: "Not supported by DeepSeek native search."
    }
  },
  required: ["query"]
};

function createDeepSeekWebSearchProvider() {
  return {
    id: "deepseek",
    label: "DeepSeek Native Search",
    hint: "Requires DEEPSEEK_API_KEY · DeepSeek Anthropic-compatible native web search",
    onboardingScopes: ["text-inference"],
    credentialLabel: "DeepSeek API key",
    envVars: ["DEEPSEEK_API_KEY"],
    placeholder: "sk-...",
    signupUrl: "https://platform.deepseek.com/",
    docsUrl: "https://docs.openclaw.ai/tools/web",
    autoDetectOrder: 45,
    credentialPath: DEEPSEEK_CREDENTIAL_PATH,
    ...createWebSearchProviderContractFields({
      credentialPath: DEEPSEEK_CREDENTIAL_PATH,
      searchCredential: {
        type: "scoped",
        scopeId: "deepseek"
      },
      configuredCredential: { pluginId: "deepseek-search" }
    }),
    createTool: (ctx) => ({
      description:
        "Search the web using DeepSeek native web search (Anthropic-compatible Messages API with the web_search_20250305 server tool). Returns structured results with titles, URLs, and snippets.",
      parameters: DeepSeekSearchSchema,
      execute: async (args, executeContext) => {
        const { executeDeepSeekWebSearch } = await loadDeepSeekRuntime();
        return await executeDeepSeekWebSearch(ctx, args, executeContext);
      }
    })
  };
}

export { createDeepSeekWebSearchProvider };
