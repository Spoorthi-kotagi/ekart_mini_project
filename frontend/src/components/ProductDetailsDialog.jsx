import { useEffect, useState } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Typography,
  Box,
  Chip,
  Button,
  Divider,
  CircularProgress,
  Alert,
} from "@mui/material";
import WarehouseOutlinedIcon from "@mui/icons-material/WarehouseOutlined";
import AddShoppingCartIcon from "@mui/icons-material/AddShoppingCart";
import { formatCurrency, productsApi } from "../api";
import { NAVY } from "../theme";

export default function ProductDetailsDialog({ product, open, inCartQty = 0, onClose, onAddToCart }) {
  const [detailState, setDetailState] = useState({ productId: null, data: null, error: "" });

  useEffect(() => {
    if (!open || !product?.product_id) return undefined;
    let active = true;
    productsApi
      .getById(product.product_id)
      .then((res) => {
        if (active) setDetailState({ productId: product.product_id, data: res.data, error: "" });
      })
      .catch((err) => {
        if (active) {
          setDetailState({
            productId: product.product_id,
            data: null,
            error: err.response?.data?.message || "Could not load warehouse stock details.",
          });
        }
      });
    return () => {
      active = false;
    };
  }, [open, product?.product_id]);

  if (!product) return null;

  const isCurrent = detailState.productId === product.product_id;
  const loading = open && !isCurrent;
  const detail = isCurrent ? detailState.data : null;
  const error = isCurrent ? detailState.error : "";
  const data = detail || product;
  const stock = Number(data.stock_quantity || 0);
  const outOfStock = stock <= 0;
  const reachedLimit = inCartQty >= stock;
  const warehouses = Array.isArray(detail?.warehouses) ? detail.warehouses : [];

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff", py: 2 }}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
          <Typography variant="h6" sx={{ fontWeight: 700, color: "#ffffff" }}>
            {data.product_name}
          </Typography>
          {data.sku && (
            <Chip
              label={data.sku}
              size="small"
              sx={{ bgcolor: "rgba(255,255,255,0.16)", color: "#ffffff", fontWeight: 600 }}
            />
          )}
        </Box>
      </DialogTitle>

      <DialogContent sx={{ pt: 3 }}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, mb: 2 }}>
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            <Chip
              label={outOfStock ? "Out of Stock" : `Total Available: ${stock}`}
              color={outOfStock ? "error" : "success"}
              size="small"
            />
            {data.category && <Chip label={data.category} size="small" variant="outlined" />}
            {inCartQty > 0 && <Chip label={`In Cart: ${inCartQty}`} color="primary" size="small" variant="outlined" />}
          </Box>
          <Typography variant="h5" sx={{ color: NAVY, fontWeight: 800 }}>
            {formatCurrency(data.price)}
          </Typography>
        </Box>

        <Typography variant="body1" color="text.secondary" sx={{ mb: 2.5 }}>
          {data.description || "Available for multi-warehouse fulfilment."}
        </Typography>

        <Divider sx={{ my: 2 }} />

        <Typography variant="subtitle2" sx={{ color: NAVY, mb: 1.5, fontWeight: 700 }}>
          Warehouse Stock Availability (E2 / E3 Live Inventory)
        </Typography>

        {loading ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}>
            <CircularProgress size={24} />
          </Box>
        ) : error ? (
          <Alert severity="warning">{error}</Alert>
        ) : warehouses.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Warehouse breakdown unavailable.
          </Typography>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {warehouses.map((wh) => (
              <Box
                key={wh.warehouse_id}
                sx={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  bgcolor: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  borderRadius: 1.5,
                  px: 1.5,
                  py: 1,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  <WarehouseOutlinedIcon fontSize="small" color="action" />
                  <Typography variant="body2" fontWeight={600}>
                    {wh.warehouse_name}
                  </Typography>
                </Box>
                <Chip
                  size="small"
                  label={`${wh.quantity_available} unit(s)`}
                  color={Number(wh.quantity_available) > 0 ? "success" : "default"}
                  variant="outlined"
                />
              </Box>
            ))}
          </Box>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button onClick={onClose} sx={{ color: NAVY }}>
          Close
        </Button>
        <Button
          variant="contained"
          disabled={outOfStock || reachedLimit}
          startIcon={<AddShoppingCartIcon />}
          onClick={() => onAddToCart(product)}
          sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
        >
          {outOfStock ? "Out of Stock" : reachedLimit ? "Max Stock in Cart" : "Add to Cart"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
