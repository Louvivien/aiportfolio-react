import { validDate } from './personalPerformance.js';
import { positionLots } from './finance.js';
import { exchangeRate } from './fxService.js';
import { performancePositions } from './personalPerformanceValuation.js';

// Rebuild cash from the last observed balance on every read. Group split
// lots before rounding so a partial sale cannot change the purchase cost.
export function cashEntries(docs, input, from, through) {
  const grouped = new Map();
  for (const doc of performancePositions(docs, input)) {
    for (const lot of positionLots(doc)) {
      const trades = [['buy', lot.purchase_date, lot.cost_price]];
      if (lot.is_closed) trades.push(['sell', lot.closing_date, lot.closing_price]);
      for (const [type, date, price] of trades) {
        if (!validDate(date) || (lot.is_closed && lot.closing_date < lot.purchase_date))
          return { error: 'Date à vérifier pour ' + doc.symbol };
        if (date < from || date > through) continue;
        if (doc.api_url || !Number.isFinite(price) || price < 0 || !(lot.quantity > 0))
          return { error: 'Prix ou quantité à vérifier pour ' + doc.symbol };
        const key = JSON.stringify([doc.symbol, date, type, price]);
        const entry = grouped.get(key) ?? { symbol: doc.symbol, date, type, price, quantity: 0 };
        entry.quantity += lot.quantity;
        grouped.set(key, entry);
      }
    }
  }
  const entries = [...grouped.values()];
  const excluded = new Set(input.performance_scope?.excluded_flow_accounts ?? []);
  for (const m of input.dated_movements ?? []) {
    if (excluded.has(m.account) || !m.external_to_combined_scope || m.date < from || m.date > through) continue;
    if (!['deposit', 'withdrawal', 'promotion'].includes(m.direction)) continue;
    if (!validDate(m.date) || m.currency !== 'EUR' || !Number.isSafeInteger(m.amount_cents) || m.amount_cents <= 0)
      return { error: 'Montant ou date du flux à vérifier' };
    entries.push({ date: m.date, type: m.direction, id: m.id, amount_cents: m.amount_cents });
  }
  return { entries };
}

export function projectCash(state, docs, asOf, prices, fx) {
  const { input, cash_day_entries: baseline } = state;
  const fromOpening = input.current_cash_eur == null && state.opening_source_year === state._id - 1;
  const date = fromOpening ? state.opening_snapshot?.date : input.current_cash_date;
  const amount = fromOpening ? state.opening_snapshot?.cash_eur : input.current_cash_eur;
  if (!Number.isFinite(amount) || amount < 0 || !validDate(date) || date > asOf ||
      (fromOpening ? date !== (state._id - 1) + '-12-31' : date < state._id + '-01-01'))
    return { error: 'Solde de départ ou date à vérifier' };
  // Legacy balances are end-of-day. Later confirmations also remember which
  // same-day transactions were already included in the observed amount.
  const includeDay = !fromOpening && Array.isArray(baseline);
  const from = includeDay ? date : new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
  const events = cashEntries(docs, input, from, asOf);
  if (events.error) return events;
  const changes = [];
  let cents = Math.round(amount * 100);
  const previous = new Map((includeDay ? baseline : []).map(e => [JSON.stringify(e), e]));
  const pending = [];
  for (const entry of events.entries) {
    if (!previous.delete(JSON.stringify(entry))) pending.push([entry, 1]);
  }
  for (const entry of previous.values()) pending.push([entry, -1]);
  for (const [entry, sign] of pending) {
    const { type, symbol } = entry;
    const currency = symbol ? prices[symbol]?.currency : 'EUR';
    const rate = exchangeRate(fx, currency, entry.date);
    if (!rate) return { error: 'Devise ou taux de change manquant pour ' + symbol };
    const value = entry.amount_cents ?? Math.round(entry.quantity * entry.price * rate.rate * 100 + 1e-8);
    const delta = sign * (type === 'buy' || type === 'withdrawal' ? -value : value);
    cents += delta;
    if (!Number.isSafeInteger(cents)) return { error: 'Montant à vérifier' };
    changes.push({ ...entry, currency, fx: rate, reversed: sign < 0, delta_eur: delta / 100 });
  }
  const result = { source_date: date, source_eur: amount, valuation_date: asOf,
    entries: changes.sort((a, b) => a.date.localeCompare(b.date)), balance_eur: cents / 100 };
  if (cents < 0) return { ...result, error: 'Solde calculé négatif. Vérifier les versements ou le solde réel' };
  return result;
}
