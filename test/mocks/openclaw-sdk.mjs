/**
 * Minimal stand-ins for the `openclaw/plugin-sdk/*` surface that runtime.js
 * imports. Unit tests redirect every `openclaw/plugin-sdk/*` specifier here so
 * they can run offline without an installed openclaw peer.
 *
 * Only the glue the runtime actually touches is implemented; network and cache
 * behavior is intentionally stubbed out (network helpers throw).
 */

export const buildSearchCacheKey = (...parts) => parts.join("|");

export const buildUnsupportedSearchFilterResponse = () => undefined;

export const mergeScopedSearchConfig = (searchConfig, key, pluginConfig) => {
  if (!pluginConfig) return searchConfig;
  const currentScoped =
    searchConfig?.[key] && typeof searchConfig[key] === "object" && !Array.isArray(searchConfig[key])
      ? searchConfig[key]
      : {};
  return { ...searchConfig, [key]: { ...currentScoped, ...pluginConfig } };
};

export const readCachedSearchPayload = () => undefined;

export const readConfiguredSecretString = (value) =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export const readPositiveIntegerParam = (params, key) => {
  const value = params?.[key];
  return Number.isInteger(value) && value > 0 ? value : undefined;
};

export const readProviderEnvValue = (envVars) => {
  for (const envVar of envVars) {
    const value = process.env[envVar];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
};

export const readResponseText = async () => ({ text: "" });

export const readStringParam = (params, key, options = {}) => {
  const value = params?.[key];
  if (options?.required && (typeof value !== "string" || value.length === 0)) {
    throw new Error(`${key} is required`);
  }
  return value;
};

export const resolveProviderWebSearchPluginConfig = () => undefined;

export const resolveSearchCacheTtlMs = () => 15 * 60 * 1000;

export const resolveSearchTimeoutSeconds = () => 60;

export const resolveSiteName = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
};

export const withTrustedWebSearchEndpoint = async () => {
  throw new Error("network disabled in unit tests");
};

export const wrapWebContent = (value) => value;

export const writeCachedSearchPayload = () => {};

export const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export const normalizeOptionalString = (value) => (typeof value === "string" ? value : undefined);

export const readProviderJsonObjectResponse = async () => {
  throw new Error("network disabled in unit tests");
};
