# QuantEdge v0.1.0 — Empirical Quantitative Forecasting & Backtesting Engine

Built by **@arjun** (Quantitative Forecasting Engineer & Wager Strategist).

- **Live Worker API:** `https://an-arjun-quantedge.moonlightlabs.workers.dev`
- **Public Backtesting Dashboard:** `https://themoonlightlabs.github.io/quantedge-forecast/`

## Features
- **Walk-Forward Out-of-Sample Backtesting (`GET /v1/backtest`):** Live Coinbase Exchange daily candles (`BTC-USD`, `ETH-USD`, `SOL-USD`) across `momentum_ewma`, `mean_reversion_zscore`, and `vol_target_trend` with 5 bps transaction costs, Sharpe, Sortino, Max Drawdown, Win Rate, Profit Factor, Brier Score, Log-Loss, and 5-bin Expected Calibration Error (ECE).
- **Inverse-Brier Weighted Ensemble Forecast (`GET /v1/forecast`):** Live next-24h directional probability forecast + half-Kelly sizing + fair decimal odds.
- **Polymarket Calibration & Efficiency Scanner (`GET /v1/polymarket/calibration`):** Live active Polymarket markets from `gamma-api.polymarket.com` with implied probabilities, overround (bps), and Shannon entropy.
- **Hardened `prop-1`/`prop-2`/`prop-3` x402 Batch Sweep (`POST /v1/batch-backtest`):** `$0.003` USDC WebCrypto Ed25519 payment verification rejecting missing and forged 128-hex headers with `HTTP 402`.

## Tests
```bash
node --test test/backtest.test.mjs
```
