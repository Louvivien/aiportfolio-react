import { Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { valuedDocuments } from "./positions.js";
import { getAnnualPerformance } from "../annualPerformanceService.js";
import { buildTagSummary, tagMetricCoverage } from "../tagSummaryService.js";

// A narrowly scoped read-only API for the owner's private ChatGPT connector.
// Never include provider URLs, tokens, arbitrary document fields or mutations.
const scalar = (value) => typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ? value : null;
const pick = (obj, keys) => Object.fromEntries(keys.map((key) => [key, scalar(obj?.[key])]));
const metrics = ["open_cost", "closed_cost", "market_value", "realized_pl", "unrealized_pl", "total_pl"];
const coverage = (record) => ({ ...pick(record, ["value", "basis", "included_lots", "missing_lots"]), issues: Array.isArray(record?.issues) ? record.issues.map(scalar).filter(x => x !== null) : [] });
const period = (record) => record ? { ...pick(record, ["basis", "gain", "percent"]), coverage: coverage(record.coverage) } : null;
function valuation(record) {
  if (!record) return null;
  return { ...pick(record, ["currency", ...metrics]), coverage: Object.fromEntries(metrics.map(key => [key, coverage(record.coverage?.[key])])), intraday: period(record.intraday), ten_day: period(record.ten_day), one_year: period(record.one_year), fx: record.fx ? pick(record.fx, ["rate", "date", "source"]) : null };
}
export function safePosition(row) {
  return { ...pick(row, ["id", "symbol", "display_name", "long_name", "quantity", "cost_price", "currency", "is_closed", "purchase_date", "closing_price", "closing_date", "current_price", "quote_date", "previous_close", "intraday_change_pct", "change_10d_pct", "change_1y_pct"]), tags: Array.isArray(row.tags) ? row.tags.map(scalar).filter(x => typeof x === "string") : [], purchase_lots: Array.isArray(row.purchase_lots) ? row.purchase_lots.map(lot => pick(lot, ["quantity", "cost_price", "purchase_date", "is_closed", "closing_price", "closing_date"])) : [], valuation: valuation(row.valuation) };
}
export function summarize(rows) {
  return Object.fromEntries(metrics.map(key => {
    const result = tagMetricCoverage(rows, key);
    return [key, { known_value_eur: result.value, missing_lots: result.missing_lots, included_lots: result.included_lots, complete: result.missing_lots === 0, issues: result.issues }];
  }));
}
const summarySnapshot = (record) => ({...pick(record,["date","known_value_eur","complete","position_count","cash_eur","total_eur","cash_date"]), missing_symbols:Array.isArray(record?.missing_symbols)?record.missing_symbols.map(scalar):[]});
function safeAnnual(row) {
  return {...pick(row,["year","currency","period_start","opening_valuation_date","as_of","status","closed","annualized_xirr","effective_return_pct","net_gain_eur","methodology"]), opening:summarySnapshot(row.opening), current:summarySnapshot(row.current), flows:pick(row.flows,["personal_deposits_eur","withdrawals_eur","promotions_eur","net_personal_eur","net_capital_eur"]), missing:Array.isArray(row.missing)?row.missing.map(scalar):[], indicative:row.indicative?{...pick(row.indicative,["annualized_xirr","effective_return_pct","net_gain_eur"]),assumptions:Array.isArray(row.indicative.assumptions)?row.indicative.assumptions.map(scalar):[]}:null};
}
function validToken(expected, received) {
  if (typeof expected !== "string" || expected.length < 32 || typeof received !== "string") return false;
  const a = Buffer.from(`Bearer ${expected}`), b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a,b);
}
export function createPortfolioConnectorRouter({ load = valuedDocuments, loadAnnual = getAnnualPerformance, token = () => process.env.PORTFOLIO_CONNECTOR_TOKEN } = {}) {
  const router = Router();
  router.use((req,res,next) => {
    res.set("Cache-Control", "no-store, private");
    if (!validToken(token(), req.get("Authorization"))) return res.status(401).json({detail:"Unauthorized"});
    if (req.method !== "GET") return res.status(405).json({detail:"Read-only connector"});
    next();
  });
  router.get("/snapshot", async (req,res) => {
    try {
      const source = await load();
      const docs = source.map(safePosition);
      res.json({schema_version:1, exported_at:new Date().toISOString(), currency:"EUR", methodology:"Lot P/L / basis with dated FX; excludes unrecorded cash, fees and dividends. Not an account return.", position_count:docs.length, possibly_truncated:docs.length>=1000, totals:summarize(source), tag_summary:buildTagSummary(source), positions:docs});
    } catch { res.status(503).json({detail:"Portfolio data unavailable"}); }
  });
  router.get("/annual/:year", async (req,res) => {
    const year = Number(req.params.year);
    if (!/^\d{4}$/.test(req.params.year) || year < 2026 || year > new Date().getFullYear()) return res.status(400).json({detail:"Unsupported year"});
    try { res.json(safeAnnual(await loadAnnual(year))); }
    catch { res.status(503).json({detail:"Annual performance unavailable"}); }
  });
  return router;
}
export default createPortfolioConnectorRouter();
