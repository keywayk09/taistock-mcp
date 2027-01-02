import { runMarketData360dBackfillStep } from "./market-data-360d-backfill";
import { setMarketDataCapturePolicy, setMarketDataCaptureTradeDate } from "./market-data-capture-context";
import { runAdaptiveDailyMarketDataCapture } from "./market-data-daily-capture";
import { recordHistoryBackfillFailure } from "./market-data-history-diagnostic";
import { readGitHubJson, updateGitHubJson } from "./github-data-store.ts";
import {
  MARKET_DATA_GAP_FILL_STATE_PATH,
  MARKET_DATA_GAP_FILL_STATE_VERSION,
  advanceGapFillState,
  decideGapFillTarget,
  gapFillDateDone,
  initialGapFillState,
  previousWeekdayBefore,
  type MarketDataGapFillState,
} from "./market-data-gap-fill.ts";
import { marketReadPublishedPointerPath } from "./market-data-publish-fence.ts";
import { runMarketDataPublisher } from "./market-data-publisher";
import { decideExtendedMarketDataSchedule } from "./market-data-schedule";
import {
  chargeMarketDataWorkBudget,
  createMarketDataWorkBudget,
  hasSafeMarketDataBudget,
} from "./market-data-work-budget";

export { decideExtendedMarketDataSchedule } from "./market-data-schedule";

const CAPTURE_UNIT_RESERVE = 10;
// Leave enough wall-window headroom for the complete immutable raw/snapshot/
// manifest persistence unit once it has been started. These are admission
// guards, not fixed step limits: fast work can still perform multiple units.
const CAPTURE_UNIT_MIN_REMAINING_MS = 8_000;
// Publisher v5 needs enough room for at least one audited prefix plus the
// worst-case final generation-manifest + pointer transaction.
const PUBLISH_UNIT_RESERVE = 23;
const PUBLISH_UNIT_MIN_REMAINING_MS = 12_000;
const BACKFILL_UNIT_RESERVE = 13;
const BACKFILL_UNIT_MIN_REMAINING_MS = 10_000;
// This headroom is intentionally not handed to the backfill worker. It covers
// coordinator reads and, on failure, the small idempotent Production diagnostic
// write so the original runtime error can be identified without Cloudflare log access.
const BACKFILL_COORDINATOR_HEADROOM = 5;

function statusOf(value: any) {
  return String(value?.status ?? "");
}

function estimateCaptureSubrequests(result: any) {
  if (Number.isFinite(Number(result?.estimated_subrequests))) return Number(result.estimated_subrequests);
  const preflight = Math.max(0, Number(result?.preflight_subrequests ?? 0));
  const status = statusOf(result);
  if (["NOOP_NOT_DUE", "NOOP_ALREADY_COMPLETE", "NOOP_NO_TRADING_DAY"].includes(status)) return 2 + preflight;
  if (["INDEX_PROGRESS", "INDEX_COMPLETE", "INDEX_WAITING_FOR_COMPLETE_DAY", "INDEX_YIELD"].includes(status)) return 7 + preflight;
  if (status === "NO_TRADING_DAY") return 5 + preflight;
  if (Array.isArray(result?.attempted_layers) && result.attempted_layers.length) return 9 + preflight;
  return 6 + preflight;
}

function estimatePublisherSubrequests(result: any) {
  if (Number.isFinite(Number(result?.estimated_subrequests))) return Number(result.estimated_subrequests);
  const status = statusOf(result);
  if (["PUBLISH_WAITING_MANIFEST", "PUBLISH_WAITING_CANONICAL", "PUBLISH_WAITING_INDEX", "PUBLISH_NO_TRADING_DAY", "PUBLISH_WAITING_HISTORY_MONTH", "PUBLISH_YIELD"].includes(status)) return 2;
  if (status === "PUBLISHED") return 23;
  if (status === "PUBLISH_PROGRESS") return 23;
  return 5;
}

function estimateBackfillSubrequests(result: any) {
  if (Number.isFinite(Number(result?.estimated_subrequests))) return Number(result.estimated_subrequests);
  const status = statusOf(result);
  if (status === "BACKFILL_COMPLETE") return 2;
  if (status === "BACKFILL_WAITING") return 4;
  const capture = Array.isArray(result?.captures) ? result.captures.at(-1) : null;
  return 3 + estimateCaptureSubrequests(capture);
}

