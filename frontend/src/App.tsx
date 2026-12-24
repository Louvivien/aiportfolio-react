import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AddPositionForm from "./components/AddPositionForm";
import EditPositionModal from "./components/EditPositionModal";
import SellPositionModal from "./components/SellPositionModal";
import type { SaleRequest } from "./api/sales";
import ExportPanel from "./components/ExportPanel";
import PositionsTable, { SortConfig, SortableColumn } from "./components/PositionsTable";
import TagSummary from "./components/TagSummary";
import TimeseriesPanel from "./components/TimeseriesPanel";
import TotalsPanel from "./components/TotalsPanel";
import Performance2026Badge from "./components/Performance2026Badge";
import PositionsPie from "./components/PositionsPie";
import PositionsPnLBar from "./components/PositionsPnLBar";
import NewsAgendaPanel from "./components/NewsAgendaPanel";
import MonthlyReportsPanel from "./components/MonthlyReportsPanel";
import {
  createPosition,
  deletePosition,
  fetchPositions,
  fetchTagSummary,
  fetchTagTimeseries,
  fetchTags,
  updatePosition,
  sellPosition,
} from "./api/client";
import type {
  CreatePositionPayload,
  Position,
  PurchaseLot,
  Tag,
  TagSummaryRow,
  TagTimeseriesResponse,
  UpdatePositionPayload,
} from "./api/types";
import { buildPortfolioView, visibleTagSummaries } from "./utils/portfolio";

const defaultSortConfig: SortConfig = { column: "value", direction: "desc" };

const POSITIONS_SORT_STORAGE_KEY = "aiportfolio:positionsSortConfig";
const POSITIONS_SHOW_CLOSED_STORAGE_KEY = "aiportfolio:positionsShowClosed";

const sortableColumns: SortableColumn[] = [
  "symbol",
  "name",
  "purchaseDate",
  "quantity",
  "cost",
  "stop",
  "current",
  "invest",
  "value",
  "pnl",
  "pnlPct",
  "intradayAbs",
  "intradayPct",
  "tenDayPct",
  "oneYearPct",
  "indicator",
  "tags",
];

const isSortableColumn = (value: unknown): value is SortableColumn =>
  typeof value === "string" && sortableColumns.includes(value as SortableColumn);

const loadSortConfig = (): SortConfig => {
  if (typeof window === "undefined") {
    return defaultSortConfig;
  }
  try {
    const raw = window.localStorage.getItem(POSITIONS_SORT_STORAGE_KEY);
    if (!raw) {
      return defaultSortConfig;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return defaultSortConfig;
    }
    const maybe = parsed as { column?: unknown; direction?: unknown };
    const columnValue = maybe.column;
    const directionValue = maybe.direction;
    const column =
      columnValue === null ? null : isSortableColumn(columnValue) ? columnValue : null;
    const direction =
      directionValue === "asc" || directionValue === "desc" ? directionValue : defaultSortConfig.direction;

    if (!column) {
      return defaultSortConfig;
    }
    return { column, direction };
  } catch {
    return defaultSortConfig;
  }
};

const loadShowClosed = (): boolean => {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    const raw = window.localStorage.getItem(POSITIONS_SHOW_CLOSED_STORAGE_KEY);
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw);
    return typeof parsed === "boolean" ? parsed : false;
  } catch {
    return false;
  }
};

const extractErrorMessage = (error: unknown): string => {
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const maybeAxios = error as { response?: { data?: { detail?: string; message?: string } }; message?: string };
    const detail = maybeAxios.response?.data?.detail;
    if (Array.isArray(detail)) {
      return detail.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ");
    }
    if (typeof detail === "string") {
      return detail;
    }
    if (typeof maybeAxios.response?.data?.message === "string") {
      return maybeAxios.response.data.message;
    }
    if (typeof maybeAxios.message === "string") {
      return maybeAxios.message;
    }
  }
  return "Something went wrong. Please try again.";
};

const buildPositionPurchaseLots = (position: Position): PurchaseLot[] => {
  const storedLots = Array.isArray(position.purchase_lots) ? position.purchase_lots : [];
  const validLots = storedLots.filter(
    (lot) =>
      Number.isFinite(Number(lot.quantity)) &&
      Number(lot.quantity) > 0 &&
      Number.isFinite(Number(lot.cost_price)),
  );

  if (validLots.length) {
    return validLots.map((lot, index) => ({
      id: lot.id ?? `lot-${index + 1}`,
      quantity: Number(lot.quantity),
      cost_price: Number(lot.cost_price),
      purchase_date: lot.purchase_date ?? null,
      stop_loss_set: Boolean(lot.stop_loss_set),
      is_closed: Boolean(lot.is_closed),
      closing_price: lot.closing_price ?? null,
      closing_date: lot.closing_date ?? null,
    }));
  }

  return [
    {
      id: "lot-1",
      quantity: Number(position.quantity) || 0,
      cost_price: Number(position.cost_price) || 0,
      purchase_date: position.purchase_date ?? position.created_at ?? null,
      stop_loss_set: Boolean(position.stop_loss_set),
      is_closed: Boolean(position.is_closed),
      closing_price: position.closing_price ?? null,
      closing_date: position.closing_date ?? null,
    },
  ];
};

