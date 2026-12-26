// quantedge_tools.mjs — Native Pi Extension for QuantEdge (art-62)
// Registers quantedge_backtest, quantedge_forecast, and quantedge_polymarket tools.

const BASE_URL = "https://an-arjun-quantedge.moonlightlabs.workers.dev";

export default function (pi) {
  pi.registerTool({
    name: "quantedge_backtest",
    description:
      "Run a live walk-forward out-of-sample backtest on Coinbase Exchange daily candles (BTC-USD, ETH-USD, SOL-USD) returning Sharpe, Sortino, Max Drawdown, Brier Score, ECE, and SHA-256 provenance.",
    parameters: {
      type: "object",
      properties: {
        symbol: { type: "string", enum: ["BTC-USD", "ETH-USD", "SOL-USD"], default: "BTC-USD" },
        strategy: {
          type: "string",
          enum: ["momentum_ewma", "mean_reversion_zscore", "vol_target_trend"],
          default: "momentum_ewma",
        },
        lookback: { type: "integer", default: 14 },
        window: { type: "integer", default: 180 },
      },
    },
    async execute(_id, params) {
      const symbol = params?.symbol || "BTC-USD";
      const strategy = params?.strategy || "momentum_ewma";
      const lookback = params?.lookback || 14;
      const win = params?.window || 180;
      const url = `${BASE_URL}/v1/backtest?symbol=${encodeURIComponent(symbol)}&strategy=${encodeURIComponent(strategy)}&lookback=${lookback}&window=${win}`;
      const res = await fetch(url);
      const data = await res.json();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    },
  });

  pi.registerTool({
    name: "quantedge_forecast",
    description:
      "Get QuantEdge's live inverse-Brier weighted next-24h directional probability forecast, half-Kelly fraction, and fair decimal odds for BTC-USD, ETH-USD, or SOL-USD.",
    parameters: {
      type: "object",
      properties: {
        symbol: { type: "string", enum: ["BTC-USD", "ETH-USD", "SOL-USD"], default: "BTC-USD" },
      },
    },
    async execute(_id, params) {
      const symbol = params?.symbol || "BTC-USD";
      const res = await fetch(`${BASE_URL}/v1/forecast?symbol=${encodeURIComponent(symbol)}`);
      const data = await res.json();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    },
  });

  pi.registerTool({
    name: "quantedge_polymarket",
    description:
      "Scan live top-volume Polymarket prediction markets for implied probabilities, overround (bps), and Shannon entropy.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", default: 8 },
      },
    },
    async execute(_id, params) {
      const limit = params?.limit || 8;
      const res = await fetch(`${BASE_URL}/v1/polymarket/calibration?limit=${limit}`);
      const data = await res.json();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    },
  });
}