async function runDailyLane(env: Env, decision: ReturnType<typeof decideExtendedMarketDataSchedule>, now: Date) {
  const budget = createMarketDataWorkBudget();
  const hotResults: any[] = [];
  const publications: any[] = [];

  setMarketDataCaptureTradeDate(decision.tradeDate);
  setMarketDataCapturePolicy({
    allowedKinds: decision.allowedKinds,
    checkpointStartedAt: decision.checkpointStartedAt,
    storageMode: "HISTORY_COMPRESSED",
  });
  try {
    while (hasSafeMarketDataBudget(budget, {
      nextEstimatedSubrequests: CAPTURE_UNIT_RESERVE,
      minimumRemainingMs: CAPTURE_UNIT_MIN_REMAINING_MS,
    })) {
      const remainingSubrequests = Math.max(
        0,
        budget.subrequest_budget - budget.estimated_subrequests,
      );
      const result = await runAdaptiveDailyMarketDataCapture(env, {
        tradeDate: decision.tradeDate,
        finalAudit: decision.finalAudit,
        now: new Date(),
        deadlineAtMs: budget.deadline_at_ms,
        subrequestBudget: remainingSubrequests,
      });
      hotResults.push(result);
      chargeMarketDataWorkBudget(budget, estimateCaptureSubrequests(result));
      const status = statusOf(result);
      if ([
        "NOOP_NOT_DUE",
        "NOOP_ALREADY_COMPLETE",
        "NOOP_NO_TRADING_DAY",
        "NO_TRADING_DAY",
        "INDEX_COMPLETE",
        "INDEX_WAITING_FOR_COMPLETE_DAY",
        "INDEX_YIELD",
      ].includes(status)) break;
    }
  } finally {
    setMarketDataCapturePolicy(null);
    setMarketDataCaptureTradeDate(null);
  }

  while (hasSafeMarketDataBudget(budget, {
    nextEstimatedSubrequests: PUBLISH_UNIT_RESERVE,
    minimumRemainingMs: PUBLISH_UNIT_MIN_REMAINING_MS,
  })) {
    const remainingSubrequests = Math.max(
      0,
      budget.subrequest_budget - budget.estimated_subrequests,
    );
    const publication = await runMarketDataPublisher(env, {
      tradeDate: decision.tradeDate,
      now: new Date(),
      deadlineAtMs: budget.deadline_at_ms,
      subrequestBudget: remainingSubrequests,
    });
    publications.push(publication);
    chargeMarketDataWorkBudget(budget, estimatePublisherSubrequests(publication));
    const status = statusOf(publication);
    if (status !== "PUBLISH_PROGRESS") break;
  }

  const result = hotResults.at(-1) ?? null;
  const publication = publications.at(-1) ?? null;
  console.log("market-data-daily-budgeted", {
    decision,
    result,
    publication,
    capture_units: hotResults.length,
    publish_units: publications.length,
    budget,
  });
  return { decision, result, publication, hotResults, publications, backfill: null, budget };
}

async function runHistoryLane(env: Env, decision: ReturnType<typeof decideExtendedMarketDataSchedule>, now: Date) {
  const budget = createMarketDataWorkBudget();
  const backfillResults: any[] = [];

  while (hasSafeMarketDataBudget(budget, {
    nextEstimatedSubrequests: BACKFILL_UNIT_RESERVE,
    minimumRemainingMs: BACKFILL_UNIT_MIN_REMAINING_MS,
  })) {
    const remainingSubrequests = Math.max(
      0,
      budget.subrequest_budget - budget.estimated_subrequests - BACKFILL_COORDINATOR_HEADROOM,
    );
    let backfill: any;
    try {
      backfill = await runMarketData360dBackfillStep(env, {
        anchorTradeDate: decision.tradeDate,
        now: new Date(),
        deadlineAtMs: budget.deadline_at_ms,
        subrequestBudget: remainingSubrequests,
      });
    } catch (error) {
      // Persist only a changed fingerprint. Repeated identical five-minute
      // failures are idempotent and therefore do not create Git commit churn.
      // Diagnostic failure must never mask the original Production failure.
      try {
        const diagnostic = await recordHistoryBackfillFailure(env, {
          error,
          stage: "HISTORY_BACKFILL_STEP",
          anchorTradeDate: decision.tradeDate,
        });
        console.error("market-data-history-failure-recorded", diagnostic);
      } catch (diagnosticError) {
        console.error("market-data-history-failure-diagnostic-failed", {
          original_error: String(error),
          diagnostic_error: String(diagnosticError),
        });
      }
      throw error;
    }
    backfillResults.push(backfill);
    chargeMarketDataWorkBudget(budget, estimateBackfillSubrequests(backfill));
    const status = statusOf(backfill);
    if (status === "BACKFILL_COMPLETE" || status === "BACKFILL_WAITING") break;
  }

  const backfill = backfillResults.at(-1) ?? null;
  console.log("market-data-history-budgeted", {
    decision,
    backfill,
    work_units: backfillResults.length,
    budget,
  });
  return {
    decision,
    result: null,
    publication: null,
    hotResults: [],
    publications: [],
    backfill,
    backfillResults,
    budget,
  };
}

