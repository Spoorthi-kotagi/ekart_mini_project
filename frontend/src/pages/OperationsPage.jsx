import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Button,
  Chip,
  CircularProgress,
  Alert,
  Tabs,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  MenuItem,
  Checkbox,
  FormControlLabel,
} from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import AddIcon from "@mui/icons-material/Add";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import MonitorHeartIcon from "@mui/icons-material/MonitorHeart";
import Inventory2OutlinedIcon from "@mui/icons-material/Inventory2Outlined";
import BookmarkAddedOutlinedIcon from "@mui/icons-material/BookmarkAddedOutlined";
import PaymentsOutlinedIcon from "@mui/icons-material/PaymentsOutlined";
import ReplayOutlinedIcon from "@mui/icons-material/ReplayOutlined";
import SyncAltIcon from "@mui/icons-material/SyncAlt";
import LocalShippingOutlinedIcon from "@mui/icons-material/LocalShippingOutlined";
import ListAltIcon from "@mui/icons-material/ListAlt";
import AssignmentReturnOutlinedIcon from "@mui/icons-material/AssignmentReturnOutlined";
import {
  fulfilmentApi,
  inventoryApi,
  isStaffOrAdmin,
  monitoringApi,
  ordersApi,
  productsApi,
} from "../api";
import { NAVY } from "../theme";
import { apiErrorMessage, formatDateTime, severityColor } from "../components/e3/e3Utils";
import InventoryPanel from "../components/e3/InventoryPanel";
import ReservationsPanel from "../components/e3/ReservationsPanel";
import PaymentsPanel from "../components/e3/PaymentsPanel";
import RefundsPanel from "../components/e3/RefundsPanel";
import ReturnsPanel from "../components/e3/ReturnsPanel";
import ExchangesPanel from "../components/e3/ExchangesPanel";
import TransactionsPanel from "../components/e3/TransactionsPanel";
import ActivityLogsPanel from "../components/e3/ActivityLogsPanel";

const TAB = {
  OVERVIEW: 0,
  INVENTORY: 1,
  RESERVATIONS: 2,
  PAYMENTS: 3,
  REFUNDS: 4,
  RETURNS: 5,
  EXCHANGES: 6,
  TRANSACTIONS: 7,
  FULFILMENT: 8,
  LOGS: 9,
};

const EMPTY_CORE = {
  loaded: false,
  summary: null,
  health: null,
  inventory: [],
  shipments: [],
  alerts: [],
  orders: [],
  errors: {},
};

function nextStageOf(status) {
  if (status === "ALLOCATED") return "PICKED";
  if (status === "PICKED") return "PACKED";
  if (status === "PACKED") return "SHIPPED";
  return null;
}

// One request per endpoint. Failures are kept per-section so one failing API does not blank the console.
async function fetchCore(token) {
  const calls = {
    summary: () => monitoringApi.summary(token),
    health: () => monitoringApi.health(token),
    inventory: () => inventoryApi.list(token),
    shipments: () => fulfilmentApi.list(token),
    alerts: () => inventoryApi.alerts(token, false),
    orders: () => ordersApi.listAll(token),
  };
  const keys = Object.keys(calls);
  const settled = await Promise.allSettled(keys.map((k) => calls[k]()));
  const core = { ...EMPTY_CORE, loaded: true, errors: {} };
  let unauthorized = false;
  settled.forEach((res, i) => {
    const key = keys[i];
    if (res.status === "fulfilled") {
      core[key] =
        key === "summary" || key === "health"
          ? res.value.data
          : Array.isArray(res.value.data)
            ? res.value.data
            : [];
    } else {
      if (res.reason?.response?.status === 401) unauthorized = true;
      core.errors[key] = apiErrorMessage(res.reason, `Could not load ${key}.`);
    }
  });
  return { core, unauthorized };
}

