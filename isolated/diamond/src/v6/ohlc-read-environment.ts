type AnyEnv = Record<string, unknown>;
const RESOLVED_OHLC_READ_ENV = Symbol("resolved-ohcl-read-env");

export const OHLC_READ_REPOSITORY_IDENTITY = "keywayk09/tv-papertrader";
export const OHLC_READ_BRANCH_IDENTITY = "main";

export type OhlcReadEnvironmentResolution =
  | { ok: true; env: AnyEnv }
  | { ok: false; error: string };

function text(env: AnyEnv, key: string) {
  return String(env[key] ?? "").trim();
}

/** Select only the explicit OHLC read bindings from a multi-purpose Worker env. */
export function selectOhlcReadSettings(source: unknown): AnyEnv {
  const env = source !== null && typeof source === "object" ? source as AnyEnv : {};
  return {
    OHLC_READ_GITHUB_REPO: env.OHLC_READ_GITHUB_REPO,
    OHLC_READ_GITHUB_BRANCH: env.OHLC_READ_GITHUB_BRANCH,
    OHLC_READ_GITHUB_TOKEN: env.OHLC_READ_GITHUB_TOKEN,
    GITHUB_DATA_TOKEN: env.GITHUB_DATA_TOKEN,
    GITHUB_TOKEN: env.GITHUB_TOKEN,
    FUGLE_API_KEY: env.FUGLE_API_KEY,
    OHLC_READ_SERVICE: env.OHLC_READ_SERVICE,
    __GITHUB_DATA_MEMORY: env.__GITHUB_DATA_MEMORY,
    OHLC_READ_CONFIG_ERROR: env.OHLC_READ_CONFIG_ERROR,
  };
}

/**
 * Build a least-privilege GitHub read environment from dedicated OHLC bindings.
 * Diamond's canonical-data repo/branch/token are intentionally never copied.
 */
export function resolveOhlcReadEnvironment(source: unknown): OhlcReadEnvironmentResolution {
  if (source !== null && typeof source === "object" && (source as AnyEnv as any)[RESOLVED_OHLC_READ_ENV] === true) {
    return { ok: true, env: source as AnyEnv };
  }
  const env = selectOhlcReadSettings(source);
  const priorError = text(env, "OHLC_READ_CONFIG_ERROR");
  if (priorError) return { ok: false, error: priorError };
  if (env.OHLC_READ_SERVICE && typeof (env.OHLC_READ_SERVICE as AnyEnv).readOhlc === "function") {
    return { ok: true, env: { OHLC_READ_SERVICE: env.OHLC_READ_SERVICE } };
  }
  const repository = text(env, "OHLC_READ_GITHUB_REPO");
  const branch = text(env, "OHLC_READ_GITHUB_BRANCH");
  const token = text(env, "OHLC_READ_GITHUB_TOKEN");

  if (!repository) return { ok: false, error: "OHLC_READ_REPO_NOT_CONFIGURED" };
  if (repository !== OHLC_READ_REPOSITORY_IDENTITY) {
    return { ok: false, error: "OHLC_READ_REPOSITORY_IDENTITY_MISMATCH" };
  }
  if (!branch) return { ok: false, error: "OHLC_READ_BRANCH_NOT_CONFIGURED" };
  if (branch !== OHLC_READ_BRANCH_IDENTITY) {
    return { ok: false, error: "OHLC_READ_BRANCH_IDENTITY_MISMATCH" };
  }
  if (!token) return { ok: false, error: "OHLC_READ_TOKEN_NOT_CONFIGURED" };

  const diamondWriteTokens = [text(env, "GITHUB_DATA_TOKEN"), text(env, "GITHUB_TOKEN")].filter(Boolean);
  if (diamondWriteTokens.includes(token)) {
    return { ok: false, error: "OHLC_READ_TOKEN_REUSES_DIAMOND_TOKEN" };
  }

  // Pass only the dedicated read credential and fixed source identity to the
  // existing GitHubDataStore. Keep Fugle's independent market-data read key,
  // if present; never forward GitHub's general-purpose token.
  const readEnv: AnyEnv = {
    GITHUB_DATA_REPO: repository,
    GITHUB_DATA_BRANCH: branch,
    GITHUB_DATA_TOKEN: token,
  };
  const fugleKey = text(env, "FUGLE_API_KEY");
  if (fugleKey) readEnv.FUGLE_API_KEY = fugleKey;
  if (env.OHLC_READ_SERVICE && typeof env.OHLC_READ_SERVICE === "object") {
    readEnv.OHLC_READ_SERVICE = env.OHLC_READ_SERVICE;
  }
  // Keep the in-memory data adapter available only to local contract tests.
  if (env.__GITHUB_DATA_MEMORY instanceof Map) readEnv.__GITHUB_DATA_MEMORY = env.__GITHUB_DATA_MEMORY;
  Object.defineProperty(readEnv, RESOLVED_OHLC_READ_ENV, { value: true });

  return { ok: true, env: readEnv };
}
