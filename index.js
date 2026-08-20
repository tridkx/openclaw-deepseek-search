import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createDeepSeekWebSearchProvider } from "./provider.js";

export default definePluginEntry({
  id: "deepseek-search",
  name: "DeepSeek Native Search",
  description:
    "DeepSeek-backed web_search provider via the Anthropic-compatible Messages API native web_search tool",
  register(api) {
    api.registerWebSearchProvider(createDeepSeekWebSearchProvider());
  }
});