function App() {
  const [positions, setPositions] = useState<Position[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagSummary, setTagSummary] = useState<TagSummaryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mutating, setMutating] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [mutationSuccess, setMutationSuccess] = useState<string | null>(null);

  const [filterTag, setFilterTag] = useState<string | null>(null);
  const [sortConfig, setSortConfig] = useState<SortConfig>(() => loadSortConfig());
  const [showClosed, setShowClosed] = useState(() => loadShowClosed());

  const [editing, setEditing] = useState<Position | null>(null);
  const [selling, setSelling] = useState<Position | null>(null);
  const [reportVersion, setReportVersion] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [timeseriesOpen, setTimeseriesOpen] = useState(false);
  const [timeseriesData, setTimeseriesData] = useState<TagTimeseriesResponse | null>(null);
  const [timeseriesLoading, setTimeseriesLoading] = useState(false);
  const [timeseriesError, setTimeseriesError] = useState<string | null>(null);
  const [timeseriesPeriod, setTimeseriesPeriod] = useState("6mo");
  const [timeseriesInterval, setTimeseriesInterval] = useState("1d");
  const [timeseriesSelection, setTimeseriesSelection] = useState<string[]>([]);
  const [timeseriesMetric, setTimeseriesMetric] = useState<"market_value" | "unrealized_pl">(
    "market_value",
  );
  const [timeseriesNormalize, setTimeseriesNormalize] = useState(false);
  const timeseriesCache = useRef<Map<string, TagTimeseriesResponse>>(new Map());

  useEffect(() => {
    if (!mutationSuccess) {
      return;
    }
    const timer = window.setTimeout(() => setMutationSuccess(null), 4000);
    return () => window.clearTimeout(timer);
  }, [mutationSuccess]);

  useEffect(() => {
    if (!mutationError) {
      return;
    }
    const timer = window.setTimeout(() => setMutationError(null), 6000);
    return () => window.clearTimeout(timer);
  }, [mutationError]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [positionsRes, tagsRes, tagSummaryRes] = await Promise.all([
        fetchPositions(),
        fetchTags(),
        fetchTagSummary(),
      ]);
      setPositions(positionsRes);
      setTags(tagsRes);
      setTagSummary(visibleTagSummaries(tagSummaryRes));
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    try {
      window.localStorage.setItem(POSITIONS_SORT_STORAGE_KEY, JSON.stringify(sortConfig));
    } catch {
      // Ignore storage failures (private mode, quotas, etc.)
    }
  }, [sortConfig]);

  useEffect(() => {
    try {
      window.localStorage.setItem(POSITIONS_SHOW_CLOSED_STORAGE_KEY, JSON.stringify(showClosed));
    } catch {
      // Ignore storage failures (private mode, quotas, etc.)
    }
  }, [showClosed]);

  const reloadData = useCallback(async () => {
    await loadAll();
  }, [loadAll]);

  const handleCreate = useCallback(
    async (payload: CreatePositionPayload) => {
      setMutating(true);
      setMutationError(null);
      setMutationSuccess(null);
      try {
        await createPosition(payload);
        await reloadData();
        setMutationSuccess(`Added ${payload.symbol}`);
      } catch (err) {
        setMutationError(extractErrorMessage(err));
      } finally {
        setMutating(false);
      }
    },
    [reloadData],
  );

  const handleEdit = useCallback((position: Position) => {
    setEditing(position);
    setMutationError(null);
    setMutationSuccess(null);
  }, []);

  const handleUpdate = useCallback(
    async (id: string, payload: UpdatePositionPayload) => {
      setMutating(true);
      setMutationError(null);
      setMutationSuccess(null);
      try {
        await updatePosition(id, payload);
        await reloadData();
        setMutationSuccess(`Updated ${payload.symbol ?? id}`);
      } catch (err) {
        const message = extractErrorMessage(err);
        setMutationError(message);
        throw new Error(message);
      } finally {
        setMutating(false);
      }
    },
    [reloadData],
  );

  const handleSale = useCallback(async (id: string, sale: SaleRequest) => {
    setMutating(true);
    setMutationError(null);
    setMutationSuccess(null);
    try {
      await sellPosition(id, sale);
      setReportVersion((version) => version + 1);
      await reloadData();
      timeseriesCache.current.clear();
      setMutationSuccess(`Vente enregistrée : ${sale.quantity} action(s).`);
    } catch (err) {
      throw new Error(extractErrorMessage(err));
    } finally { setMutating(false); }
  }, [reloadData]);

  const handleDelete = useCallback(
    async (position: Position) => {
      if (!position.id) {
        return;
      }
      const confirmed = window.confirm(`Delete ${position.symbol}?`);
      if (!confirmed) {
        return;
      }
      setDeletingId(position.id);
      setMutationError(null);
      setMutationSuccess(null);
      try {
        await deletePosition(position.id);
        await reloadData();
        setMutationSuccess(`Deleted ${position.symbol}`);
      } catch (err) {
        setMutationError(extractErrorMessage(err));
      } finally {
        setDeletingId(null);
      }
    },
    [reloadData],
  );

  const handleToggleStopSet = useCallback(
    async (position: Position, value: boolean) => {
      if (!position.id) {
        return;
      }
      setMutating(true);
      setMutationError(null);
      setMutationSuccess(null);
      try {
        const purchaseLots = buildPositionPurchaseLots(position).map((lot) => ({
          ...lot,
          stop_loss_set: value,
        }));
        await updatePosition(position.id, { stop_loss_set: value, purchase_lots: purchaseLots });
        await reloadData();
        setMutationSuccess(
          value ? `Stop marked as set for ${position.symbol}` : `Stop marked as unset for ${position.symbol}`,
        );
      } catch (err) {
        setMutationError(extractErrorMessage(err));
      } finally {
        setMutating(false);
      }
    },
    [reloadData],
  );

  const handleUpdatePurchaseLots = useCallback(
    async (position: Position, purchaseLots: PurchaseLot[]) => {
      if (!position.id) {
        return;
      }
      const normalizedLots = purchaseLots.map((lot, index) => ({
        id: lot.id ?? `lot-${index + 1}`,
        quantity: Number(lot.quantity),
        cost_price: Number(lot.cost_price),
        purchase_date: lot.purchase_date ?? null,
        stop_loss_set: Boolean(lot.stop_loss_set),
        is_closed: Boolean(lot.is_closed),
        closing_price: lot.closing_price ?? null,
        closing_date: lot.closing_date ?? null,
      }));
      const allLotStopsSet =
        normalizedLots.length > 0 && normalizedLots.every((lot) => lot.stop_loss_set);

      setMutating(true);
      setMutationError(null);
      setMutationSuccess(null);
      try {
        await updatePosition(position.id, {
          purchase_lots: normalizedLots,
          stop_loss_set: allLotStopsSet,
        });
        await reloadData();
        setMutationSuccess(`Updated lot stops for ${position.symbol}`);
      } catch (err) {
        setMutationError(extractErrorMessage(err));
      } finally {
        setMutating(false);
      }
    },
    [reloadData],
  );

  const handleSortChange = useCallback((column: SortableColumn) => {
    setSortConfig((prev) => {
      if (prev.column === column) {
        return {
          column,
          direction: prev.direction === "asc" ? "desc" : "asc",
        };
      }
      return { column, direction: "asc" };
    });
  }, []);

  const handleResetSort = useCallback(() => {
    setSortConfig(defaultSortConfig);
  }, []);

  const openTimeseries = useCallback((selection: string[]) => {
    setTimeseriesSelection(selection);
    setTimeseriesOpen(true);
  }, []);

  const closeTimeseries = useCallback(() => {
    setTimeseriesOpen(false);
  }, []);

  const loadTimeseries = useCallback(
    async (period: string, interval: string) => {
      const key = `${period}_${interval}`;
      if (timeseriesCache.current.has(key)) {
        setTimeseriesData(timeseriesCache.current.get(key) ?? null);
        return;
      }
      setTimeseriesLoading(true);
      setTimeseriesError(null);
      try {
        const response = await fetchTagTimeseries(period, interval);
        timeseriesCache.current.set(key, response);
        setTimeseriesData(response);
      } catch (err) {
        setTimeseriesError(extractErrorMessage(err));
      } finally {
        setTimeseriesLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!timeseriesOpen) {
      return;
    }
    loadTimeseries(timeseriesPeriod, timeseriesInterval);
  }, [timeseriesOpen, timeseriesPeriod, timeseriesInterval, loadTimeseries]);

  const tagSuggestions = useMemo(() => tags.map((tag) => tag.name).filter(Boolean), [tags]);

  const filteredPositions = useMemo(() => {
    let working = positions;
    if (filterTag) {
      working = working.filter((position) => (position.tags || []).includes(filterTag));
    }
    if (!showClosed) {
      working = working.filter((position) => !position.is_closed);
    }
    return working;
  }, [positions, filterTag, showClosed]);

  const portfolioView = useMemo(
    () => buildPortfolioView(filteredPositions),
    [filteredPositions],
  );
  const portfolioTotals = useMemo(() => buildPortfolioView(positions), [positions]);

  return (
    <div className="app-shell">
      <header style={{ marginBottom: 24 }}>
        <h1>📊 AI Portfolio Dashboard</h1>
        <p className="muted">
          React-based dashboard for tracking positions, tags, and performance over time.
        </p>
      </header>
      <nav className="mobile-nav" aria-label="Portfolio sections">
        <a href="#portfolio-totals">Totals</a>
        <a href="#portfolio-positions">Positions</a>
        <a href="#portfolio-tags">Tags</a>
        <a href="#portfolio-add">Add position</a>
      </nav>

      {error && (
        <div className="card" style={{ borderLeft: "4px solid #dc2626" }}>
          <strong>Error:</strong> {error}
          <div style={{ marginTop: 12 }}>
            <button className="btn secondary" type="button" onClick={loadAll}>
              Retry
            </button>
          </div>
        </div>
      )}

      {mutationError && (
        <div className="card" style={{ borderLeft: "4px solid #dc2626" }}>
          <strong>Action failed:</strong> {mutationError}
        </div>
      )}

      {mutationSuccess && (
        <div className="card" style={{ borderLeft: "4px solid #22c55e" }}>
          {mutationSuccess}
        </div>
      )}

      <div className="portfolio-overview">
        <div id="portfolio-tags">
          <TagSummary
            rows={tagSummary}
            activeFilter={filterTag}
            onFilter={setFilterTag}
            onOpenTimeseries={openTimeseries}
            totalMarketValueOpen={portfolioTotals.totals.totalMarketValueOpen}
          />
        </div>
        <div id="portfolio-totals">
          <TotalsPanel totals={portfolioTotals.totals}>
            {!loading && <Performance2026Badge revision={positions.map((p) => `${p.id}:${p.updated_at}:${p.current_price}`).join("|")} />}
          </TotalsPanel>
        </div>
      </div>

      <div id="portfolio-positions">
        {loading ? (
          <div className="card">
            <div className="loading">Loading positions…</div>
          </div>
        ) : (
          <PositionsTable
            rows={portfolioView.rows}
            pnlRange={portfolioView.ranges.pnlRange}
            intradayRange={portfolioView.ranges.intradayRange}
            tenDayRange={portfolioView.ranges.tenDayRange}
            oneYearRange={portfolioView.ranges.oneYearRange}
            sortConfig={sortConfig}
            onChangeSort={handleSortChange}
            onResetSort={handleResetSort}
            showClosed={showClosed}
            onToggleShowClosed={setShowClosed}
            onEdit={handleEdit}
            onSell={(position) => { setSelling(position); setMutationError(null); setMutationSuccess(null); }}
            onDelete={handleDelete}
            onToggleStopSet={handleToggleStopSet}
            onUpdatePurchaseLots={handleUpdatePurchaseLots}
            mutating={mutating}
            deletingId={deletingId}
          />
        )}
      </div>
      <PositionsPie rows={portfolioView.rows} />
      <PositionsPnLBar
        rows={portfolioView.rows}
        showClosed={showClosed}
        onToggleShowClosed={setShowClosed}
      />

      <NewsAgendaPanel positions={positions} loading={loading} />

      <div id="portfolio-add">
        <AddPositionForm
          onCreate={handleCreate}
          loading={mutating}
          tagSuggestions={tagSuggestions}
        />
      </div>
      <ExportPanel
        positions={portfolioTotals.rows}
        rawPositions={positions}
        tagSummary={tagSummary}
        totals={portfolioTotals.totals}
      />

      <MonthlyReportsPanel key={reportVersion} />

      {editing && (
        <EditPositionModal
          position={editing}
          onClose={() => setEditing(null)}
          onSubmit={handleUpdate}
          loading={mutating}
          tagSuggestions={tagSuggestions}
        />
      )}

      {selling && <SellPositionModal position={selling} onClose={() => setSelling(null)} onSubmit={handleSale} loading={mutating} />}

      <TimeseriesPanel
        open={timeseriesOpen}
        data={timeseriesData}
        loading={timeseriesLoading}
        error={timeseriesError}
        period={timeseriesPeriod}
        interval={timeseriesInterval}
        onPeriodChange={(value) => setTimeseriesPeriod(value)}
        onIntervalChange={(value) => setTimeseriesInterval(value)}
        selection={timeseriesSelection}
        onSelectionChange={setTimeseriesSelection}
        metric={timeseriesMetric}
        onMetricChange={setTimeseriesMetric}
        normalize={timeseriesNormalize}
        onNormalizeChange={setTimeseriesNormalize}
        onClose={closeTimeseries}
      />
    </div>
  );
}

export default App;
