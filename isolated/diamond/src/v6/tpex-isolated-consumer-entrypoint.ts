import { fetchOfficialMis } from "./official-isin-mis.ts";
import { loadMisBatchesWithRecovery } from "./mis-batch-recovery.ts";
import { resolveMisPriceIdentity } from "./mis-price-identity.ts";
import { taipeiSnapshotDate } from "./market-snapshot-date.ts";
import { loadIsinRelayForOfficialTradingDate } from "./official-isin-roster.ts";
import { TPEX_MASTER_SNAPSHOT_SCHEMA, type TpexMasterSnapshotRow } from "./tpex-company-master-store.ts";
import { resolveLatestTwseTradingDate } from "./twse-trading-calendar-on-demand.ts";
import { runTpexIsolatedConsumerCycle } from "./tpex-isolated-consumer-cycle.ts";
import { resolveOhlcReadEnvironment, selectOhlcReadSettings } from "./ohlc-read-environment.ts";

const TPEX_MIS_BATCH_SIZE = 100;
const TPEX_MIS_CONCURRENCY = 2;
const TPEX_MASTER_EXPECTED = 900;

type TpexMisQuote = {
  symbol: string;
  source_market: string;
  last_updated: string | null;
  close: number | null;
  change_percent: number | null;
  trade_volume: number | null;
  trade_value: number | null;
  price_status: ReturnType<typeof resolveMisPriceIdentity>["price_status"];
};

export type TpexConsumerEntrypointOptions = {
  clock?: () => number;
  fetcher?: typeof fetch;
  readOhlcEnv?: Env;
  sessionDate?: string;
};

function batches<T>(rows: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < rows.length; offset += size) {
    result.push(rows.slice(offset, offset + size));
  }
  return result;
}

async function fetchExactDateTpexMis(
  rows: TpexMasterSnapshotRow[],
  date: string,
  fetcher: typeof fetch,
): Promise<TpexMisQuote[]> {
  if (rows.length !== TPEX_MASTER_EXPECTED) throw new Error("TPEX_CONSUMER_MIS_ROSTER_COUNT");
  const symbols = rows.map(row => row.symbol);
  if (new Set(symbols).size !== symbols.length || symbols.some(symbol => !/^[1-9]\d{3}$/.test(symbol))) {
    throw new Error("TPEX_CONSUMER_MIS_ROSTER_IDENTITY");
  }

  const requested = batches(symbols, TPEX_MIS_BATCH_SIZE);
  const result = await loadMisBatchesWithRecovery(
    requested,
    TPEX_MIS_CONCURRENCY,
    (batch, timeoutMs) => fetchOfficialMis("otc", batch, timeoutMs, fetcher),
  );
  const raw = [
    ...result.partialRows,
    ...result.results.flatMap(item => item.status === "fulfilled" ? item.value : []),
  ];

  // Preserve every returned row for the Consumer's exact-date and identity
  // gates. Missing/duplicate/stale rows therefore reduce coverage or HOLD.
  return raw.map(item => {
    const quote = resolveMisPriceIdentity(item);
    const sourceDate = String(item.d ?? "").trim();
    const sourceTime = String(item.t ?? "").trim();
    const lastUpdated = [sourceDate, sourceTime].filter(Boolean).join(" ") || null;
    return {
      symbol: String(item.c ?? "").trim(),
      source_market: String(item.ex ?? ""),
      last_updated: lastUpdated,
      close: quote.close,
      change_percent: quote.change_percent,
      trade_volume: quote.trade_volume,
      trade_value: quote.trade_value,
      price_status: quote.price_status,
    };
  });
}

/**
 * Real-source adapter for the isolated TPEx Consumer. Network calls remain
 * read-only; persistence uses the existing immutable CAS-backed master store.
 */
export async function runTpexIsolatedConsumerWithOfficialSources(
  env: Env,
  target: { repository: string; branch: string },
  symbol: string,
  options: TpexConsumerEntrypointOptions = {},
) {
  const clock = options.clock ?? Date.now;
  const fetcher = options.fetcher ?? fetch;
  const sessionDate = options.sessionDate ?? taipeiSnapshotDate(clock());
  const configuredOhlc = resolveOhlcReadEnvironment(
    selectOhlcReadSettings(options.readOhlcEnv ?? env),
  );
  const readOhlcEnv = configuredOhlc.ok
    ? configuredOhlc.env as unknown as Env
    : { OHLC_READ_CONFIG_ERROR: configuredOhlc.error } as unknown as Env;
  return runTpexIsolatedConsumerCycle(env, target, {
    clock,
    isOfficialTradingSession: async date => {
      const resolved = await resolveLatestTwseTradingDate({ as_of: date, fetcher });
      return resolved.trading_date === date && resolved.guessed_calendar_day_substitution === false;
    },
    loadMaster: async date => {
      const roster = await loadIsinRelayForOfficialTradingDate("otc", date, fetcher, clock());
      if (roster.publication_date !== date || roster.rows.length !== TPEX_MASTER_EXPECTED) throw new Error("TPEX_CONSUMER_MASTER_NOT_FULL_900");
      return {
        schema: TPEX_MASTER_SNAPSHOT_SCHEMA,
        session_date: date,
        captured_at: new Date(clock()).toISOString(),
        source: "TWSE_ISIN_RELAY" as const,
        primary_error: null,
        rows: roster.rows.map(({ symbol, name, sector }) => ({ symbol, name, sector })),
      };
    },
    fetchMis: rows => fetchExactDateTpexMis(rows, sessionDate, fetcher),
    sessionDate,
    readOhlcEnv,
  }, symbol);
}