export default function OperationsPage({ auth, onRefreshProducts, onAuthError }) {
  const staff = isStaffOrAdmin(auth?.customer);
  const token = auth?.token;

  const [tab, setTab] = useState(TAB.OVERVIEW);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [core, setCore] = useState(EMPTY_CORE);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState("");

  // App passes a new onAuthError function on every render; keep it in a ref so effects do not re-run.
  const authErrorRef = useRef(onAuthError);
  useEffect(() => {
    authErrorRef.current = onAuthError;
  });
  const handleAuthError = useCallback(() => authErrorRef.current?.(), []);

  // Adjust stock dialog state
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [adjustForm, setAdjustForm] = useState({
    productId: "",
    productName: "",
    warehouseId: "",
    quantityDelta: 5,
    note: "Restock",
  });

  // New product dialog state
  const [prodOpen, setProdOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [prodForm, setProdForm] = useState({
    sku: "",
    product_name: "",
    description: "",
    price: "",
    category: "Electronics",
    initial_stock: 15,
  });

  // Edit product dialog state
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({
    product_id: "",
    sku: "",
    product_name: "",
    description: "",
    price: "",
    category: "",
    low_stock_threshold: 5,
    is_active: true,
  });

  // Mark delivered dialog state
  const [deliverOrder, setDeliverOrder] = useState(null);
  const [codCollected, setCodCollected] = useState(false);

  const { summary, health, inventory, shipments, alerts, orders, errors } = core;

  const applyResult = useCallback(
    ({ core: next, unauthorized }) => {
      if (unauthorized) {
        handleAuthError();
        return false;
      }
      setCore(next);
      const nonOrderErrors = Object.entries(next.errors)
        .filter(([key]) => key !== "orders")
        .map(([key, msg]) => `${key}: ${msg}`);
      setError(nonOrderErrors.join(" | "));
      return true;
    },
    [handleAuthError]
  );

  // Manual refresh: reloads core data and tells the self-loading panels to refetch.
  const loadAll = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const ok = applyResult(await fetchCore(token));
      if (ok) setRefreshKey((k) => k + 1);
    } finally {
      setLoading(false);
    }
  }, [token, applyResult]);

  useEffect(() => {
    if (!token || !staff) return undefined;
    let active = true;
    (async () => {
      const result = await fetchCore(token);
      if (!active) return;
      applyResult(result);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [token, staff, applyResult]);

  const handleStage = async (shipment, stage) => {
    if (busy) return;
    setBusy(`stage-${shipment.shipment_id}`);
    setError("");
    setNotice("");
    try {
      const res = await fulfilmentApi.setStage(token, shipment.order_id, {
        warehouseId: shipment.warehouse_id,
        stage,
      });
      setNotice(`Order #${shipment.order_id} (${shipment.warehouse_name}) -> ${res.data.stage || res.data.status}`);
      await loadAll();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to update shipment stage."));
    } finally {
      setBusy("");
    }
  };

  const handleReallocate = async (shipment) => {
    if (busy) return;
    setBusy(`realloc-${shipment.shipment_id}`);
    setError("");
    setNotice("");
    try {
      const res = await fulfilmentApi.reallocate(token, {
        orderId: shipment.order_id,
        warehouseId: shipment.warehouse_id,
        reason: "Staff triggered reallocation",
      });
      setNotice(`Reallocation for Order #${shipment.order_id}: ${res.data.status}`);
      await loadAll();
      if (onRefreshProducts) await onRefreshProducts();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to reallocate order."));
    } finally {
      setBusy("");
    }
  };

  const handleDeliverOrder = async () => {
    if (!deliverOrder || busy) return;
    setBusy(`deliver-${deliverOrder.order_id}`);
    setError("");
    setNotice("");
    try {
      const res = await fulfilmentApi.deliver(token, deliverOrder.order_id, { cod_collected: codCollected });
      setNotice(res.data?.message || `Order #${deliverOrder.order_id} marked DELIVERED.`);
      setDeliverOrder(null);
      setCodCollected(false);
      await loadAll();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to mark order delivered."));
    } finally {
      setBusy("");
    }
  };

  const handleResolveAlert = async (alertId) => {
    if (busy) return;
    setBusy(`alert-${alertId}`);
    setError("");
    try {
      await inventoryApi.resolveAlert(token, alertId);
      setNotice(`Alert #${alertId} resolved.`);
      await loadAll();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to resolve alert."));
    } finally {
      setBusy("");
    }
  };

  const handleAdjustSubmit = async (e) => {
    e.preventDefault();
    if (adjusting) return;
    const delta = Number(adjustForm.quantityDelta);
    if (!Number.isInteger(delta) || delta === 0) {
      setError("Quantity delta must be a non-zero whole number.");
      return;
    }
    setAdjusting(true);
    setError("");
    try {
      await inventoryApi.adjust(token, {
        product_id: Number(adjustForm.productId),
        warehouse_id: Number(adjustForm.warehouseId),
        quantity_delta: delta,
        note: adjustForm.note,
      });
      setAdjustOpen(false);
      setNotice("Warehouse & central inventory synchronized.");
      await loadAll();
      if (onRefreshProducts) await onRefreshProducts();
    } catch (err) {
      setError(apiErrorMessage(err, "Stock adjustment failed."));
    } finally {
      setAdjusting(false);
    }
  };

  const openEditProduct = (item) => {
    setEditForm({
      product_id: item.product_id,
      sku: item.sku || "",
      product_name: item.product_name || "",
      description: item.description || "",
      price: item.price ?? "",
      category: item.category || "Electronics",
      low_stock_threshold: item.low_stock_threshold ?? 5,
      is_active: item.is_active !== false,
    });
    setEditOpen(true);
  };

  const handleEditProductSubmit = async (e) => {
    e.preventDefault();
    if (editing) return;
    const price = Number(editForm.price);
    const threshold = Number(editForm.low_stock_threshold);
    if (!editForm.product_name.trim() || !Number.isFinite(price) || price < 0) {
      setError("Valid product name and non-negative price are required.");
      return;
    }
    if (!Number.isInteger(threshold) || threshold < 0) {
      setError("Low-stock threshold must be a non-negative whole number.");
      return;
    }
    setEditing(true);
    setError("");
    try {
      await productsApi.update(token, editForm.product_id, {
        sku: editForm.sku.trim() ? editForm.sku.trim().toUpperCase() : null,
        product_name: editForm.product_name.trim(),
        description: editForm.description.trim(),
        price,
        category: editForm.category.trim() || "Electronics",
        low_stock_threshold: threshold,
        is_active: Boolean(editForm.is_active),
      });
      setEditOpen(false);
      setNotice(`Product "${editForm.product_name.trim()}" updated.`);
      await loadAll();
      if (onRefreshProducts) await onRefreshProducts();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to update product."));
    } finally {
      setEditing(false);
    }
  };

  const handleCreateProduct = async (e) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setError("");
    try {
      await productsApi.create(token, {
        ...prodForm,
        price: Number(prodForm.price),
        initial_stock: Number(prodForm.initial_stock),
      });
      setProdOpen(false);
      setProdForm({ sku: "", product_name: "", description: "", price: "", category: "Electronics", initial_stock: 15 });
      setNotice("New product created and stocked across warehouses.");
      await loadAll();
      if (onRefreshProducts) await onRefreshProducts();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to create product."));
    } finally {
      setCreating(false);
    }
  };

  // Called after staff cancel an order from Payment Management (backend restores stock and refunds).
  const handleOrderChanged = useCallback(async () => {
    await loadAll();
    if (onRefreshProducts) await onRefreshProducts();
  }, [loadAll, onRefreshProducts]);

  const warehouseOptions = useMemo(() => {
    const warehouses = summary?.warehouses || [];
    if (warehouses.length > 0) return warehouses.map((w) => ({ warehouse_id: w.warehouse_id, name: w.name }));
    const seen = new Map();
    inventory.forEach((i) =>
      (i.warehouses || []).forEach((w) => seen.set(w.warehouse_id, { warehouse_id: w.warehouse_id, name: w.warehouse_name }))
    );
    return [...seen.values()];
  }, [summary, inventory]);

  const openAdjust = (item) => {
    setAdjustForm({
      productId: item.product_id,
      productName: item.product_name,
      warehouseId: warehouseOptions[0]?.warehouse_id || 1,
      quantityDelta: 5,
      note: "Restock",
    });
    setAdjustOpen(true);
  };

  const refundRelevantCount = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.refund_status ||
          o.status === "CANCELLED" ||
          (o.payment_status === "PAID" &&
            !o.refund_id &&
            !["CANCELLED", "FAILED", "SHIPPED", "PACKED"].includes(String(o.status || "").toUpperCase()))
      ).length,
    [orders]
  );

  if (!staff) {
    return (
      <Alert severity="error">
        The Operations Console is only available to STAFF and ADMIN accounts.
      </Alert>
    );
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: { xs: "flex-start", sm: "center" },
          flexDirection: { xs: "column", sm: "row" },
          gap: 2,
        }}
      >
        <Box>
          <Typography variant="h4" sx={{ color: NAVY }}>
            Operations &amp; Engine Monitor
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Real-time control across E1 Scheduler, E2 Fulfilment, and E3 Inventory, Payments &amp; Transactions.
          </Typography>
        </Box>

        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
          <Button
            variant="outlined"
            startIcon={<AddIcon />}
            onClick={() => setProdOpen(true)}
            sx={{ borderColor: NAVY, color: NAVY }}
          >
            Add Product
          </Button>
          <Button
            variant="contained"
            startIcon={<RefreshIcon />}
            onClick={loadAll}
            disabled={loading}
            sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
          >
            {loading ? "Refreshing…" : "Refresh Telemetry"}
          </Button>
        </Box>
      </Box>

      {notice && (
        <Alert severity="success" onClose={() => setNotice("")}>
          {notice}
        </Alert>
      )}
      {error && (
        <Alert severity="error" onClose={() => setError("")}>
          {error}
        </Alert>
      )}

      <Paper sx={{ border: "1px solid #e2e8f0" }} elevation={0}>
        <Tabs
          value={tab}
          onChange={(_, v) => setTab(v)}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          textColor="primary"
          indicatorColor="primary"
          aria-label="Operations sections"
        >
          <Tab icon={<MonitorHeartIcon fontSize="small" />} iconPosition="start" label={`System Overview & Alerts (${alerts.length})`} />
          <Tab icon={<Inventory2OutlinedIcon fontSize="small" />} iconPosition="start" label={`Inventory Management (${inventory.length})`} />
          <Tab icon={<BookmarkAddedOutlinedIcon fontSize="small" />} iconPosition="start" label="Stock Reservations" />
          <Tab icon={<PaymentsOutlinedIcon fontSize="small" />} iconPosition="start" label={`Payment Management (${orders.length})`} />
          <Tab icon={<ReplayOutlinedIcon fontSize="small" />} iconPosition="start" label={`Refund Management (${summary?.e3?.total_refund_requests ?? refundRelevantCount})`} />
          <Tab icon={<AssignmentReturnOutlinedIcon fontSize="small" />} iconPosition="start" label={`Returns (${summary?.e3?.total_returns ?? 0})`} />
          <Tab icon={<SwapHorizIcon fontSize="small" />} iconPosition="start" label={`Exchanges (${summary?.e3?.total_exchanges ?? 0})`} />
          <Tab icon={<SyncAltIcon fontSize="small" />} iconPosition="start" label="Transaction Monitoring" />
          <Tab icon={<LocalShippingOutlinedIcon fontSize="small" />} iconPosition="start" label={`Fulfilment & Shipments (${shipments.length})`} />
          <Tab icon={<ListAltIcon fontSize="small" />} iconPosition="start" label="Activity Logs" />
        </Tabs>
      </Paper>

      {loading && !core.loaded ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
          <CircularProgress />
        </Box>
      ) : (
        <>
          {tab === TAB.OVERVIEW && !summary && (
            <Alert severity="warning">
              System summary is unavailable{errors.summary ? `: ${errors.summary}` : "."}
            </Alert>
          )}
          {/* TAB 0: System Overview, E1/E2 Metrics, Warehouses, Alerts */}
          {tab === TAB.OVERVIEW && summary && (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <Box
                sx={{
                  display: "grid",
                  gap: 2.5,
                  gridTemplateColumns: { xs: "1fr", sm: "repeat(2, 1fr)", md: "repeat(3, 1fr)", xl: "repeat(5, 1fr)" },
                }}
              >
                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      E1 SCHEDULER
                    </Typography>
                    <Typography variant="h5" sx={{ color: NAVY, mt: 0.5 }}>
                      {summary.e1?.completed || 0} Done / {summary.e1?.active || 0} Active
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Workers: {summary.e1?.workers} · Queue: {summary.e1?.queueLength} · Avg Wait: {summary.e1?.avgWaitMs} ms
                    </Typography>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      E2 ALLOCATIONS
                    </Typography>
                    <Typography variant="h5" sx={{ color: NAVY, mt: 0.5 }}>
                      {summary.e2?.allocations || 0} Runs
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Failovers: {summary.e2?.failovers || 0} · Avg Latency: {summary.e2?.avgAllocationLatencyMs || 0} ms
                    </Typography>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      DATABASE ORDERS
                    </Typography>
                    <Typography variant="h5" sx={{ color: NAVY, mt: 0.5 }}>
                      {summary.orders?.total_orders || 0} Total
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Plus: {summary.orders?.plus_orders || 0} · Shipped: {summary.orders?.shipped_orders || 0} · Cancelled: {summary.orders?.cancelled_orders || 0}
                    </Typography>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      OPEN ADMIN ALERTS
                    </Typography>
                    <Typography variant="h5" sx={{ color: alerts.length > 0 ? "error.main" : NAVY, mt: 0.5 }}>
                      {alerts.length} Open
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Low Stock Products: {summary.lowStockProducts?.length || 0}
                    </Typography>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      E3 PAYMENTS &amp; REFUNDS
                    </Typography>
                    <Typography variant="h5" sx={{ color: NAVY, mt: 0.5 }}>
                      {summary.e3?.total_transactions || 0} Payments
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Paid: {summary.e3?.successful_payments || 0} · Failed: {summary.e3?.failed_payments || 0} · Pending: {summary.e3?.pending_payments || 0}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Refunds: {summary.e3?.total_refund_requests || 0} · Pending: {summary.e3?.pending_refunds || 0} · Completed: {summary.e3?.completed_refunds || 0}
                    </Typography>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      RETURNS &amp; EXCHANGES
                    </Typography>
                    <Typography variant="h5" sx={{ color: NAVY, mt: 0.5 }}>
                      {(summary.e3?.total_returns || 0) + (summary.e3?.total_exchanges || 0)} Requests
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Returns: {summary.e3?.total_returns || 0} ({summary.e3?.pending_returns || 0} pending)
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Exchanges: {summary.e3?.total_exchanges || 0} ({summary.e3?.pending_exchanges || 0} pending)
                    </Typography>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent sx={{ p: 2.5 }}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      E3 INVENTORY TOTALS
                    </Typography>
                    <Typography variant="h5" sx={{ color: NAVY, mt: 0.5 }}>
                      {summary.e3?.total_available_stock || 0} Available
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Reserved: {summary.e3?.total_reserved_stock || 0} · Returned: +{summary.e3?.returned_stock_units || 0}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Movements: {summary.e3?.inventory_movements || 0}
                    </Typography>
                  </CardContent>
                </Card>

                {summary.e4 && (
                  <Card>
                    <CardContent sx={{ p: 2.5 }}>
                      <Typography variant="caption" color="text.secondary" fontWeight={700}>
                        E4 API &amp; HEALTH
                      </Typography>
                      <Typography variant="h5" sx={{ color: summary.e4.statusBuckets?.["5xx"] ? "error.main" : NAVY, mt: 0.5 }}>
                        {summary.e4.avgLatencyMs || 0} ms Avg
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Requests: {summary.e4.totalRequests || 0} · 5xx: {summary.e4.statusBuckets?.["5xx"] || 0} · 4xx: {summary.e4.statusBuckets?.["4xx"] || 0}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        Max: {summary.e4.maxLatencyMs || 0} ms · Uptime: {summary.e4.uptimeSec || 0}s
                        {health?.database ? ` · DB: ${health.database.status} (${health.database.latencyMs} ms)` : ""}
                      </Typography>
                    </CardContent>
                  </Card>
                )}
              </Box>

              <Card>
                <CardContent sx={{ p: 3 }}>
                  <Typography variant="h6" sx={{ color: NAVY, mb: 1.5 }}>
                    Recent E3 Activities
                  </Typography>
                  {summary.recentE3Activities?.length ? (
                    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                      {summary.recentE3Activities.map((activity) => (
                        <Box
                          key={activity.log_id}
                          sx={{ display: "flex", justifyContent: "space-between", gap: 2, flexWrap: "wrap", borderBottom: "1px solid #e2e8f0", pb: 1 }}
                        >
                          <Box>
                            <Typography variant="body2" fontWeight={600}>{activity.action}</Typography>
                            <Typography variant="caption" color="text.secondary">{activity.message}</Typography>
                          </Box>
                          <Typography variant="caption" color="text.secondary">{formatDateTime(activity.created_at)}</Typography>
                        </Box>
                      ))}
                    </Box>
                  ) : (
                    <Typography variant="body2" color="text.secondary">No E3 activity has been recorded yet.</Typography>
                  )}
                </CardContent>
              </Card>

              {/* Admin Alerts */}
              <Card>
                <CardContent sx={{ p: 3 }}>
                  <Typography variant="h6" sx={{ color: NAVY, mb: 2 }}>
                    Admin &amp; Low-Stock Alerts
                  </Typography>
                  {alerts.length === 0 ? (
                    <Alert severity="success" icon={<CheckCircleOutlinedIcon />}>
                      All inventory thresholds and operational checks are healthy.
                    </Alert>
                  ) : (
                    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
                      {alerts.map((al) => (
                        <Box
                          key={al.alert_id}
                          sx={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 1.5,
                            p: 1.5,
                            border: "1px solid #e2e8f0",
                            borderRadius: 2,
                            bgcolor: "#f8fafc",
                          }}
                        >
                          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                            <WarningAmberIcon color={severityColor(al.severity)} />
                            <Box>
                              <Typography variant="body2" fontWeight={600}>
                                {al.message}
                              </Typography>
                              <Typography variant="caption" color="text.secondary">
                                {al.alert_type} · {formatDateTime(al.created_at)}
                              </Typography>
                            </Box>
                          </Box>
                          <Button size="small" variant="outlined" disabled={Boolean(busy)} onClick={() => handleResolveAlert(al.alert_id)}>
                            Resolve
                          </Button>
                        </Box>
                      ))}
                    </Box>
                  )}
                </CardContent>
              </Card>
            </Box>
          )}


          {/* TAB 1: Inventory Management */}
          {tab === TAB.INVENTORY &&
            (errors.inventory ? (
              <Alert severity="error">{errors.inventory}</Alert>
            ) : (
              <InventoryPanel
                inventory={inventory}
                returnedStockUnits={summary?.e3?.returned_stock_units || 0}
                onAdjust={openAdjust}
                onEdit={openEditProduct}
              />
            ))}

          {/* TAB 2: Stock Reservations (GET /api/inventory/reservations) */}
          {tab === TAB.RESERVATIONS && (
            <ReservationsPanel token={token} refreshKey={refreshKey} onAuthError={handleAuthError} />
          )}

          {/* TAB 3: Payment Management (GET /api/payments + GET /api/orders/:id) */}
          {tab === TAB.PAYMENTS && (
            <PaymentsPanel
              token={token}
              refreshKey={refreshKey}
              onAuthError={handleAuthError}
              onRefresh={loadAll}
              refreshing={loading}
              onOrderChanged={handleOrderChanged}
            />
          )}

          {/* TAB 4: Refund Management */}
          {tab === TAB.REFUNDS && (
            <RefundsPanel
              token={token}
              refreshKey={refreshKey}
              onAuthError={handleAuthError}
              onRefresh={loadAll}
              onOrderChanged={handleOrderChanged}
              refreshing={loading}
            />
          )}

          {/* TAB 5: Product Returns */}
          {tab === TAB.RETURNS && (
            <ReturnsPanel
              token={token}
              refreshKey={refreshKey}
              onAuthError={handleAuthError}
              onRefresh={loadAll}
              onOrderChanged={handleOrderChanged}
              refreshing={loading}
            />
          )}

          {/* TAB 6: Product Exchanges */}
          {tab === TAB.EXCHANGES && (
            <ExchangesPanel
              token={token}
              refreshKey={refreshKey}
              onAuthError={handleAuthError}
              onRefresh={loadAll}
              onOrderChanged={handleOrderChanged}
              refreshing={loading}
            />
          )}

          {/* TAB 7: Transaction Monitoring (GET /api/inventory/transactions) */}
          {tab === TAB.TRANSACTIONS && (
            <TransactionsPanel
              token={token}
              refreshKey={refreshKey}
              onAuthError={handleAuthError}
            />
          )}

          {/* TAB 6: E2 Fulfilment & Shipments */}
          {tab === TAB.FULFILMENT && (
            <Card>
              <CardContent sx={{ p: 3 }}>
                <Typography variant="h6" sx={{ color: NAVY, mb: 2 }}>
                  E2 Warehouse Fulfilment &amp; Shipment Controls
                </Typography>
                {shipments.length === 0 ? (
                  <Alert severity="info">No shipments created yet.</Alert>
                ) : (
                  <TableContainer>
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Shipment</TableCell>
                          <TableCell>Order</TableCell>
                          <TableCell>Warehouse</TableCell>
                          <TableCell>Stage</TableCell>
                          <TableCell>ETA</TableCell>
                          <TableCell align="right">Stage Actions</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {shipments.map((sh) => {
                          const next = nextStageOf(sh.status);
                          const canFailOrRealloc = sh.status === "ALLOCATED" || sh.status === "PICKED";
                          return (
                            <TableRow key={sh.shipment_id}>
                              <TableCell>#{sh.shipment_id}</TableCell>
                              <TableCell>
                                #{sh.order_id} ({sh.order_type})
                              </TableCell>
                              <TableCell>{sh.warehouse_name}</TableCell>
                              <TableCell>
                                <Chip
                                  size="small"
                                  label={sh.status}
                                  color={
                                    sh.status === "SHIPPED"
                                      ? "success"
                                      : sh.status === "FAILED" || sh.status === "CANCELLED"
                                        ? "error"
                                        : "primary"
                                  }
                                />
                              </TableCell>
                              <TableCell>{sh.eta_min ? `${sh.eta_min} min` : "—"}</TableCell>
                              <TableCell align="right">
                                <Box sx={{ display: "flex", gap: 1, justifyContent: "flex-end", flexWrap: "wrap" }}>
                                  {next && (
                                    <Button
                                      size="small"
                                      variant="contained"
                                      disabled={Boolean(busy)}
                                      onClick={() => handleStage(sh, next)}
                                      sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
                                    >
                                      Mark {next}
                                    </Button>
                                  )}
                                  {canFailOrRealloc && (
                                    <Button
                                      size="small"
                                      variant="outlined"
                                      color="warning"
                                      startIcon={<SwapHorizIcon />}
                                      disabled={Boolean(busy)}
                                      onClick={() => handleReallocate(sh)}
                                    >
                                      Reallocate
                                    </Button>
                                  )}
                                  {sh.status === "SHIPPED" && sh.order_status === "SHIPPED" && (
                                    <Button
                                      size="small"
                                      variant="outlined"
                                      color="success"
                                      disabled={Boolean(busy)}
                                      onClick={() => {
                                        const ord = orders.find((o) => Number(o.order_id) === Number(sh.order_id));
                                        setDeliverOrder({ order_id: sh.order_id, payment_method: ord?.payment_method, payment_status: ord?.payment_status });
                                        setCodCollected(false);
                                      }}
                                    >
                                      Mark Delivered
                                    </Button>
                                  )}
                                </Box>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </TableContainer>
                )}
              </CardContent>
            </Card>
          )}


          {/* TAB 7: Activity Logs (GET /api/monitoring/logs) */}
          {tab === TAB.LOGS && (
            <ActivityLogsPanel token={token} refreshKey={refreshKey} onAuthError={handleAuthError} />
          )}
        </>
      )}

      {/* Adjust Stock Dialog */}
      <Dialog open={adjustOpen} onClose={() => setAdjustOpen(false)} maxWidth="xs" fullWidth>
        <form onSubmit={handleAdjustSubmit}>
          <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>
            Adjust Warehouse Stock{adjustForm.productName ? ` — ${adjustForm.productName}` : ""}
          </DialogTitle>
          <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
            <TextField
              select
              label="Warehouse"
              size="small"
              fullWidth
              value={adjustForm.warehouseId}
              onChange={(e) => setAdjustForm((f) => ({ ...f, warehouseId: e.target.value }))}
              sx={{ mt: 1 }}
            >
              {warehouseOptions.map((w) => (
                <MenuItem key={w.warehouse_id} value={w.warehouse_id}>
                  {w.name}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="Quantity Delta (positive to restock, negative to deduct)"
              type="number"
              size="small"
              fullWidth
              required
              value={adjustForm.quantityDelta}
              onChange={(e) => setAdjustForm((f) => ({ ...f, quantityDelta: e.target.value }))}
            />
            <TextField
              label="Reason / Note"
              size="small"
              fullWidth
              value={adjustForm.note}
              onChange={(e) => setAdjustForm((f) => ({ ...f, note: e.target.value }))}
            />
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={() => setAdjustOpen(false)} disabled={adjusting}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={adjusting} sx={{ bgcolor: NAVY }}>
              {adjusting ? "Applying…" : "Apply & Sync"}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      {/* Add Product Dialog */}
      <Dialog open={prodOpen} onClose={() => setProdOpen(false)} maxWidth="sm" fullWidth>
        <form onSubmit={handleCreateProduct}>
          <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Add New Product</DialogTitle>
          <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
            <TextField
              label="SKU (optional)"
              size="small"
              fullWidth
              value={prodForm.sku}
              onChange={(e) => setProdForm((f) => ({ ...f, sku: e.target.value }))}
              sx={{ mt: 1 }}
            />
            <TextField
              label="Product Name"
              size="small"
              fullWidth
              required
              value={prodForm.product_name}
              onChange={(e) => setProdForm((f) => ({ ...f, product_name: e.target.value }))}
            />
            <TextField
              label="Description"
              size="small"
              fullWidth
              multiline
              rows={2}
              value={prodForm.description}
              onChange={(e) => setProdForm((f) => ({ ...f, description: e.target.value }))}
            />
            <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: "1fr 1fr 1fr" }}>
              <TextField
                label="Price (₹)"
                type="number"
                size="small"
                required
                value={prodForm.price}
                onChange={(e) => setProdForm((f) => ({ ...f, price: e.target.value }))}
              />
              <TextField
                label="Category"
                size="small"
                value={prodForm.category}
                onChange={(e) => setProdForm((f) => ({ ...f, category: e.target.value }))}
              />
              <TextField
                label="Initial Stock"
                type="number"
                size="small"
                required
                value={prodForm.initial_stock}
                onChange={(e) => setProdForm((f) => ({ ...f, initial_stock: e.target.value }))}
              />
            </Box>
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={() => setProdOpen(false)} disabled={creating}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={creating} sx={{ bgcolor: NAVY }}>
              {creating ? "Creating…" : "Create Product"}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      {/* Edit Product Dialog */}
      <Dialog open={editOpen} onClose={() => setEditOpen(false)} maxWidth="sm" fullWidth>
        <form onSubmit={handleEditProductSubmit}>
          <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>
            Edit Product #{editForm.product_id}
          </DialogTitle>
          <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
            <TextField
              label="SKU"
              size="small"
              fullWidth
              value={editForm.sku}
              onChange={(e) => setEditForm((f) => ({ ...f, sku: e.target.value }))}
              sx={{ mt: 1 }}
            />
            <TextField
              label="Product Name"
              size="small"
              fullWidth
              required
              value={editForm.product_name}
              onChange={(e) => setEditForm((f) => ({ ...f, product_name: e.target.value }))}
            />
            <TextField
              label="Description"
              size="small"
              fullWidth
              multiline
              rows={2}
              value={editForm.description}
              onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
            />
            <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: "1fr 1fr 1fr" }}>
              <TextField
                label="Price (₹)"
                type="number"
                size="small"
                required
                value={editForm.price}
                onChange={(e) => setEditForm((f) => ({ ...f, price: e.target.value }))}
              />
              <TextField
                label="Category"
                size="small"
                value={editForm.category}
                onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))}
              />
              <TextField
                label="Low-Stock Threshold"
                type="number"
                size="small"
                required
                value={editForm.low_stock_threshold}
                onChange={(e) => setEditForm((f) => ({ ...f, low_stock_threshold: e.target.value }))}
              />
            </Box>
            <FormControlLabel
              control={
                <Checkbox
                  checked={Boolean(editForm.is_active)}
                  onChange={(e) => setEditForm((f) => ({ ...f, is_active: e.target.checked }))}
                />
              }
              label="Product is active and visible in catalog"
            />
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={() => setEditOpen(false)} disabled={editing}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={editing} sx={{ bgcolor: NAVY }}>
              {editing ? "Saving…" : "Save Changes"}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      {/* Mark Order Delivered Dialog */}
      <Dialog open={Boolean(deliverOrder)} onClose={() => !busy && setDeliverOrder(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>
          Mark Order #{deliverOrder?.order_id} Delivered?
        </DialogTitle>
        <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Typography variant="body2" color="text.secondary">
            Marking this shipped order as DELIVERED unlocks customer return and exchange eligibility for the configured return window.
          </Typography>
          {deliverOrder?.payment_method === "SIMULATED_COD" && deliverOrder?.payment_status === "PENDING" && (
            <FormControlLabel
              control={<Checkbox checked={codCollected} onChange={(e) => setCodCollected(e.target.checked)} />}
              label="Cash on Delivery payment collected (marks payment PAID)"
            />
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setDeliverOrder(null)} disabled={Boolean(busy)}>Cancel</Button>
          <Button variant="contained" color="success" disabled={Boolean(busy)} onClick={handleDeliverOrder}>
            {busy ? "Saving…" : "Confirm Delivered"}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
