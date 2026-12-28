/** Compact candle-structure and indicator reads used by ETI Advanced Intelligence. */

export type NullableNumber = number | null;
export type CandleRow = readonly unknown[];
export type DataRecord = Record<string, unknown>;

export interface StructureOptions {
  swingLookback?: number;
}

export interface StructureEvent extends DataRecord {
  type: string;
  direction?: string;
  level?: number;
  index?: number;
  reason?: string;
  lower?: number;
  upper?: number;
}

export interface StructureResult {
  status: "ok" | "insufficient_data";
  bars: number;
  events: StructureEvent[];
  note?: string;
  lastClose?: number;
  lastSwingHigh?: { type: "swing_high"; index: number; price: number } | null;
  lastSwingLow?: { type: "swing_low"; index: number; price: number } | null;
  trend?: string;
  method?: string;
}

export interface IndicatorResult {
  status: "ok" | "insufficient_data";
  count?: number;
  rsi14?: number;
  macdApprox?: number;
  macdSignalApprox?: number;
  macdHistogramApprox?: number;
  atr14?: number;
  volumeRatio?: number | null;
  sma20?: number;
  sma50?: number | null;
  close?: number;
  notes?: string[];
}

const num = (value: unknown): NullableNumber => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function validCandleRows(candles: readonly CandleRow[], limit: number): number[][] {
  return candles
    .filter((row): row is readonly unknown[] =>
      Array.isArray(row) && row.length >= 6 && row.slice(0, 6).every(value => num(value) !== null))
    .slice(-limit)
    .map(row => row.slice(0, 6).map(value => num(value) as number));
}

export function analyzeStructure(candles: readonly CandleRow[] = [], options: StructureOptions = {}): StructureResult {
  const rows = validCandleRows(candles, 500);
  if (rows.length < 8) {
    return { status: "insufficient_data", bars: rows.length, events: [], note: "At least eight valid OHLCV candles are needed for this basic structure pass." };
  }

  const events: StructureEvent[] = [];
  const look = Math.min(20, Math.max(3, Math.floor(num(options.swingLookback) ?? 5)));
  const swings: Array<{ type: "swing_high"; index: number; price: number } | { type: "swing_low"; index: number; price: number }> = [];

  for (let index = look; index < rows.length - look; index++) {
    const high = rows[index][2], low = rows[index][3];
    if (rows.slice(index - look, index).every(row => row[2] < high) && rows.slice(index + 1, index + look + 1).every(row => row[2] <= high)) {
      swings.push({ type: "swing_high", index, price: high });
    }
    if (rows.slice(index - look, index).every(row => row[3] > low) && rows.slice(index + 1, index + look + 1).every(row => row[3] >= low)) {
      swings.push({ type: "swing_low", index, price: low });
    }
  }

  const latest = rows[rows.length - 1];
  const close = latest[4];
  const highs = swings.filter(swing => swing.type === "swing_high");
  const lows = swings.filter(swing => swing.type === "swing_low");
  const lastHigh = highs[highs.length - 1];
  const lastLow = lows[lows.length - 1];

  if (lastHigh && close > lastHigh.price) events.push({ type: "BOS", direction: "bullish", level: lastHigh.price, index: rows.length - 1, reason: "Latest close exceeded the last confirmed swing high." });
  if (lastLow && close < lastLow.price) events.push({ type: "BOS", direction: "bearish", level: lastLow.price, index: rows.length - 1, reason: "Latest close fell below the last confirmed swing low." });
  if (lastHigh && latest[2] > lastHigh.price && close < lastHigh.price) events.push({ type: "liquidity_sweep", direction: "bearish", level: lastHigh.price, reason: "Wick exceeded swing high and closed back below; confirmation remains candle-based." });
  if (lastLow && latest[3] < lastLow.price && close > lastLow.price) events.push({ type: "liquidity_sweep", direction: "bullish", level: lastLow.price, reason: "Wick fell below swing low and closed back above." });

  for (let index = 2; index < rows.length; index++) {
    if (rows[index][3] > rows[index - 2][2]) events.push({ type: "FVG", direction: "bullish", lower: rows[index - 2][2], upper: rows[index][3], index });
    if (rows[index][2] < rows[index - 2][3]) events.push({ type: "FVG", direction: "bearish", lower: rows[index][2], upper: rows[index - 2][3], index });
  }

  const trend = lastHigh && lastLow
    ? close > lastHigh.price ? "bullish_break" : close < lastLow.price ? "bearish_break" : "range/inside"
    : "undetermined";

  return {
    status: "ok",
    bars: rows.length,
    lastClose: close,
    lastSwingHigh: lastHigh ?? null,
    lastSwingLow: lastLow ?? null,
    trend,
    events: events.slice(-10),
    method: "Basic swing/BOS/sweep/FVG heuristic; not a substitute for ETI multi-timeframe or Institutional Market Intelligence."
  };
}

