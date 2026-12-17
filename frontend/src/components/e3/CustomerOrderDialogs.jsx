import { useState } from "react";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { formatCurrency } from "../../api";
import { NAVY } from "../../theme";

export function CancelOrderDialog({ order, busy, onClose, onConfirm }) {
  const [reason, setReason] = useState("Cancelled by customer from My Orders");
  if (!order) return null;
  const isPaid = order.payment_status === "PAID";

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Cancel Order #{order.order_id}?</DialogTitle>
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Alert severity={isPaid ? "info" : "warning"}>
          {isPaid
            ? `This paid order (${formatCurrency(order.total_price)}) will be cancelled, reserved stock will be restored, and a simulated refund will be issued.`
            : "This COD/unpaid order will be cancelled and reserved stock will be restored. No refund will be created because no payment was collected."}
        </Alert>
        <TextField
          label="Cancellation reason"
          size="small"
          fullWidth
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          disabled={busy}
        />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={busy}>Keep Order</Button>
        <Button color="error" variant="contained" disabled={busy} onClick={() => onConfirm(order.order_id, reason)}>
          {busy ? "Cancelling…" : "Confirm Cancel"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function ReturnProductDialog({ order, busy, onClose, onSubmit }) {
  const items = order?.items || [];
  const [productId, setProductId] = useState(items[0]?.product_id || order?.product_id || "");
  const selected = items.find((i) => Number(i.product_id) === Number(productId)) || items[0];
  const maxQty = Number(selected?.quantity || order?.quantity || 1);
  const [quantity, setQuantity] = useState(maxQty);
  const [reason, setReason] = useState("");

  if (!order) return null;

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Return Product — Order #{order.order_id}</DialogTitle>
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
        <Typography variant="body2" color="text.secondary">
          Inventory is restored only after staff approve and verify receipt of the returned product.
        </Typography>
        {items.length > 1 && (
          <TextField
            select
            label="Product to return"
            size="small"
            fullWidth
            value={productId}
            onChange={(e) => {
              const pid = Number(e.target.value);
              setProductId(pid);
              const next = items.find((i) => Number(i.product_id) === pid);
              if (next) setQuantity(Number(next.quantity));
            }}
          >
            {items.map((it) => (
              <MenuItem key={it.product_id} value={it.product_id}>
                {it.product_name} (Ordered: {it.quantity})
              </MenuItem>
            ))}
          </TextField>
        )}
        <TextField
          label={`Quantity (max ${maxQty})`}
          type="number"
          size="small"
          fullWidth
          slotProps={{ htmlInput: { min: 1, max: maxQty } }}
          value={quantity}
          onChange={(e) => setQuantity(Math.min(maxQty, Math.max(1, Number(e.target.value) || 1)))}
        />
        <TextField
          label="Return reason"
          size="small"
          fullWidth
          required
          multiline
          rows={2}
          placeholder="e.g., Damaged on arrival, wrong size, no longer needed"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button
          variant="contained"
          disabled={busy || !reason.trim()}
          sx={{ bgcolor: NAVY }}
          onClick={() => onSubmit(order.order_id, { product_id: Number(productId), quantity: Number(quantity), reason })}
        >
          {busy ? "Submitting…" : "Submit Return"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function ExchangeProductDialog({ order, products, busy, onClose, onSubmit }) {
  const items = order?.items || [];
  const activeProducts = products.filter((p) => Number(p.stock_quantity) > 0);
  const selectableProducts = activeProducts.length ? activeProducts : products;
  const initialOrigPid = items[0]?.product_id || order?.product_id || "";
  const initialRepPid = selectableProducts.some((p) => Number(p.product_id) === Number(initialOrigPid))
    ? initialOrigPid
    : (selectableProducts[0]?.product_id ?? initialOrigPid);

  const [originalProductId, setOriginalProductId] = useState(initialOrigPid);
  const selected = items.find((i) => Number(i.product_id) === Number(originalProductId)) || items[0];
  const maxQty = Number(selected?.quantity || order?.quantity || 1);
  const [quantity, setQuantity] = useState(maxQty);
  const [replacementProductId, setReplacementProductId] = useState(initialRepPid);
  const [reason, setReason] = useState("");

  if (!order) return null;

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>Exchange Product — Order #{order.order_id}</DialogTitle>
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
        <Alert severity="info">
          Choosing an exchange schedules a replacement through E2 warehouses instead of issuing a refund.
        </Alert>
        {items.length > 1 && (
          <TextField
            select
            label="Original product"
            size="small"
            fullWidth
            value={originalProductId}
            onChange={(e) => {
              const pid = Number(e.target.value);
              setOriginalProductId(pid);
              setReplacementProductId(pid);
              const next = items.find((i) => Number(i.product_id) === pid);
              if (next) setQuantity(Number(next.quantity));
            }}
          >
            {items.map((it) => (
              <MenuItem key={it.product_id} value={it.product_id}>
                {it.product_name} (Ordered: {it.quantity})
              </MenuItem>
            ))}
          </TextField>
        )}
        <TextField
          select
          label="Replacement product"
          size="small"
          fullWidth
          value={replacementProductId}
          onChange={(e) => setReplacementProductId(Number(e.target.value))}
        >
          {selectableProducts.map((p) => (
            <MenuItem key={p.product_id} value={p.product_id}>
              {p.product_name} (In stock: {p.stock_quantity})
            </MenuItem>
          ))}
        </TextField>
        <TextField
          label={`Quantity (max ${maxQty})`}
          type="number"
          size="small"
          fullWidth
          slotProps={{ htmlInput: { min: 1, max: maxQty } }}
          value={quantity}
          onChange={(e) => setQuantity(Math.min(maxQty, Math.max(1, Number(e.target.value) || 1)))}
        />
        <TextField
          label="Exchange reason"
          size="small"
          fullWidth
          required
          multiline
          rows={2}
          placeholder="e.g., Defective unit, prefer another item"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button
          variant="contained"
          disabled={busy || !reason.trim() || !replacementProductId}
          sx={{ bgcolor: NAVY }}
          onClick={() =>
            onSubmit(order.order_id, {
              product_id: Number(originalProductId),
              replacement_product_id: Number(replacementProductId),
              quantity: Number(quantity),
              reason,
            })
          }
        >
          {busy ? "Submitting…" : "Submit Exchange"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
