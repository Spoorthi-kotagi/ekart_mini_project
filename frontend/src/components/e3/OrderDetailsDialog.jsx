import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Typography,
} from "@mui/material";
import { formatCurrency, ordersApi } from "../../api";
import { NAVY } from "../../theme";
import { StatusChip } from "./e3Shared";
import { apiErrorMessage, formatDateTime, paymentMethodLabel, useRemoteData } from "./e3Utils";

function Field({ label, children }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" display="block">
        {label}
      </Typography>
      <Typography variant="body2" fontWeight={600} sx={{ wordBreak: "break-word" }} component="div">
        {children ?? "—"}
      </Typography>
    </Box>
  );
}

const grid = { display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr 1fr", sm: "repeat(3, 1fr)" } };
const NON_CANCELLABLE = ["CANCELLED", "FAILED", "PACKED", "SHIPPED", "DELIVERED"];

/**
 * Per-order payment + refund detail from GET /api/orders/:id (the only existing API that
 * exposes payment method, transaction reference and refund reference).
 * When `allowCancel` is set, staff can cancel through POST /api/orders/:id/cancel, which is the
 * backend flow that triggers the simulated E3 refund. The refund result shown afterwards is
 * exactly what the backend returned.
 */
export default function OrderDetailsDialog({ orderId, token, allowCancel = false, onClose, onAuthError, onOrderChanged }) {
  const [reload, setReload] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [outcome, setOutcome] = useState(null); // { severity, text }

  const { data, error, loading } = useRemoteData(
    async () => (await ordersApi.getById(token, orderId)).data,
    `${orderId}|${reload}`,
    onAuthError,
    `Could not load details for order #${orderId}.`
  );

  const order = data?.order;
  const payment = data?.payment;
  const items = data?.items || [];
  const returnsList = data?.returns || [];
  const exchangesList = data?.exchanges || [];
  const canCancel = allowCancel && order && !NON_CANCELLABLE.includes(order.status);

  const handleCancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    setOutcome(null);
    try {
      const res = await ordersApi.cancel(token, orderId, "Cancelled by staff from Operations Console");
      const refund = res.data?.refund;
      let text = res.data?.message || `Order #${orderId} cancelled.`;
      if (res.data?.alreadyCancelled) {
        text = "The backend reports this order was already cancelled.";
      } else if (refund) {
        text += ` Backend refund record: ${refund.status}, ref ${refund.refund_ref} (simulated).`;
      } else {
        text += " The backend returned no refund record (the payment may not have been PAID).";
      }
      setOutcome({ severity: "success", text });
      setConfirming(false);
      setReload((n) => n + 1);
      if (onOrderChanged) await onOrderChanged();
    } catch (err) {
      if (err?.response?.status === 401) {
        onAuthError?.();
        return;
      }
      setOutcome({ severity: "error", text: apiErrorMessage(err, `Could not cancel order #${orderId}.`) });
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Dialog open onClose={cancelling ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Order #{orderId} — payment &amp; refund</DialogTitle>
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
        {loading && (
          <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
            <CircularProgress size={28} />
          </Box>
        )}
        {error && <Alert severity="error">{error}</Alert>}
        {outcome && <Alert severity={outcome.severity}>{outcome.text}</Alert>}

        {order && (
          <>
            <Typography variant="subtitle2" sx={{ color: NAVY, mt: 1 }}>
              Order
            </Typography>
            <Box sx={grid}>
              <Field label="Customer">{order.customer_name || "—"}</Field>
              <Field label="Order status">
                <StatusChip status={order.status} />
              </Field>
              <Field label="Placed">{formatDateTime(order.created_at)}</Field>
              <Field label="Order total">{order.total_amount != null ? formatCurrency(order.total_amount) : "—"}</Field>
              {order.cancellation_reason && <Field label="Cancellation reason">{order.cancellation_reason}</Field>}
            </Box>
            {items.length > 0 && (
              <Typography variant="body2" color="text.secondary">
                {items.map((i) => `${i.product_name} × ${i.quantity}`).join(" · ")}
              </Typography>
            )}

            <Divider />
            <Typography variant="subtitle2" sx={{ color: NAVY }}>
              Payment {payment?.is_simulated ? "(simulated)" : ""}
            </Typography>
            {payment ? (
              <Box sx={grid}>
                <Field label="Status">
                  <StatusChip status={payment.status} />
                </Field>
                <Field label="Amount">
                  {payment.amount != null ? formatCurrency(payment.amount) : "—"}
                  {payment.currency ? ` ${payment.currency}` : ""}
                </Field>
                <Field label="Method">{paymentMethodLabel(payment.payment_method)}</Field>
                <Field label="Transaction ref">{payment.transaction_ref}</Field>
                <Field label="Paid / created">{formatDateTime(payment.created_at)}</Field>
                <Field label="Last updated">{formatDateTime(payment.updated_at)}</Field>
              </Box>
            ) : (
              <Alert severity="warning">The backend has no payment record for this order.</Alert>
            )}

            <Divider />
            <Typography variant="subtitle2" sx={{ color: NAVY }}>
              Refund (simulated)
            </Typography>
            {payment?.refund_id ? (
              <Box sx={grid}>
                <Field label="Status">
                  <StatusChip status={payment.refund_status} />
                </Field>
                <Field label="Refund amount">
                  {payment.refund_amount != null ? formatCurrency(payment.refund_amount) : "—"}
                </Field>
                <Field label="Refund ref">{payment.refund_ref}</Field>
                <Field label="Refunded on">{formatDateTime(payment.refunded_at)}</Field>
                <Field label="Reason">{payment.refund_reason}</Field>
              </Box>
            ) : (
              <Typography variant="body2" color="text.secondary">
                No refund record exists for this order.
                {order.status === "CANCELLED" && " It was cancelled without a PAID payment to refund."}
              </Typography>
            )}

            {(returnsList.length > 0 || exchangesList.length > 0) && (
              <>
                <Divider />
                <Typography variant="subtitle2" sx={{ color: NAVY }}>
                  Returns &amp; Exchanges
                </Typography>
                {returnsList.map((ret) => (
                  <Alert key={ret.return_id} severity={ret.status === "REJECTED" ? "error" : ret.status === "COMPLETED" ? "success" : "info"} sx={{ py: 0.5 }}>
                    <strong>Return {ret.return_ref}</strong> — {ret.product_name} × {ret.quantity} · Status: <strong>{ret.status}</strong>
                  </Alert>
                ))}
                {exchangesList.map((exc) => (
                  <Alert key={exc.exchange_id} severity={exc.status === "REJECTED" ? "error" : exc.status === "COMPLETED" ? "success" : "info"} sx={{ py: 0.5 }}>
                    <strong>Exchange {exc.exchange_ref}</strong> — {exc.original_product_name} → {exc.replacement_product_name} × {exc.quantity} · Status: <strong>{exc.status}</strong>
                  </Alert>
                ))}
              </>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>
        {canCancel && !confirming && (
          <Button color="error" variant="outlined" onClick={() => setConfirming(true)} disabled={cancelling}>
            Cancel order…
          </Button>
        )}
        {canCancel && confirming && (
          <>
            <Typography variant="body2" color="error" sx={{ mr: 1 }}>
              Cancel order #{orderId}? Stock is restored and a simulated refund is issued if it was paid.
            </Typography>
            <Button onClick={() => setConfirming(false)} disabled={cancelling}>
              Keep order
            </Button>
            <Button color="error" variant="contained" onClick={handleCancel} disabled={cancelling}>
              {cancelling ? "Cancelling…" : "Confirm cancel"}
            </Button>
          </>
        )}
        <Box sx={{ flexGrow: 1 }} />
        <Button onClick={onClose} disabled={cancelling}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