export function analyzeIndicators(candles: readonly CandleRow[] = []): IndicatorResult {
  const rows = validCandleRows(candles, 250);
  const closes = rows.map(row => row[4]);
  if (closes.length < 30) return { status: "insufficient_data", count: closes.length };

  const average = (values: readonly number[]): number => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const sma = (period: number): number => average(closes.slice(-period));
  const changes = closes.slice(1).map((value, index) => value - closes[index]);
  const recentChanges = changes.slice(-14);
  const gains = recentChanges.map(change => Math.max(change, 0));
  const losses = recentChanges.map(change => Math.max(-change, 0));
  const averageGain = average(gains), averageLoss = average(losses);
  const rs = averageLoss === 0 ? (averageGain === 0 ? 0 : Infinity) : averageGain / averageLoss;
  const rsi = averageGain === 0 && averageLoss === 0 ? 50 : 100 - 100 / (1 + rs);

  const ema = (values: readonly number[], period: number): number[] => {
    const multiplier = 2 / (period + 1);
    const output: number[] = [];
    let previous: number | null = null;
    for (const value of values) {
      previous = previous === null ? value : value * multiplier + previous * (1 - multiplier);
      output.push(previous);
    }
    return output;
  };

  const fast = ema(closes, 12), slow = ema(closes, 26);
  const macdSeries = fast.map((value, index) => value - slow[index]);
  const signalSeries = ema(macdSeries, 9);
  const macd = macdSeries[macdSeries.length - 1];
  const signal = signalSeries[signalSeries.length - 1];
  const histogram = macd - signal;
  const recentRows = rows.slice(-14);
  const tr = recentRows.map((row, index) => {
    if (index === 0) return row[2] - row[3];
    const previousClose = recentRows[index - 1][4];
    return Math.max(row[2] - row[3], Math.abs(row[2] - previousClose), Math.abs(row[3] - previousClose));
  });
  const atr = average(tr);
  const volumeAverage = average(rows.slice(-20).map(row => row[5]));
  const volume = rows[rows.length - 1][5];
  const volumeRatio = volumeAverage ? volume / volumeAverage : null;

  return {
    status: "ok",
    rsi14: Number(rsi.toFixed(2)),
    macdApprox: Number(macd.toPrecision(8)),
    macdSignalApprox: Number(signal.toPrecision(8)),
    macdHistogramApprox: Number(histogram.toPrecision(8)),
    atr14: Number(atr.toPrecision(8)),
    volumeRatio: volumeRatio === null ? null : Number(volumeRatio.toFixed(3)),
    sma20: Number(sma(20).toPrecision(8)),
    sma50: closes.length >= 50 ? Number(sma(50).toPrecision(8)) : null,
    close: closes[closes.length - 1],
    notes: [
      "Approximate compact calculations for display only; ETI's existing indicator modules are authoritative.",
      "This RSI/MACD approximation is not the canonical ETI indicator implementation."
    ]
  };
}
