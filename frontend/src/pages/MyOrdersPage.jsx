import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Typography,
} from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import CancelOutlinedIcon from "@mui/icons-material/CancelOutlined";
import LocalShippingOutlinedIcon from "@mui/icons-material/LocalShippingOutlined";
import WarehouseOutlinedIcon from "@mui/icons-material/WarehouseOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import AssignmentReturnOutlinedIcon from "@mui/icons-material/AssignmentReturnOutlined";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import PaymentsOutlinedIcon from "@mui/icons-material/PaymentsOutlined";
import {
  exchangesApi,
  formatCurrency,
  formatEta,
  inventoryApi,
  ordersApi,
  paymentsApi,
  refundsApi,
  returnsApi,
} from "../api";
import { NAVY } from "../theme";
import { EmptyState, ErrorAlert, LoadingBar, PanelCard, StatusChip } from "../components/e3/e3Shared";
import { formatDateTime, paymentMethodLabel } from "../components/e3/e3Utils";
import OrderDetailsDialog from "../components/e3/OrderDetailsDialog";
import { CancelOrderDialog, ExchangeProductDialog, ReturnProductDialog } from "../components/e3/CustomerOrderDialogs";

function isWithinReturnWindow(order) {
  if (order.status !== "DELIVERED") return false;
  const days = Number(order.return_window_days || 7);
  const refTime = order.delivered_at || order.updated_at || order.created_at;
  if (!refTime) return true;
  return (Date.now() - new Date(refTime).getTime()) <= days * 86400000;
}

