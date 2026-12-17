import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Radio,
  RadioGroup,
  TextField,
  Typography,
} from "@mui/material";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CancelOutlinedIcon from "@mui/icons-material/CancelOutlined";
import LocalShippingOutlinedIcon from "@mui/icons-material/LocalShippingOutlined";
import WarehouseOutlinedIcon from "@mui/icons-material/WarehouseOutlined";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import DashboardIcon from "@mui/icons-material/Dashboard";
import ReceiptLongIcon from "@mui/icons-material/ReceiptLong";
import PaymentIcon from "@mui/icons-material/Payment";
import {
  DELIVERY_AREAS,
  PAYMENT_METHODS,
  formatCurrency,
  formatEta,
  makeRequestId,
  ordersApi,
} from "../api";
import { NAVY } from "../theme";

const CONFIRMED_KEY = "ecart_confirmed_order";
const SIMULATED_DELAY_MS = 3500;

function readSavedConfirmation() {
  try {
    const raw = sessionStorage.getItem(CONFIRMED_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function PlaceOrderPage({
  auth,
  cartItems,
  cartTotal,
  onOrderComplete,
  onRefreshProducts,
  onNavigate,
  onAuthError,
}) {
  const [regionId, setRegionId] = useState(4);
  const [plus, setPlus] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("SIMULATED_UPI");
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState("");
  const [orderSummary, setOrderSummary] = useState(null);
  const [paymentModal, setPaymentModal] = useState(null); // { stage: 'processing'|'success'|'failed', ... }
  const [checkoutSeed, setCheckoutSeed] = useState(() => makeRequestId("chk"));
  const submittingRef = useRef(false);

  useEffect(() => {
    onRefreshProducts();
  }, [onRefreshProducts]);

  // Restore last confirmed order from backend on refresh when cart is empty; clear stale confirmation if user added new cart items
  useEffect(() => {
    if (cartItems.length > 0) {
      sessionStorage.removeItem(CONFIRMED_KEY);
      return undefined;
    }
    if (orderSummary || !auth?.token) return undefined;
    const saved = readSavedConfirmation();
    if (!saved?.orderId) return undefined;

    let active = true;
    ordersApi
      .getById(auth.token, saved.orderId)
      .then((res) => {
        if (!active || !res.data?.order) return;
        const { order, items, shipments, payment } = res.data;
        const etaMin = shipments?.reduce((m, s) => Math.max(m, Number(s.eta_min || 0)), 0) || null;
        setOrderSummary({
          order,
          items: items || [],
          payment,
          allocation: shipments?.length
            ? {
                etaMin,
                split: shipments.length > 1,
                parts: shipments.map((s) => ({
                  warehouseId: s.warehouse_id,
                  warehouseName: s.warehouse_name,
                  shipmentId: s.shipment_id,
                  etaMin: s.eta_min,
                })),
              }
            : null,
          regionName: DELIVERY_AREAS.find((a) => a.id === Number(order.shipping_region_id))?.name || `Region ${order.shipping_region_id}`,
        });
      })
      .catch(() => {
        sessionStorage.removeItem(CONFIRMED_KEY);
      });
    return () => {
      active = false;
    };
  }, [auth?.token, cartItems.length, orderSummary]);

  const stockIssues = cartItems.filter(
    (item) => Number(item.stock_quantity) <= 0 || item.qty > Number(item.stock_quantity)
  );

  const methodInfo = PAYMENT_METHODS.find((m) => m.value === paymentMethod) || PAYMENT_METHODS[0];

  const handleMakePayment = async () => {
    if (submittingRef.current || placing) return;
    setError("");

    if (!auth?.token || !auth?.customer?.customer_id) {
      setError("Please log in before placing an order.");
      return;
    }
    if (cartItems.length === 0) {
      setError("Your shopping cart is empty.");
      return;
    }
    if (stockIssues.length > 0) {
      setError("Some items exceed available stock. Please adjust quantities in your cart.");
      return;
    }

    submittingRef.current = true;
    setPlacing(true);
    setPaymentModal({
      stage: "processing",
      methodLabel: methodInfo.label,
      amount: cartTotal,
    });

    const payload = {
      customer_id: auth.customer.customer_id,
      items: cartItems.map((i) => ({ product_id: i.product_id, quantity: i.qty })),
      region_id: regionId,
      tier: plus ? "PLUS" : "REGULAR",
      payment_method: paymentMethod,
      simulate_payment_failure: paymentMethod !== "SIMULATED_COD" && simulateFailure,
      request_id: checkoutSeed,
    };

    try {
      const [apiOutcome] = await Promise.all([
        ordersApi.place(auth.token, payload).then(
          (res) => ({ ok: true, res }),
          (err) => ({ ok: false, err })
        ),
        new Promise((resolve) => setTimeout(resolve, SIMULATED_DELAY_MS)),
      ]);

      if (!apiOutcome.ok) {
        const err = apiOutcome.err;
        if (err.response?.status === 401) {
          setPaymentModal(null);
          onAuthError?.();
          return;
        }
        const data = err.response?.data || {};
        const isStockOrWarehouseFailure = err.response?.status === 409;
        setCheckoutSeed(makeRequestId("chk"));
        setPaymentModal({
          stage: "failed",
          title: isStockOrWarehouseFailure ? "Order Could Not Be Fulfilled" : "Payment Failed",
          message: data.message || "Payment could not be authorized. No stock was deducted.",
          payment: data.payment || null,
          order: data.order || null,
        });
        await onRefreshProducts();
        return;
      }

      const { order, allocation, payment } = apiOutcome.res.data;
      const orderedItems = cartItems.map((i) => ({
        product_id: i.product_id,
        product_name: i.product_name,
        quantity: i.qty,
        unit_price: i.price,
      }));

      try {
        sessionStorage.setItem(CONFIRMED_KEY, JSON.stringify({ orderId: order.order_id }));
      } catch {
        // Ignore storage errors
      }

      await onOrderComplete(cartItems.map((i) => i.product_id));

      const summary = {
        order,
        items: orderedItems,
        allocation,
        payment,
        confirmedAt: new Date().toISOString(),
        regionName: DELIVERY_AREAS.find((a) => a.id === regionId)?.name || `Region ${regionId}`,
      };
      setPaymentModal({ stage: "success", summary });
    } finally {
      submittingRef.current = false;
      setPlacing(false);
    }
  };

  // Post-order confirmation view
  if (orderSummary) {
    const { order, items, allocation, payment, regionName } = orderSummary;
    const total = Number(order.total_amount || payment?.amount || 0);
    const pmLabel = PAYMENT_METHODS.find((m) => m.value === payment?.payment_method)?.label || payment?.payment_method;

    return (
      <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <Alert icon={<CheckCircleIcon fontSize="inherit" />} severity="success" variant="filled" sx={{ borderRadius: 3, py: 2 }}>
          <Typography variant="h6">
            {payment?.status === "PENDING"
              ? `Order #${order.order_id} Confirmed (Cash on Delivery)`
              : `Payment Successful! Order #${order.order_id} Confirmed`}
          </Typography>
          <Typography variant="body2">
            Scheduled by E1, recorded transactionally by E3, and allocated across warehouses by E2.
          </Typography>
        </Alert>

        <Card>
          <CardContent sx={{ p: { xs: 3, sm: 4 } }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 2, mb: 2 }}>
              <Box>
                <Typography variant="h5" sx={{ color: NAVY }}>
                  Order &amp; Payment Confirmation
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Delivery Area: {regionName} · Tier: {order.order_type} · Method: {pmLabel || "—"}
                </Typography>
              </Box>
              <Typography variant="h5" sx={{ color: NAVY, fontWeight: 800 }}>
                {payment?.status === "PENDING" ? `Due on Delivery: ${formatCurrency(total)}` : `Total Paid: ${formatCurrency(total)}`}
              </Typography>
            </Box>

            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}>
              <Chip label={`Order: ${order.status}`} color="success" size="small" />
              {payment && (
                <Chip
                  label={`Payment: ${payment.status} (Simulated)`}
                  color={payment.status === "PAID" ? "success" : payment.status === "PENDING" ? "warning" : "error"}
                  size="small"
                  variant="outlined"
                />
              )}
              {payment?.transaction_ref && <Chip label={`Ref: ${payment.transaction_ref}`} size="small" variant="outlined" />}
              {payment?.created_at && (
                <Chip label={`Time: ${new Date(payment.created_at).toLocaleString()}`} size="small" variant="outlined" />
              )}
            </Box>

            <Divider sx={{ my: 2 }} />

            <Box sx={{ display: "flex", flexDirection: "column", gap: 1, mb: 2.5 }}>
              {items.map((it) => (
                <Box key={it.product_id} sx={{ display: "flex", justifyContent: "space-between" }}>
                  <Typography variant="body2">
                    <strong>{it.product_name}</strong> × {it.quantity}
                  </Typography>
                  <Typography variant="body2" fontWeight={600}>
                    {formatCurrency(Number(it.unit_price) * Number(it.quantity))}
                  </Typography>
                </Box>
              ))}
            </Box>

            {allocation ? (
              <Box sx={{ bgcolor: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 2, p: 2 }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1 }}>
                  <LocalShippingOutlinedIcon color="primary" fontSize="small" />
                  <Typography variant="subtitle2" sx={{ color: NAVY }}>
                    Estimated Delivery: {formatEta(allocation.etaMin)}
                  </Typography>
                  {allocation.split && <Chip label="Multi-Warehouse Split" size="small" color="info" />}
                </Box>
                {Array.isArray(allocation.parts) &&
                  allocation.parts.map((part) => (
                    <Box key={`${order.order_id}-${part.warehouseId}-${part.shipmentId}`} sx={{ display: "flex", justifyContent: "space-between", py: 0.5, flexWrap: "wrap", gap: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <WarehouseOutlinedIcon fontSize="small" color="action" />
                        <Typography variant="body2">
                          {part.warehouseName || `Warehouse #${part.warehouseId}`} (Shipment #{part.shipmentId})
                        </Typography>
                      </Box>
                      <Typography variant="body2" color="text.secondary">
                        ETA: {formatEta(part.etaMin)}
                      </Typography>
                    </Box>
                  ))}
              </Box>
            ) : (
              <Alert severity="info">Warehouse allocation details are pending confirmation.</Alert>
            )}

            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2, mt: 3.5 }}>
              <Button
                variant="contained"
                startIcon={<ReceiptLongIcon />}
                onClick={() => onNavigate("/orders")}
                sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
              >
                View My Orders
              </Button>
              <Button
                variant="outlined"
                startIcon={<DashboardIcon />}
                onClick={() => onNavigate("/dashboard")}
                sx={{ borderColor: NAVY, color: NAVY }}
              >
                Back to Dashboard
              </Button>
              <Button variant="text" onClick={() => onNavigate("/products")} sx={{ color: NAVY }}>
                Continue Shopping
              </Button>
            </Box>
          </CardContent>
        </Card>
      </Box>
    );
  }

  if (cartItems.length === 0) {
    return (
      <Card>
        <CardContent sx={{ p: 5, textAlign: "center" }}>
          <Typography variant="h5" sx={{ color: NAVY, mb: 1 }}>
            No items to place an order
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            Your shopping cart is empty. Add products before proceeding to checkout.
          </Typography>
          <Button variant="contained" onClick={() => onNavigate("/products")} sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}>
            Browse Products
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: { xs: "flex-start", sm: "center" }, flexDirection: { xs: "column", sm: "row" }, gap: 2 }}>
        <Box>
          <Typography variant="h4" sx={{ color: NAVY }}>
            Checkout &amp; Simulated Payment
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Review your items, choose a simulated payment method, and complete payment.
          </Typography>
        </Box>
        <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={() => onNavigate("/cart")} disabled={placing} sx={{ borderColor: NAVY, color: NAVY }}>
          Back to Cart
        </Button>
      </Box>

      {error && <Alert severity="error">{error}</Alert>}

      {stockIssues.length > 0 && (
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => onNavigate("/cart")}>Update Cart</Button>}>
          Insufficient stock for: {stockIssues.map((i) => `${i.product_name} (requested ${i.qty}, available ${i.stock_quantity})`).join(", ")}.
        </Alert>
      )}

      <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "1fr", md: "3fr 2fr" }, alignItems: "start" }}>
        <Card>
          <CardContent sx={{ p: 3 }}>
            <Typography variant="h6" sx={{ color: NAVY, mb: 2 }}>
              Order Summary
            </Typography>
            {cartItems.map((item, idx) => (
              <Box key={item.product_id}>
                {idx > 0 && <Divider sx={{ my: 1.5 }} />}
                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 2 }}>
                  <Box>
                    <Typography variant="subtitle1" fontWeight={600} sx={{ color: NAVY }}>{item.product_name}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {formatCurrency(item.price)} × {item.qty} (In Stock: {item.stock_quantity})
                    </Typography>
                  </Box>
                  <Typography variant="subtitle1" fontWeight={700} sx={{ color: NAVY }}>
                    {formatCurrency(item.qty * Number(item.price))}
                  </Typography>
                </Box>
              </Box>
            ))}
            <Divider sx={{ my: 2 }} />
            <Box sx={{ display: "flex", justifyContent: "space-between" }}>
              <Typography variant="h6" sx={{ color: NAVY }}>Total Amount</Typography>
              <Typography variant="h5" sx={{ color: NAVY, fontWeight: 800 }}>{formatCurrency(cartTotal)}</Typography>
            </Box>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ p: 3 }}>
            <Typography variant="h6" sx={{ color: NAVY, mb: 2 }}>
              Delivery &amp; Payment Method
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Customer: <strong>{auth?.customer?.name}</strong> ({auth?.customer?.email})
            </Typography>

            <TextField
              select
              label="Delivery Area"
              fullWidth
              size="small"
              value={regionId}
              onChange={(e) => setRegionId(Number(e.target.value))}
              disabled={placing}
              sx={{ mb: 2 }}
            >
              {DELIVERY_AREAS.map((area) => (
                <MenuItem key={area.id} value={area.id}>{area.name}</MenuItem>
              ))}
            </TextField>

            <FormControlLabel
              control={<Checkbox checked={plus} onChange={(e) => setPlus(e.target.checked)} disabled={placing} />}
              label="Plus Delivery (E1 priority + fastest E2 warehouse)"
              sx={{ mb: 1.5 }}
            />

            <Typography variant="subtitle2" sx={{ color: NAVY, mb: 1 }}>
              Select Payment Method (Simulated)
            </Typography>
            <RadioGroup value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} sx={{ gap: 1, mb: 1.5 }}>
              {PAYMENT_METHODS.map((pm) => (
                <Box
                  key={pm.value}
                  onClick={() => !placing && setPaymentMethod(pm.value)}
                  sx={{
                    border: paymentMethod === pm.value ? `2px solid ${NAVY}` : "1px solid #cbd5e1",
                    borderRadius: 2,
                    px: 1.5,
                    py: 1,
                    cursor: placing ? "default" : "pointer",
                    bgcolor: paymentMethod === pm.value ? "#eff6ff" : "#ffffff",
                  }}
                >
                  <FormControlLabel
                    value={pm.value}
                    control={<Radio size="small" />}
                    disabled={placing}
                    label={
                      <Box>
                        <Typography variant="body2" fontWeight={700} sx={{ color: NAVY }}>{pm.label}</Typography>
                        <Typography variant="caption" color="text.secondary">{pm.hint}</Typography>
                      </Box>
                    }
                    sx={{ m: 0, width: "100%" }}
                  />
                </Box>
              ))}
            </RadioGroup>

            {paymentMethod !== "SIMULATED_COD" && (
              <FormControlLabel
                control={<Checkbox size="small" checked={simulateFailure} onChange={(e) => setSimulateFailure(e.target.checked)} disabled={placing} />}
                label={<Typography variant="caption" color="text.secondary">Simulate declined payment (tests failure handling)</Typography>}
                sx={{ mb: 1.5 }}
              />
            )}

            <Button
              variant="contained"
              color="success"
              fullWidth
              size="large"
              disabled={placing || stockIssues.length > 0}
              startIcon={placing ? <CircularProgress size={18} color="inherit" /> : <PaymentIcon />}
              onClick={handleMakePayment}
              sx={{ py: 1.3 }}
            >
              {placing ? "Processing..." : `Make Payment (${formatCurrency(cartTotal)})`}
            </Button>
          </CardContent>
        </Card>
      </Box>

      {/* Simulated Payment Processing & Result Dialog */}
      <Dialog open={Boolean(paymentModal)} maxWidth="xs" fullWidth>
        {paymentModal?.stage === "processing" && (
          <>
            <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Simulated Payment Gateway</DialogTitle>
            <DialogContent sx={{ py: 4, textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
              <CircularProgress size={48} sx={{ color: NAVY }} />
              <Typography variant="h6" sx={{ color: NAVY }}>Processing your payment...</Typography>
              <Typography variant="body2" color="text.secondary">
                {paymentModal.methodLabel} · {formatCurrency(paymentModal.amount)}
              </Typography>
              <LinearProgress sx={{ width: "100%", borderRadius: 1 }} />
              <Typography variant="caption" color="text.secondary">
                Validating order in E3 and confirming with the backend. Do not refresh.
              </Typography>
            </DialogContent>
          </>
        )}

        {paymentModal?.stage === "success" && (
          <>
            <DialogTitle sx={{ bgcolor: "#15803d", color: "#ffffff", display: "flex", alignItems: "center", gap: 1 }}>
              <CheckCircleIcon />
              {paymentModal.summary.payment?.status === "PENDING"
                ? "Order Confirmed (Cash on Delivery)"
                : "Payment Successful!"}
            </DialogTitle>
            <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 1 }}>
              <Typography variant="body2"><strong>Order ID:</strong> #{paymentModal.summary.order.order_id}</Typography>
              <Typography variant="body2"><strong>Payment Reference:</strong> {paymentModal.summary.payment?.transaction_ref || "—"}</Typography>
              <Typography variant="body2">
                <strong>Payment Method:</strong>{" "}
                {PAYMENT_METHODS.find((m) => m.value === paymentModal.summary.payment?.payment_method)?.label || paymentModal.summary.payment?.payment_method}
              </Typography>
              <Typography variant="body2">
                <strong>{paymentModal.summary.payment?.status === "PENDING" ? "Amount Due:" : "Amount Paid:"}</strong>{" "}
                {formatCurrency(paymentModal.summary.payment?.amount ?? paymentModal.summary.order.total_amount)}
              </Typography>
              <Typography variant="body2">
                <strong>Payment Status:</strong>{" "}
                <Chip
                  size="small"
                  label={paymentModal.summary.payment?.status || "PAID"}
                  color={paymentModal.summary.payment?.status === "PAID" ? "success" : "warning"}
                />
              </Typography>
              <Typography variant="body2">
                <strong>Date &amp; Time:</strong>{" "}
                {new Date(paymentModal.summary.payment?.created_at || paymentModal.summary.confirmedAt).toLocaleString()}
              </Typography>
              <Button
                variant="contained"
                fullWidth
                sx={{ mt: 2, bgcolor: NAVY }}
                onClick={() => {
                  const s = paymentModal.summary;
                  setPaymentModal(null);
                  setOrderSummary(s);
                }}
              >
                Continue to Order Confirmation
              </Button>
            </DialogContent>
          </>
        )}

        {paymentModal?.stage === "failed" && (
          <>
            <DialogTitle sx={{ bgcolor: "#b91c1c", color: "#ffffff", display: "flex", alignItems: "center", gap: 1 }}>
              <CancelOutlinedIcon /> {paymentModal.title || "Payment Failed"}
            </DialogTitle>
            <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
              <Alert severity="error">{paymentModal.message}</Alert>
              {paymentModal.payment && (
                <Box sx={{ bgcolor: "#f8fafc", p: 1.5, borderRadius: 2, border: "1px solid #e2e8f0" }}>
                  <Typography variant="caption" display="block"><strong>Order ID:</strong> #{paymentModal.order?.order_id}</Typography>
                  <Typography variant="caption" display="block"><strong>Payment Ref:</strong> {paymentModal.payment.transaction_ref}</Typography>
                  <Typography variant="caption" display="block"><strong>Status:</strong> {paymentModal.payment.status}</Typography>
                </Box>
              )}
              <Button variant="contained" fullWidth onClick={() => setPaymentModal(null)} sx={{ bgcolor: NAVY }}>
                Try Another Payment Method
              </Button>
            </DialogContent>
          </>
        )}
      </Dialog>
    </Box>
  );
}
