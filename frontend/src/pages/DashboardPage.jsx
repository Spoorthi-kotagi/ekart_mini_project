import { useEffect, useState } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Button,
  Chip,
  CircularProgress,
  Alert,
  LinearProgress,
} from "@mui/material";
import StorefrontIcon from "@mui/icons-material/Storefront";
import ShoppingCartIcon from "@mui/icons-material/ShoppingCart";
import ReceiptLongIcon from "@mui/icons-material/ReceiptLong";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import AddShoppingCartIcon from "@mui/icons-material/AddShoppingCart";
import Inventory2OutlinedIcon from "@mui/icons-material/Inventory2Outlined";
import WarehouseOutlinedIcon from "@mui/icons-material/WarehouseOutlined";
import MonitorHeartIcon from "@mui/icons-material/MonitorHeart";
import { formatCurrency, isStaffOrAdmin, monitoringApi } from "../api";
import { NAVY } from "../theme";
import ProductDetailsDialog from "../components/ProductDetailsDialog";

export default function DashboardPage({
  token,
  customer,
  products,
  productsLoading,
  cartMap,
  cartCount,
  cartTotal,
  ordersCount,
  onAddToCart,
  onNavigate,
}) {
  const [summary, setSummary] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const inStockCount = products.filter((p) => Number(p.stock_quantity) > 0).length;
  const previewProducts = products.slice(0, 4);
  const staffUser = isStaffOrAdmin(customer);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    monitoringApi
      .summary(token)
      .then((res) => {
        if (active) setSummary(res.data);
      })
      .catch(() => {
        // Non-blocking telemetry
      });
    return () => {
      active = false;
    };
  }, [token, products.length, ordersCount]);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {/* Welcome Hero Banner */}
      <Card
        sx={{
          background: `linear-gradient(120deg, ${NAVY} 0%, #1e3a8a 100%)`,
          color: "#ffffff",
          border: "none",
          borderRadius: 4,
        }}
      >
        <CardContent sx={{ p: { xs: 3, md: 4.5 } }}>
          <Chip
            label={staffUser ? `${customer.role} Portal` : "Customer Portal"}
            size="small"
            sx={{
              bgcolor: "rgba(147,197,253,0.2)",
              color: "#bfdbfe",
              fontWeight: 600,
              mb: 1.5,
            }}
          />
          <Typography variant="h4" sx={{ color: "#ffffff", mb: 1 }}>
            Welcome, {customer?.name}!
          </Typography>
          <Typography variant="body1" sx={{ color: "#dbeafe", maxWidth: 640, mb: 3 }}>
            Browse available products, manage your shopping cart, and place orders backed by E1
            concurrent scheduling, E3 atomic transactions, and E2 multi-warehouse delivery optimization.
          </Typography>

          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5 }}>
            <Button
              variant="contained"
              endIcon={<ArrowForwardIcon />}
              onClick={() => onNavigate("/products")}
              sx={{
                bgcolor: "#ffffff",
                color: NAVY,
                "&:hover": { bgcolor: "#e2e8f0" },
              }}
            >
              Browse All Products
            </Button>
            <Button
              variant="outlined"
              startIcon={<ShoppingCartIcon />}
              onClick={() => onNavigate("/cart")}
              sx={{
                borderColor: "rgba(255,255,255,0.45)",
                color: "#ffffff",
                "&:hover": { borderColor: "#ffffff", bgcolor: "rgba(255,255,255,0.1)" },
              }}
            >
              Shopping Cart ({cartCount})
            </Button>
            <Button
              variant="outlined"
              startIcon={<ReceiptLongIcon />}
              onClick={() => onNavigate("/orders")}
              sx={{
                borderColor: "rgba(255,255,255,0.45)",
                color: "#ffffff",
                "&:hover": { borderColor: "#ffffff", bgcolor: "rgba(255,255,255,0.1)" },
              }}
            >
              My Orders
            </Button>
            {staffUser && (
              <Button
                variant="outlined"
                startIcon={<MonitorHeartIcon />}
                onClick={() => onNavigate("/operations")}
                sx={{
                  borderColor: "rgba(147,197,253,0.7)",
                  color: "#bfdbfe",
                  "&:hover": { borderColor: "#ffffff", bgcolor: "rgba(255,255,255,0.1)" },
                }}
              >
                Operations Console
              </Button>
            )}
          </Box>
        </CardContent>
      </Card>

      {/* Summary Metrics */}
      <Box
        sx={{
          display: "grid",
          gap: 2.5,
          gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" },
        }}
      >
        <Card>
          <CardContent sx={{ p: 3 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
              <Typography variant="body2" color="text.secondary" fontWeight={600}>
                Catalog Products
              </Typography>
              <Inventory2OutlinedIcon sx={{ color: NAVY }} />
            </Box>
            <Typography variant="h4" sx={{ color: NAVY }}>
              {products.length}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {inStockCount} currently in stock
            </Typography>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ p: 3 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
              <Typography variant="body2" color="text.secondary" fontWeight={600}>
                Shopping Cart
              </Typography>
              <ShoppingCartIcon sx={{ color: NAVY }} />
            </Box>
            <Typography variant="h4" sx={{ color: NAVY }}>
              {cartCount} {cartCount === 1 ? "item" : "items"}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              Subtotal: {formatCurrency(cartTotal)}
            </Typography>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ p: 3 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
              <Typography variant="body2" color="text.secondary" fontWeight={600}>
                Your Orders
              </Typography>
              <ReceiptLongIcon sx={{ color: NAVY }} />
            </Box>
            <Typography variant="h4" sx={{ color: NAVY }}>
              {ordersCount == null ? "—" : ordersCount}
            </Typography>
            <Button
              size="small"
              endIcon={<ArrowForwardIcon />}
              onClick={() => onNavigate("/orders")}
              sx={{ mt: 0.5, px: 0, color: NAVY }}
            >
              Track orders &amp; shipments
            </Button>
          </CardContent>
        </Card>
      </Box>

      {/* Products Section on Dashboard */}
      <Box>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 2,
            mb: 2.5,
          }}
        >
          <Box>
            <Typography variant="h5" sx={{ color: NAVY }}>
              Featured Products
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Select a product to add it to your shopping cart or inspect warehouse stock.
            </Typography>
          </Box>
          <Button
            variant="outlined"
            startIcon={<StorefrontIcon />}
            endIcon={<ArrowForwardIcon />}
            onClick={() => onNavigate("/products")}
            sx={{ borderColor: NAVY, color: NAVY }}
          >
            View All Products
          </Button>
        </Box>

        {productsLoading ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 5 }}>
            <CircularProgress />
          </Box>
        ) : previewProducts.length === 0 ? (
          <Alert severity="info">No products found in the database.</Alert>
        ) : (
          <Box
            sx={{
              display: "grid",
              gap: 2.5,
              gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
            }}
          >
            {previewProducts.map((product) => {
              const stock = Number(product.stock_quantity);
              const inCart = cartMap[product.product_id] || 0;
              const disabled = stock <= 0 || inCart >= stock;

              return (
                <Card
                  key={product.product_id}
                  sx={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}
                >
                  <CardContent sx={{ p: 3, flexGrow: 1, display: "flex", flexDirection: "column" }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5 }}>
                      <Chip
                        label={stock > 0 ? `In Stock: ${stock}` : "Out of Stock"}
                        color={stock > 0 ? "success" : "error"}
                        size="small"
                      />
                      {inCart > 0 && (
                        <Chip label={`In Cart: ${inCart}`} color="primary" size="small" variant="outlined" />
                      )}
                    </Box>

                    <Typography
                      variant="h6"
                      onClick={() => setSelectedProduct(product)}
                      sx={{ color: NAVY, mb: 0.8, cursor: "pointer", "&:hover": { textDecoration: "underline" } }}
                    >
                      {product.product_name}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 2, flexGrow: 1 }}>
                      {product.description || "Quality product available for fast delivery."}
                    </Typography>

                    <Typography variant="h5" sx={{ color: NAVY, fontWeight: 700, mb: 2 }}>
                      {formatCurrency(product.price)}
                    </Typography>

                    <Button
                      variant="contained"
                      fullWidth
                      disabled={disabled}
                      startIcon={<AddShoppingCartIcon />}
                      onClick={() => onAddToCart(product)}
                      sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
                    >
                      {stock <= 0 ? "Out of Stock" : inCart >= stock ? "Max Stock in Cart" : "Add to Cart"}
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </Box>
        )}
      </Box>

      {/* Live Warehouse Workload & Inventory Health (real PostgreSQL telemetry) */}
      {summary && (
        <Box>
          <Typography variant="h5" sx={{ color: NAVY, mb: 0.5 }}>
            Live Warehouse Workload &amp; System Health
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Real-time queue &amp; fulfilment status across E1 Scheduler, E2 Warehouses, and E3 Inventory.
          </Typography>

          <Box
            sx={{
              display: "grid",
              gap: 2.5,
              gridTemplateColumns: { xs: "1fr", md: "repeat(3, 1fr)" },
            }}
          >
            {(summary.warehouses || []).map((wh) => {
              const load = Number(wh.pending_orders || 0);
              const pct = Math.min(100, load * 10);
              return (
                <Card key={wh.warehouse_id}>
                  <CardContent sx={{ p: 2.5 }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <WarehouseOutlinedIcon sx={{ color: NAVY }} fontSize="small" />
                        <Typography variant="subtitle1" fontWeight={700} sx={{ color: NAVY }}>
                          {wh.name}
                        </Typography>
                      </Box>
                      <Chip
                        label={`${load} pending`}
                        size="small"
                        color={load > 5 ? "warning" : "primary"}
                        variant="outlined"
                      />
                    </Box>
                    <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
                      Avg Processing: {wh.avg_processing_min} min · Region #{wh.region_id}
                    </Typography>
                    <LinearProgress variant="determinate" value={pct} sx={{ height: 6, borderRadius: 3 }} />
                  </CardContent>
                </Card>
              );
            })}
          </Box>
        </Box>
      )}

      <ProductDetailsDialog
        product={selectedProduct}
        open={Boolean(selectedProduct)}
        inCartQty={selectedProduct ? cartMap[selectedProduct.product_id] || 0 : 0}
        onClose={() => setSelectedProduct(null)}
        onAddToCart={onAddToCart}
      />
    </Box>
  );
}