export default function MyOrdersPage({ auth, products = [], onNavigate, onAuthError, onOrdersChanged }) {
  const [tab, setTab] = useState(0);
  const [orders, setOrders] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [payments, setPayments] = useState([]);
  const [refunds, setRefunds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyOrderId, setBusyOrderId] = useState(null);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState("");

  // Modal states
  const [detailOrderId, setDetailOrderId] = useState(null);
  const [cancelOrder, setCancelOrder] = useState(null);
  const [refundOrder, setRefundOrder] = useState(null);
  const [returnOrder, setReturnOrder] = useState(null);
  const [exchangeOrder, setExchangeOrder] = useState(null);

  const token = auth?.token;
  const authErrorRef = useRef(onAuthError);
  useEffect(() => {
    authErrorRef.current = onAuthError;
  });

  const fetchAll = useCallback(async (authToken) => {
    const [ordRes, resRes, payRes, refRes] = await Promise.allSettled([
      ordersApi.mine(authToken),
      inventoryApi.myReservations(authToken),
      paymentsApi.list(authToken, { limit: 200 }),
      refundsApi.list(authToken),
    ]);
    if (ordRes.status === "rejected") {
      if (ordRes.reason?.response?.status === 401) {
        authErrorRef.current?.();
        return null;
      }
      throw ordRes.reason;
    }
    return {
      orders: Array.isArray(ordRes.value.data) ? ordRes.value.data : [],
      reservations: resRes.status === "fulfilled" && Array.isArray(resRes.value.data) ? resRes.value.data : [],
      payments: payRes.status === "fulfilled" && Array.isArray(payRes.value.data) ? payRes.value.data : [],
      refunds: refRes.status === "fulfilled" && Array.isArray(refRes.value.data) ? refRes.value.data : [],
    };
  }, []);

  const loadAll = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const data = await fetchAll(token);
      if (!data) return;
      setOrders(data.orders);
      setReservations(data.reservations);
      setPayments(data.payments);
      setRefunds(data.refunds);
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load your orders.");
    } finally {
      setLoading(false);
    }
  }, [token, fetchAll]);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    fetchAll(token)
      .then((data) => {
        if (!active || !data) return;
        setOrders(data.orders);
        setReservations(data.reservations);
        setPayments(data.payments);
        setRefunds(data.refunds);
      })
      .catch((err) => {
        if (active) setError(err?.response?.data?.message || "Could not load your orders.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, fetchAll]);

  const reservationsByOrder = useMemo(() => {
    const map = new Map();
    for (const r of reservations) {
      const oid = Number(r.order_id);
      if (!map.has(oid)) map.set(oid, []);
      map.get(oid).push(r);
    }
    return map;
  }, [reservations]);

  const runOrderAction = async (orderId, actionFn, successMsgFn) => {
    if (!auth?.token || busyOrderId) return;
    setBusyOrderId(orderId);
    setError("");
    setNotice(null);
    try {
      const res = await actionFn();
      setNotice({ type: "success", text: successMsgFn(res.data) });
      setCancelOrder(null);
      setRefundOrder(null);
      setReturnOrder(null);
      setExchangeOrder(null);
      await loadAll();
      if (onOrdersChanged) await onOrdersChanged();
    } catch (err) {
      if (err.response?.status === 401) return onAuthError();
      setError(err.response?.data?.message || `Action failed for Order #${orderId}.`);
    } finally {
      setBusyOrderId(null);
    }
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: { xs: "flex-start", sm: "center" }, flexDirection: { xs: "column", sm: "row" }, gap: 2 }}>
        <Box>
          <Typography variant="h4" sx={{ color: NAVY }}>My Orders &amp; Transactions</Typography>
          <Typography variant="body2" color="text.secondary">
            Track orders, payments, cancellations, returns, exchanges, and refunds for {auth?.customer?.name}.
          </Typography>
        </Box>
        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={loadAll} disabled={loading}>
            Refresh
          </Button>
          <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={() => onNavigate("/dashboard")} sx={{ borderColor: NAVY, color: NAVY }}>
            Back to Dashboard
          </Button>
        </Box>
      </Box>

      {notice && <Alert severity={notice.type} onClose={() => setNotice(null)}>{notice.text}</Alert>}
      {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}

      <Paper sx={{ border: "1px solid #e2e8f0" }} elevation={0}>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} textColor="primary" indicatorColor="primary">
          <Tab icon={<ReceiptLongOutlinedIcon fontSize="small" />} iconPosition="start" label={`My Orders (${orders.length})`} />
          <Tab icon={<PaymentsOutlinedIcon fontSize="small" />} iconPosition="start" label={`Payment & Refund History (${payments.length})`} />
        </Tabs>
      </Paper>

      {tab === 0 && (
        loading ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}><CircularProgress /></Box>
        ) : orders.length === 0 ? (
          <Card>
            <CardContent sx={{ py: 7, px: 3, textAlign: "center" }}>
              <ReceiptLongOutlinedIcon sx={{ fontSize: 56, color: "#94a3b8", mb: 1.5 }} />
              <Typography variant="h6" sx={{ color: NAVY, mb: 1 }}>You haven&apos;t placed any orders yet</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>Browse available products and place your first order.</Typography>
              <Button variant="contained" onClick={() => onNavigate("/products")} sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}>
                Browse Products
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
            {orders.map((order) => {
              const shipments = Array.isArray(order.shipments) ? order.shipments : [];
              const items = Array.isArray(order.items) && order.items.length > 0
                ? order.items
                : [{ product_id: order.product_id, product_name: order.product_name, quantity: order.quantity, unit_price: order.unit_price }];
              const orderReturns = Array.isArray(order.returns) ? order.returns : [];
              const orderExchanges = Array.isArray(order.exchanges) ? order.exchanges : [];
              const orderReservations = reservationsByOrder.get(Number(order.order_id)) || [];

              const etaMin = order.delivery_eta_min ?? shipments.reduce((max, s) => (s.eta_min > max ? s.eta_min : max), 0);
              const hasLockedShipment = shipments.some((s) => s.status === "PACKED" || s.status === "SHIPPED");
              const canCancel = !["CANCELLED", "FAILED", "PACKED", "SHIPPED", "DELIVERED"].includes(order.status) && !hasLockedShipment;
              const withinWindow = isWithinReturnWindow(order);
              const hasActiveReturn = orderReturns.some((r) => ["PENDING", "APPROVED", "COMPLETED"].includes(r.status));
              const hasApprovedReturn = orderReturns.some((r) => ["APPROVED", "COMPLETED"].includes(r.status));
              const hasActiveExchange = orderExchanges.some((e) => ["PENDING", "APPROVED", "ALLOCATED", "COMPLETED"].includes(e.status));

              const noBlockingRefund = !order.refund_status || order.refund_status === "FAILED";
              const canReturn = withinWindow && !hasActiveReturn && !hasActiveExchange && noBlockingRefund;
              const canExchange = withinWindow && !hasActiveReturn && !hasActiveExchange && noBlockingRefund;
              const canRequestRefund =
                order.payment_status === "PAID" &&
                noBlockingRefund &&
                !hasActiveExchange &&
                (canCancel || (order.status === "DELIVERED" && hasApprovedReturn));

              return (
                <Card key={order.order_id}>
                  <CardContent sx={{ p: 3 }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: { xs: "flex-start", sm: "center" }, flexDirection: { xs: "column", sm: "row" }, gap: 1.5, mb: 1.5 }}>
                      <Box>
                        <Typography variant="h6" sx={{ color: NAVY }}>Order #{order.order_id}</Typography>
                        <Typography variant="caption" color="text.secondary" display="block">
                          Placed: {formatDateTime(order.created_at)}
                          {order.delivered_at ? ` · Delivered: ${formatDateTime(order.delivered_at)}` : ""}
                          {order.transaction_ref ? ` · Payment Ref: ${order.transaction_ref}` : ""}
                        </Typography>
                        {(order.payment_method || order.refund_ref) && (
                          <Typography variant="caption" color="text.secondary" display="block">
                            {order.payment_method && `Method: ${paymentMethodLabel(order.payment_method)}`}
                            {order.refund_ref ? ` · Refund Ref: ${order.refund_ref}` : ""}
                            {order.refund_amount != null ? ` · Refund: ${formatCurrency(order.refund_amount)}` : ""}
                          </Typography>
                        )}
                      </Box>

                      <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", alignItems: "center" }}>
                        <StatusChip status={order.status} label={`Status: ${order.status}`} />
                        {order.payment_status && (
                          <StatusChip status={order.payment_status} label={`Payment: ${order.payment_status}`} variant="outlined" />
                        )}
                        {order.refund_status && (
                          <StatusChip status={order.refund_status} label={`Refund: ${order.refund_status}`} variant="outlined" />
                        )}
                        <Chip label={order.order_type === "PLUS" ? "PLUS" : "REGULAR"} color={order.order_type === "PLUS" ? "primary" : "default"} variant="outlined" size="small" />
                      </Box>
                    </Box>

                    <Divider sx={{ my: 1.5 }} />

                    <Box sx={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 2, mb: 2 }}>
                      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
                        {items.map((it) => (
                          <Typography key={`${order.order_id}-${it.product_id}`} variant="body2">
                            <strong style={{ color: NAVY }}>{it.product_name}</strong> × {it.quantity}
                            {it.unit_price != null && ` (${formatCurrency(it.unit_price)} each)`}
                          </Typography>
                        ))}
                      </Box>

                      <Box sx={{ display: "flex", flexDirection: "column", alignItems: { xs: "flex-start", sm: "flex-end" }, gap: 1 }}>
                        <Box sx={{ textAlign: { xs: "left", sm: "right" } }}>
                          <Typography variant="caption" color="text.secondary" display="block">Order Total</Typography>
                          <Typography variant="h6" sx={{ color: NAVY, fontWeight: 700 }}>{formatCurrency(order.total_price)}</Typography>
                        </Box>

                        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", justifyContent: "flex-end" }}>
                          <Button size="small" variant="outlined" onClick={() => setDetailOrderId(order.order_id)}>
                            Payment Details
                          </Button>
                          {canCancel && (
                            <Button
                              size="small"
                              color="error"
                              variant="outlined"
                              startIcon={<CancelOutlinedIcon />}
                              disabled={busyOrderId === order.order_id}
                              onClick={() => setCancelOrder(order)}
                            >
                              Cancel Order
                            </Button>
                          )}
                          {canRequestRefund && (
                            <Button
                              size="small"
                              color="warning"
                              variant="outlined"
                              disabled={busyOrderId === order.order_id}
                              onClick={() => setRefundOrder(order)}
                            >
                              Request Refund
                            </Button>
                          )}
                          {canReturn && (
                            <Button
                              size="small"
                              variant="outlined"
                              startIcon={<AssignmentReturnOutlinedIcon />}
                              disabled={busyOrderId === order.order_id}
                              onClick={() => setReturnOrder({ ...order, items })}
                            >
                              Return Product
                            </Button>
                          )}
                          {canExchange && (
                            <Button
                              size="small"
                              variant="outlined"
                              color="primary"
                              startIcon={<SwapHorizIcon />}
                              disabled={busyOrderId === order.order_id}
                              onClick={() => setExchangeOrder({ ...order, items })}
                            >
                              Exchange Product
                            </Button>
                          )}
                        </Box>
                      </Box>
                    </Box>

                    {orderReturns.length > 0 && (
                      <Box sx={{ mb: 1.5, display: "flex", flexDirection: "column", gap: 0.75 }}>
                        {orderReturns.map((ret) => (
                          <Alert key={ret.return_id} severity={ret.status === "REJECTED" ? "error" : ret.status === "COMPLETED" ? "success" : "info"} sx={{ py: 0.5 }}>
                            <strong>Return {ret.return_ref}</strong> ({ret.product_name} × {ret.quantity}) — Status: <strong>{ret.status}</strong>
                            {Number(ret.refund_amount) > 0 && ` · Refundable: ${formatCurrency(ret.refund_amount)}`}
                            {ret.staff_note ? ` · ${ret.staff_note}` : ""}
                          </Alert>
                        ))}
                      </Box>
                    )}

                    {orderExchanges.length > 0 && (
                      <Box sx={{ mb: 1.5, display: "flex", flexDirection: "column", gap: 0.75 }}>
                        {orderExchanges.map((exc) => (
                          <Alert key={exc.exchange_id} severity={exc.status === "REJECTED" ? "error" : exc.status === "COMPLETED" ? "success" : "info"} sx={{ py: 0.5 }}>
                            <strong>Exchange {exc.exchange_ref}</strong> ({exc.original_product_name} → {exc.replacement_product_name} × {exc.quantity}) — Status: <strong>{exc.status}</strong>
                            {exc.replacement_order_id ? ` · Replacement Order #${exc.replacement_order_id}` : ""}
                            {exc.staff_note ? ` · ${exc.staff_note}` : ""}
                          </Alert>
                        ))}
                      </Box>
                    )}

                    {orderReservations.length > 0 && (
                      <Box sx={{ mb: 1.5 }}>
                        <Typography variant="caption" color="text.secondary" fontWeight={700} display="block" sx={{ mb: 0.5 }}>
                          E3 Stock Reservations
                        </Typography>
                        {orderReservations.map((r) => (
                          <Chip key={r.reservation_id} sx={{ mr: 0.75, mb: 0.5 }} size="small" variant="outlined"
                            label={`${r.warehouse_name || `Warehouse #${r.warehouse_id}`} · ${r.product_name} × ${r.quantity} · ${r.status}`} />
                        ))}
                      </Box>
                    )}

                    <Box sx={{ bgcolor: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 2, p: 2 }}>
                      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, mb: shipments.length > 0 ? 1.5 : 0 }}>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                          <LocalShippingOutlinedIcon fontSize="small" color="primary" />
                          <Typography variant="subtitle2" sx={{ color: NAVY }}>Warehouse Allocation &amp; Shipments</Typography>
                        </Box>
                        {etaMin > 0 && !["CANCELLED", "DELIVERED"].includes(order.status) && (
                          <Chip size="small" color="info" variant="outlined" label={`Delivery Estimate: ${formatEta(etaMin)}`} />
                        )}
                      </Box>
                      {shipments.length === 0 ? (
                        <Typography variant="body2" color="text.secondary">
                          {order.status === "CANCELLED"
                            ? `Order cancelled${order.cancellation_reason ? ` (${order.cancellation_reason})` : ""} — inventory restored.`
                            : order.status === "FAILED"
                              ? "Simulated payment failed — no stock was deducted or allocated."
                              : "Warehouse allocation details are pending."}
                        </Typography>
                      ) : (
                        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                          {shipments.map((sh) => (
                            <Box key={sh.shipment_id} sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, bgcolor: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 1.5, px: 1.5, py: 1 }}>
                              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                                <WarehouseOutlinedIcon fontSize="small" color="action" />
                                <Typography variant="body2" fontWeight={600}>{sh.warehouse_name || `Warehouse #${sh.warehouse_id}`}</Typography>
                                <Typography variant="caption" color="text.secondary">(Shipment #{sh.shipment_id})</Typography>
                              </Box>
                              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                                {sh.eta_min != null && <Typography variant="caption" color="text.secondary">ETA: {formatEta(sh.eta_min)}</Typography>}
                                <StatusChip status={sh.status} />
                              </Box>
                            </Box>
                          ))}
                        </Box>
                      )}
                    </Box>
                  </CardContent>
                </Card>
              );
            })}
          </Box>
        )
      )}

      {tab === 1 && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <PanelCard title="My Payment Transactions" subtitle="Actual simulated payment records stored in PostgreSQL for your account.">
            <LoadingBar show={loading} />
            <ErrorAlert message={error} onRetry={loadAll} />
            {!loading && payments.length === 0 ? (
              <EmptyState title="No payment transactions yet" text="Transactions appear here after you place an order." />
            ) : (
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Tx ID</TableCell>
                      <TableCell>Order</TableCell>
                      <TableCell>Payment Reference</TableCell>
                      <TableCell>Method</TableCell>
                      <TableCell align="right">Amount</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Date &amp; Time</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {payments.map((p) => (
                      <TableRow key={p.payment_id} hover>
                        <TableCell>#{p.payment_id}</TableCell>
                        <TableCell>#{p.order_id}</TableCell>
                        <TableCell>{p.transaction_ref}</TableCell>
                        <TableCell>{paymentMethodLabel(p.payment_method)}</TableCell>
                        <TableCell align="right">{formatCurrency(p.amount)}</TableCell>
                        <TableCell><StatusChip status={p.status} /></TableCell>
                        <TableCell>{formatDateTime(p.created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </PanelCard>

          <PanelCard title="My Refund History" subtitle="Simulated refund requests and completed refunds linked to your orders.">
            {!loading && refunds.length === 0 ? (
              <EmptyState title="No refund records" text="Refunds appear here when you cancel a paid order or complete an eligible return." />
            ) : (
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Refund ID</TableCell>
                      <TableCell>Order</TableCell>
                      <TableCell>Refund Reference</TableCell>
                      <TableCell align="right">Amount</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Reason</TableCell>
                      <TableCell>Date &amp; Time</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {refunds.map((rf) => (
                      <TableRow key={rf.refund_id} hover>
                        <TableCell>#{rf.refund_id}</TableCell>
                        <TableCell>#{rf.order_id}</TableCell>
                        <TableCell>{rf.refund_ref}</TableCell>
                        <TableCell align="right">{formatCurrency(rf.amount)}</TableCell>
                        <TableCell><StatusChip status={rf.status} /></TableCell>
                        <TableCell>{rf.reason || "—"}</TableCell>
                        <TableCell>{formatDateTime(rf.created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </PanelCard>
        </Box>
      )}

      {detailOrderId != null && (
        <OrderDetailsDialog
          orderId={detailOrderId}
          token={auth.token}
          allowCancel={false}
          onAuthError={onAuthError}
          onClose={() => setDetailOrderId(null)}
        />
      )}

      {cancelOrder && (
        <CancelOrderDialog
          key={`cancel-${cancelOrder.order_id}`}
          order={cancelOrder}
          busy={busyOrderId === cancelOrder.order_id}
          onClose={() => setCancelOrder(null)}
          onConfirm={(orderId, reason) =>
            runOrderAction(
              orderId,
              () => ordersApi.cancel(auth.token, orderId, reason),
              (d) => {
                const rf = d?.refund;
                const base = d?.message || `Order #${orderId} cancelled.`;
                return rf ? `${base} Simulated refund ${rf.status} (${rf.refund_ref}) for ${formatCurrency(rf.amount)}.` : base;
              }
            )
          }
        />
      )}

      <Dialog open={Boolean(refundOrder)} onClose={() => !busyOrderId && setRefundOrder(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Request Simulated Refund?</DialogTitle>
        <DialogContent sx={{ pt: 2.5 }}>
          <Typography variant="body2" color="text.secondary">
            Submit a refund request for Order #{refundOrder?.order_id} for staff approval.
            {refundOrder?.status !== "DELIVERED" && " Your order and stock remain reserved until staff approve it."}
          </Typography>
          {refundOrder?.total_price != null && (
            <Typography variant="subtitle1" fontWeight={700} sx={{ mt: 1.5, color: NAVY }}>
              Amount: {formatCurrency(refundOrder.total_price)}
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setRefundOrder(null)} disabled={Boolean(busyOrderId)}>Keep Order</Button>
          <Button
            color="warning"
            variant="contained"
            disabled={Boolean(busyOrderId)}
            onClick={() =>
              runOrderAction(
                refundOrder.order_id,
                () => refundsApi.request(auth.token, refundOrder.order_id, "Customer requested a simulated refund"),
                (d) => d?.message || "Refund request submitted."
              )
            }
          >
            {busyOrderId ? "Submitting…" : "Confirm Request"}
          </Button>
        </DialogActions>
      </Dialog>

      {returnOrder && (
        <ReturnProductDialog
          key={`return-${returnOrder.order_id}`}
          order={returnOrder}
          busy={busyOrderId === returnOrder.order_id}
          onClose={() => setReturnOrder(null)}
          onSubmit={(orderId, payload) =>
            runOrderAction(
              orderId,
              () => returnsApi.request(auth.token, orderId, payload),
              (d) => d?.message || "Return request submitted."
            )
          }
        />
      )}

      {exchangeOrder && (
        <ExchangeProductDialog
          key={`exchange-${exchangeOrder.order_id}`}
          order={exchangeOrder}
          products={products}
          busy={busyOrderId === exchangeOrder.order_id}
          onClose={() => setExchangeOrder(null)}
          onSubmit={(orderId, payload) =>
            runOrderAction(
              orderId,
              () => exchangesApi.request(auth.token, orderId, payload),
              (d) => d?.message || "Exchange request submitted."
            )
          }
        />
      )}
    </Box>
  );
}
