import { useMemo, useState } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Button,
  Chip,
  CircularProgress,
  Alert,
  TextField,
  InputAdornment,
} from "@mui/material";
import SearchIcon from "@mui/icons-material/Search";
import RefreshIcon from "@mui/icons-material/Refresh";
import AddShoppingCartIcon from "@mui/icons-material/AddShoppingCart";
import ShoppingCartIcon from "@mui/icons-material/ShoppingCart";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import { formatCurrency } from "../api";
import { NAVY } from "../theme";
import ProductDetailsDialog from "../components/ProductDetailsDialog";

export default function ProductsPage({
  products,
  loading,
  cartMap,
  cartCount,
  onAddToCart,
  onRefresh,
  onNavigate,
}) {
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [selectedProduct, setSelectedProduct] = useState(null);

  const categories = useMemo(() => {
    const set = new Set();
    for (const p of products) {
      if (p.category) set.add(p.category);
    }
    return ["ALL", ...Array.from(set).sort()];
  }, [products]);

  const filtered = products.filter((p) => {
    if (categoryFilter !== "ALL" && p.category !== categoryFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      String(p.product_name || "").toLowerCase().includes(q) ||
      String(p.description || "").toLowerCase().includes(q) ||
      String(p.sku || "").toLowerCase().includes(q) ||
      String(p.category || "").toLowerCase().includes(q)
    );
  });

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
            Products Catalog
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Select one or more products to add them to your shopping cart.
          </Typography>
        </Box>

        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={onRefresh}>
            Refresh Stock
          </Button>
          <Button
            variant="contained"
            startIcon={<ShoppingCartIcon />}
            onClick={() => onNavigate("/cart")}
            sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
          >
            Go to Cart ({cartCount})
          </Button>
        </Box>
      </Box>

      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
        <TextField
          placeholder="Search products by name, category, or description..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          size="small"
          sx={{ width: { xs: "100%", sm: 380 }, bgcolor: "#ffffff" }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon color="action" />
                </InputAdornment>
              ),
            },
          }}
        />
        {categories.length > 1 && (
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
            {categories.map((cat) => (
              <Chip
                key={cat}
                size="small"
                clickable
                label={cat === "ALL" ? "All Categories" : cat}
                color={categoryFilter === cat ? "primary" : "default"}
                variant={categoryFilter === cat ? "filled" : "outlined"}
                onClick={() => setCategoryFilter(cat)}
              />
            ))}
          </Box>
        )}
      </Box>

      {loading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
          <CircularProgress />
        </Box>
      ) : products.length === 0 ? (
        <Alert severity="warning">No products found in PostgreSQL database.</Alert>
      ) : filtered.length === 0 ? (
        <Alert severity="info">No products match &ldquo;{query}&rdquo;.</Alert>
      ) : (
        <Box
          sx={{
            display: "grid",
            gap: 3,
            gridTemplateColumns: "repeat(auto-fill, minmax(265px, 1fr))",
          }}
        >
          {filtered.map((product) => {
            const stock = Number(product.stock_quantity);
            const inCart = cartMap[product.product_id] || 0;
            const outOfStock = stock <= 0;
            const reachedLimit = inCart >= stock;

            return (
              <Card
                key={product.product_id}
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  transition: "transform 0.15s ease, box-shadow 0.15s ease",
                  "&:hover": {
                    transform: "translateY(-2px)",
                    boxShadow: "0 10px 28px rgba(15, 36, 84, 0.12)",
                  },
                }}
              >
                <CardContent sx={{ p: 3, flexGrow: 1, display: "flex", flexDirection: "column" }}>
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 2 }}>
                    <Chip
                      label={outOfStock ? "Out of Stock" : `Available Stock: ${stock}`}
                      color={outOfStock ? "error" : "success"}
                      size="small"
                    />
                    {inCart > 0 && (
                      <Chip
                        label={`Selected: ${inCart}`}
                        color="primary"
                        variant="outlined"
                        size="small"
                      />
                    )}
                  </Box>

                  <Typography
                    variant="h6"
                    onClick={() => setSelectedProduct(product)}
                    sx={{ color: NAVY, mb: 1, cursor: "pointer", "&:hover": { textDecoration: "underline" } }}
                  >
                    {product.product_name}
                  </Typography>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mb: 2.5, flexGrow: 1, minHeight: 42 }}
                  >
                    {product.description || "Available for multi-warehouse fulfilment."}
                  </Typography>

                  <Typography variant="h5" sx={{ color: NAVY, fontWeight: 700, mb: 2 }}>
                    {formatCurrency(product.price)}
                  </Typography>

                  <Box sx={{ display: "flex", gap: 1 }}>
                    <Button
                      variant="outlined"
                      size="small"
                      startIcon={<InfoOutlinedIcon />}
                      onClick={() => setSelectedProduct(product)}
                      sx={{ borderColor: NAVY, color: NAVY, flexShrink: 0 }}
                    >
                      Details
                    </Button>
                    <Button
                      variant="contained"
                      fullWidth
                      disabled={outOfStock || reachedLimit}
                      startIcon={<AddShoppingCartIcon />}
                      onClick={() => onAddToCart(product)}
                      sx={{ bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
                    >
                      {outOfStock
                        ? "Out of Stock"
                        : reachedLimit
                          ? "Max Selected"
                          : "Add to Cart"}
                    </Button>
                  </Box>
                </CardContent>
              </Card>
            );
          })}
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