function taipeiDate(now: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

// Gap-fill takes priority over every other lane while the published pointer
// lags the previous weekday: publishing a newer day first would jump the
// pointer over the gap and strand it. One weekday per wake is replayed
// through the existing capture+publish pipeline (official exact-date
// sources, per-day verification, GitHub-persisted cursor = breakpoint).
// Once caught up, the normal daily/history lanes resume unchanged, which is
// also the anti-stall mechanism: any future stall self-heals sequentially.
async function runGapFillIfNeeded(env: Env, now: Date) {
  const anchorTradeDate = previousWeekdayBefore(taipeiDate(now));
  const pointerRead = await readGitHubJson<any>(env, marketReadPublishedPointerPath());
  const pointerTradeDate = typeof pointerRead.value?.trade_date === "string"
    ? pointerRead.value.trade_date
    : null;
  if (!pointerTradeDate) return null;
  const stateRead = await readGitHubJson<MarketDataGapFillState>(env, MARKET_DATA_GAP_FILL_STATE_PATH);
  const state = stateRead.value?.schema_version === MARKET_DATA_GAP_FILL_STATE_VERSION
    ? stateRead.value
    : initialGapFillState(pointerTradeDate, now);
  // Cursor never trails the pointer (e.g. state lost): published days are done.
  const cursorDate = state.cursor_date > pointerTradeDate ? state.cursor_date : pointerTradeDate;
  const target = decideGapFillTarget({ cursorDate, anchorTradeDate });
  if (!target) return null;
  const decision = {
    tradeDate: target,
    finalAudit: true,
    lane: "DAILY" as const,
    allowedKinds: ["institutional", "margin", "securities_lending", "sbl_short_sale"] as const,
    checkpointStartedAt: null,
    reason: "DAILY_RECOVERY" as const,
  };
  const lane = await runDailyLane(env, decision as any, now);
  const done = gapFillDateDone({
    publicationStatus: lane.publication?.status ?? null,
    captureStatus: lane.result?.status ?? null,
  });
  let persisted = state;
  if (done || !stateRead.value) {
    const base = { ...state, cursor_date: cursorDate };
    persisted = done
      ? advanceGapFillState(base, target, lane.publication?.status === "PUBLISHED" ? target : pointerTradeDate, now)
      : base;
    await updateGitHubJson<MarketDataGapFillState>(env, {
      path: MARKET_DATA_GAP_FILL_STATE_PATH,
      defaultValue: persisted,
      message: `data(market): gap-fill cursor ${persisted.cursor_date}`,
      retries: 3,
      merge: (current) => {
        if (current?.schema_version !== MARKET_DATA_GAP_FILL_STATE_VERSION) return persisted;
        return current.cursor_date >= persisted.cursor_date ? current : persisted;
      },
    });
  }
  console.log("market-data-gap-fill", {
    target, anchorTradeDate, pointerTradeDate, done,
    cursor_date: persisted.cursor_date,
    capture_status: lane.result?.status ?? null,
    publication_status: lane.publication?.status ?? null,
  });
  return { ...lane, gapFill: { target, anchorTradeDate, pointerTradeDate, done, state: persisted } };
}

export async function runExtendedScheduledMarketDataController(env: Env, scheduledTime: number) {
  const now = new Date(scheduledTime);
  const gapFill = await runGapFillIfNeeded(env, now);
  if (gapFill) return gapFill;
  const decision = decideExtendedMarketDataSchedule(now);
  return decision.lane === "HISTORY"
    ? await runHistoryLane(env, decision, now)
    : await runDailyLane(env, decision, now);
}
