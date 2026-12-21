import test from 'node:test';
import assert from 'node:assert/strict';
import { cashEntries, projectCash } from '../src/annualCash.js';
import { calculatePersonalPerformance } from '../src/personalPerformance.js';
import { planSale } from '../src/salePlan.js';

const today = '2026-12-21';
const date = '2026-11-19';
const purchase = { symbol: 'ABC', quantity: 3, cost_price: 75.66, purchase_date: date };
const prices = { ABC: { currency: 'EUR' } };
const deposit = { id: 'one', date, amount_cents: 22698, direction: 'deposit', currency: 'EUR',
  external_to_combined_scope: true, date_confirmed: true };
const input = { current_cash_date: '2026-10-14', current_cash_eur: 296.28, opening_cash_eur: 296.28,
  performance_scope: { excluded_symbols: ['SOXL'], excluded_flow_accounts: ['Alpaca'] },
  scope_complete: true, transfers_reviewed: true, flow_history_complete: true, dated_movements: [deposit] };
const state = { _id: 2026, input };
const cash = (docs, flows) => projectCash({ ...state, input: { ...input, dated_movements: flows } }, docs, today, prices, []);

test('a funded purchase leaves cash unchanged and only the market gain contributes to performance', () => {
  const projection = cash([purchase], [deposit]);
  assert.equal(projection.balance_eur, 296.28);
  assert.deepEqual(projection.entries.map(e => e.delta_eur), [-226.98, 226.98]);
  const snapshot = value => ({ complete: true, known_value_eur: value });
  const report = calculatePersonalPerformance({ ...input, current_cash_eur: projection.balance_eur, current_cash_date: today },
    snapshot(1000), snapshot(1256.98), today, 2026, { projection });
  assert.equal(report.flows.movements.length, 1);
  assert.ok(Math.abs(report.indicative.net_gain_eur - 30) < 1e-8);
  assert.equal(report.net_gain_eur, null);
});

test('funding edits, removal, scope and promotions are recomputed from one balance', () => {
  assert.equal(cash([purchase], []).balance_eur, 69.30);
  const other = (id, fields) => ({ ...deposit, id, ...fields });
  const flows = [other('a', { amount_cents: 10000 }), other('b', { direction: 'withdrawal', amount_cents: 1500 }),
    other('c', { direction: 'promotion', amount_cents: 500 }), other('d', { external_to_combined_scope: false }),
    other('e', { account: 'Alpaca' }), other('f', { date: '2026-10-14' })];
  assert.equal(cash([purchase, { ...purchase, symbol: 'SOXL' }], flows).balance_eur, 159.30);
  assert.equal(cash([], [deposit]).balance_eur, 523.26);
});

test('partial sales preserve the original purchase once, even when it predates the cash reference', () => {
  const sale = planSale(purchase, { quantity: 0.4, date: today, price: 90, sale_id: 'p' }, today);
  const doc = { ...purchase, purchase_lots: sale.purchase_lots };
  assert.equal(cash([doc], [deposit]).balance_eur, 332.28);
  assert.equal(cash([{ ...doc, purchase_lots: sale.purchase_lots.map(l => ({ ...l, purchase_date: '2025-01-01' })) }], []).balance_eur, 332.28);
});

test('confirmation includes known same-day movements, only subsequent changes affect cash', () => {
  const confirmed = { ...state, input: { ...input, current_cash_date: date }, cash_day_entries: cashEntries([purchase], input, date, date).entries };
  assert.equal(projectCash(confirmed, [purchase], today, prices, []).entries.length, 0);
  assert.equal(projectCash(confirmed, [{ ...purchase, quantity: 2 }], today, prices, []).balance_eur, 371.94);
  assert.equal(projectCash(confirmed, [], today, prices, []).balance_eur, 523.26);
});

test('foreign trade uses the trade date rate, missing FX, invalid data and shortfalls stop the estimate', () => {
  const usd = { ABC: { currency: 'USD' } };
  const fx = [{ date: today, rates: { USD: 1 } }, { date, rates: { USD: 1.2 } }];
  assert.equal(projectCash(state, [purchase], today, usd, fx).balance_eur, 334.11);
  assert.ok(projectCash(state, [purchase], today, usd, []).error);
  assert.ok(cash([{ ...purchase, cost_price: null }], []).error);
  assert.ok(cash([{ ...purchase, quantity: 10 }], []).error);
});

test('the frozen opening supplies next year cash without carrying the previous trades again', () => {
  const next = { _id: 2027, opening_source_year: 2026, opening_snapshot: { date: '2026-12-31', cash_eur: 120 },
    input: { current_cash_eur: null, dated_movements: [{ ...deposit, date: '2027-01-01' }] } };
  assert.equal(projectCash(next, [purchase], '2027-01-02', prices, []).balance_eur, 346.98);
});
