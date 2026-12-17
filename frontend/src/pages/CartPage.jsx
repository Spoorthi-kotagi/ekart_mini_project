import {
  Box,
  Card,
  CardContent,
  Typography,
  Button,
  IconButton,
  Divider,
  Alert,
  Chip,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import RemoveIcon from "@mui/icons-material/Remove";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import ShoppingCartOutlinedIcon from "@mui/icons-material/ShoppingCartOutlined";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { formatCurrency } from "../api";
import { NAVY } from "../theme";

export default function CartPage({
  customer,
  cartItems,
  cartTotal,
  onSetQty,
  onRemoveItem,
  onNavigate,
}) {
  const hasStockConflict = cartItems.some(
    (item) => Number(item.stock_quantity) <= 0 || item.qty > Number(item.stock_quantity)
  );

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
            Shopping Cart
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Items selected by {customer?.name} ({customer?.email})
          </Typography>
        </Box>

        <Button
          variant="outlined"
          startIcon={<ArrowBackIcon />}
          onClick={() => onNavigate("/products")}
          sx={{ borderColor: NAVY, color: NAVY }}
        >
          Continue Shopping
        </Button>
      </Box>

      {cartItems.length === 0 ? (
        <Card>
          <CardContent sx={{ py: 7, px: 3, textAlign: "center" }}>
            <ShoppingCartOutlinedIcon sx={{ fontSize: 56, color: "#94a3b8", mb: 1.5 }} />
            <Typography variant="h6" sx={{ color: NAVY, mb: 1 }}>
              Your shopping cart is empty
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              Explore our product catalog and add items to begin your order.
            </Typography>
            <Button
              variant="contained"
              onClick={() => onNavigate("/products")}
              sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
            >
              Continue Shopping
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Box
          sx={{
            display: "grid",
            gap: 3,
            gridTemplateColumns: { xs: "1fr", md: "2fr 1fr" },
            alignItems: "start",
          }}
        >
          <Card>
            <CardContent sx={{ p: { xs: 2, sm: 3 } }}>
              {hasStockConflict && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                  One or more items exceed available stock. Please adjust quantities before placing your order.
                </Alert>
              )}

              {cartItems.map((item, idx) => {
                const stock = Number(item.stock_quantity);
                const subtotal = item.qty * Number(item.price);
                const exceedsStock = item.qty > stock || stock <= 0;

                return (
                  <Box key={item.product_id}>
                    {idx > 0 && <Divider sx={{ my: 2 }} />}
                    <Box
                      sx={{
                        display: "flex",
                        flexDirection: { xs: "column", sm: "row" },
                        alignItems: { xs: "flex-start", sm: "center" },
                        justifyContent: "space-between",
                        gap: 2,
                      }}
                    >
                      <Box sx={{ flexGrow: 1 }}>
                        <Typography variant="h6" sx={{ color: NAVY }}>
                          {item.product_name}
                        </Typography>
                        <Typography variant="body2" color="text.secondary" sx={{ mb: 0.75 }}>
                          Unit Price: {formatCurrency(item.price)}
                        </Typography>
                        <Chip
                          size="small"
                          label={stock > 0 ? `Available Stock: ${stock}` : "Out of Stock"}
                          color={exceedsStock ? "error" : "default"}
                          variant="outlined"
                        />
                      </Box>

                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <IconButton
                          size="small"
                          aria-label={`Decrease quantity for ${item.product_name}`}
                          disabled={item.qty <= 1}
                          onClick={() => onSetQty(item, item.qty - 1)}
                          sx={{ border: "1px solid #cbd5e1" }}
                        >
                          <RemoveIcon fontSize="small" />
                        </IconButton>

                        <Typography
                          sx={{
                            minWidth: 32,
                            textAlign: "center",
                            fontWeight: 700,
                            fontSize: "1rem",
                          }}
                        >
                          {item.qty}
                        </Typography>

                        <IconButton
                          size="small"
                          aria-label={`Increase quantity for ${item.product_name}`}
                          disabled={item.qty >= stock}
                          onClick={() => onSetQty(item, item.qty + 1)}
                          sx={{ border: "1px solid #cbd5e1" }}
                        >
                          <AddIcon fontSize="small" />
                        </IconButton>
                      </Box>

                      <Box sx={{ minWidth: 110, textAlign: { xs: "left", sm: "right" } }}>
                        <Typography variant="caption" color="text.secondary" display="block">
                          Subtotal
                        </Typography>
                        <Typography variant="subtitle1" sx={{ fontWeight: 700, color: NAVY }}>
                          {formatCurrency(subtotal)}
                        </Typography>
                      </Box>

                      <Button
                        size="small"
                        color="error"
                        startIcon={<DeleteOutlinedIcon />}
                        onClick={() => onRemoveItem(item.product_id)}
                      >
                        Remove
                      </Button>
                    </Box>
                  </Box>
                );
              })}
            </CardContent>
          </Card>

          <Card>
            <CardContent sx={{ p: 3 }}>
              <Typography variant="h6" sx={{ color: NAVY, mb: 2 }}>
                Order Summary
              </Typography>

              <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1 }}>
                <Typography color="text.secondary">Total Items</Typography>
                <Typography fontWeight={600}>
                  {cartItems.reduce((sum, item) => sum + item.qty, 0)}
                </Typography>
              </Box>

              <Divider sx={{ my: 2 }} />

              <Box sx={{ display: "flex", justifyContent: "space-between", mb: 3 }}>
                <Typography variant="h6" sx={{ color: NAVY }}>
                  Cart Total
                </Typography>
                <Typography variant="h5" sx={{ color: NAVY, fontWeight: 800 }}>
                  {formatCurrency(cartTotal)}
                </Typography>
              </Box>

              <Button
                variant="contained"
                fullWidth
                size="large"
                disabled={hasStockConflict}
                startIcon={<CheckCircleIcon />}
                onClick={() => onNavigate("/place-order")}
                sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" }, mb: 1.5 }}
              >
                Place Order
              </Button>

              <Button
                variant="outlined"
                fullWidth
                onClick={() => onNavigate("/products")}
                sx={{ borderColor: NAVY, color: NAVY }}
              >
                Continue Shopping
              </Button>
            </CardContent>
          </Card>
        </Box>
      )}
    </Box>
  );
}
