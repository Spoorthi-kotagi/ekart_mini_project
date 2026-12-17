import { useState, useRef, useEffect, useCallback, useMemo } from "react";

import {
  Alert,
  Box,
  Button,
  Container,
  Snackbar,
} from "@mui/material";

import {
  authApi,
  cartApi,
  clearAuthSession,
  isStaffOrAdmin,
  loadSavedAuth,
  ordersApi,
  productsApi,
  saveAuthSession,
} from "./api";

import Navbar from "./components/Navbar";
import LoginPage from "./pages/LoginPage";
import RegisterPage from "./pages/RegisterPage";
import DashboardPage from "./pages/DashboardPage";
import ProductsPage from "./pages/ProductsPage";
import CartPage from "./pages/CartPage";
import PlaceOrderPage from "./pages/PlaceOrderPage";
import MyOrdersPage from "./pages/MyOrdersPage";
import OperationsPage from "./pages/OperationsPage";

const PROTECTED_ROUTES = new Set([
  "/dashboard",
  "/products",
  "/cart",
  "/place-order",
  "/orders",
  "/operations",
]);

function normalizePath(rawPath, isAuthed, customer = null) {
  const clean = (rawPath || "/").replace(/\/+$/, "") || "/";
  if (!isAuthed) {
    return clean === "/register" ? "/register" : "/login";
  }
  if (clean === "/operations" && !isStaffOrAdmin(customer)) {
    return "/dashboard";
  }
  if (PROTECTED_ROUTES.has(clean)) {
    return clean;
  }
  return "/dashboard";
}

function itemsArrayToMap(items) {
  const map = {};
  if (Array.isArray(items)) {
    for (const item of items) {
      map[item.product_id] = Number(item.quantity);
    }
  }
  return map;
}

export default function App() {
  const [auth, setAuth] = useState(() => loadSavedAuth());
  const [path, setPath] = useState(() => {
    const saved = loadSavedAuth();
    return normalizePath(window.location.pathname, Boolean(saved?.token), saved?.customer);
  });
  const [authNotice, setAuthNotice] = useState(null);
  const [products, setProducts] = useState([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [cartMap, setCartMap] = useState({});
  const [ordersCount, setOrdersCount] = useState(null);
  const [toast, setToast] = useState({ open: false, text: "", type: "info", showCartBtn: false });

  const authRef = useRef(auth);

  useEffect(() => {
    authRef.current = auth;
  }, [auth]);

  const showToast = useCallback((text, type = "info", showCartBtn = false) => {
    setToast({ open: true, text, type, showCartBtn });
  }, []);

  const navigate = useCallback((targetPath, { replace = false } = {}) => {
    const isAuthed = Boolean(authRef.current?.token);
    const next = normalizePath(targetPath, isAuthed, authRef.current?.customer);

    if (window.location.pathname !== next) {
      if (replace) window.history.replaceState({}, "", next);
      else window.history.pushState({}, "", next);
    }

    setPath(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const handleLogout = useCallback(
    (noticeText = "You have been logged out.", noticeType = "info") => {
      const currentToken = authRef.current?.token;
      if (currentToken) {
        authApi.logout(currentToken).catch(() => {});
      }
      clearAuthSession();
      authRef.current = null;
      setAuth(null);
      setCartMap({});
      setProducts([]);
      setOrdersCount(null);
      setAuthNotice(noticeText ? { text: noticeText, type: noticeType } : null);
      window.history.replaceState({}, "", "/login");
      setPath("/login");
    },
    []
  );

  // Sync browser URL on initial mount & protect against browser back/forward navigation
  useEffect(() => {
    const initialNormalized = normalizePath(
      window.location.pathname,
      Boolean(authRef.current?.token),
      authRef.current?.customer
    );

    if (window.location.pathname !== initialNormalized) {
      window.history.replaceState({}, "", initialNormalized);
    }

    const onPopState = () => {
      const saved = loadSavedAuth();
      const isAuthed = Boolean(authRef.current?.token && saved?.token);

      if (!isAuthed && authRef.current) {
        handleLogout("Session ended. Please log in again.", "warning");
        return;
      }

      const next = normalizePath(window.location.pathname, isAuthed, authRef.current?.customer);

      if (window.location.pathname !== next) {
        window.history.replaceState({}, "", next);
      }

      setPath(next);
    };

    const onPageShow = (event) => {
      if (event.persisted) {
        const saved = loadSavedAuth();
        if (!saved && authRef.current) {
          handleLogout("Session ended. Please log in again.", "warning");
        }
      }
    };

    window.addEventListener("popstate", onPopState);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [handleLogout]);

  const refreshProducts = useCallback(async () => {
    setProductsLoading(true);

    try {
      const res = await productsApi.list();
      setProducts(Array.isArray(res.data) ? res.data : []);
    } catch {
      showToast("Could not load products from the backend.", "error");
    } finally {
      setProductsLoading(false);
    }
  }, [showToast]);

  const refreshOrdersCount = useCallback(async () => {
    const token = authRef.current?.token;
    if (!token) return;
    try {
      const ordRes = await ordersApi.mine(token);
      setOrdersCount(Array.isArray(ordRes.data) ? ordRes.data.length : 0);
    } catch {
      // Non-critical count update
    }
  }, []);

  const token = auth?.token;

  useEffect(() => {
    if (!token) return undefined;

    let active = true;

    (async () => {
      try {
        const meRes = await authApi.me(token);

        if (!active) return;

        if (meRes.data?.customer) {
          const currentAuth = authRef.current;
          if (
            currentAuth &&
            JSON.stringify(currentAuth.customer) !== JSON.stringify(meRes.data.customer)
          ) {
            const updated = { ...currentAuth, customer: meRes.data.customer };
            saveAuthSession(updated);
            authRef.current = updated;
            setAuth(updated);
          }
        }

        const [prodRes, cartRes, ordRes] = await Promise.allSettled([
          productsApi.list(),
          cartApi.get(token),
          ordersApi.mine(token),
        ]);

        if (!active) return;

        if (prodRes.status === "fulfilled") {
          setProducts(Array.isArray(prodRes.value.data) ? prodRes.value.data : []);
        }

        if (cartRes.status === "fulfilled") {
          setCartMap(itemsArrayToMap(cartRes.value.data));
        } else if (cartRes.reason?.response?.status === 401) {
          handleLogout("Your session expired. Please log in again.", "warning");
          return;
        }

        if (ordRes.status === "fulfilled") {
          setOrdersCount(Array.isArray(ordRes.value.data) ? ordRes.value.data.length : 0);
        }
      } catch (err) {
        if (!active) return;

        if (err.response?.status === 401) {
          handleLogout("Your session expired. Please log in again.", "warning");
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [token, handleLogout]);

  const handleLoginSuccess = (loginData) => {
    saveAuthSession(loginData);
    authRef.current = loginData;
    setAuth(loginData);
    setAuthNotice(null);
    window.history.pushState({}, "", "/dashboard");
    setPath("/dashboard");
    showToast(`Welcome, ${loginData.customer.name}!`, "success");
  };

  const handleRegistered = (message) => {
    setAuthNotice({ text: message, type: "success" });
    window.history.pushState({}, "", "/login");
    setPath("/login");
  };

  const handleAddToCart = async (product) => {
    if (!auth?.token) {
      handleLogout("Please log in to add products to your cart.", "warning");
      return;
    }

    const stock = Number(product.stock_quantity);
    const currentQty = cartMap[product.product_id] || 0;

    if (stock <= 0) {
      showToast("This product is currently out of stock.", "warning");
      return;
    }

    if (currentQty + 1 > stock) {
      showToast(`Cannot exceed available stock (${stock} available).`, "warning");
      return;
    }

    try {
      const res = await cartApi.addItem(auth.token, product.product_id, 1);
      setCartMap(itemsArrayToMap(res.data.items));
      showToast("This product has been selected successfully!", "success", true);
    } catch (err) {
      if (err.response?.status === 401) {
        handleLogout("Your session expired. Please log in again.", "warning");
        return;
      }

      showToast(err.response?.data?.message || "Could not add product to cart.", "error");
    }
  };

  const handleSetCartQty = async (item, nextQty) => {
    if (!auth?.token) return;

    const stock = Number(item.stock_quantity);

    if (nextQty > stock) {
      showToast(`Cannot exceed available stock (${stock} available).`, "warning");
      return;
    }

    try {
      const res = await cartApi.setItemQty(auth.token, item.product_id, nextQty);
      setCartMap(itemsArrayToMap(res.data.items));
    } catch (err) {
      if (err.response?.status === 401) {
        handleLogout("Your session expired. Please log in again.", "warning");
        return;
      }

      showToast(err.response?.data?.message || "Could not update cart quantity.", "error");
    }
  };

  const handleRemoveCartItem = async (productId) => {
    if (!auth?.token) return;

    try {
      const res = await cartApi.removeItem(auth.token, productId);
      setCartMap(itemsArrayToMap(res.data.items));
      showToast("Product removed from cart.", "info");
    } catch (err) {
      if (err.response?.status === 401) {
        handleLogout("Your session expired. Please log in again.", "warning");
        return;
      }

      showToast(err.response?.data?.message || "Could not remove product.", "error");
    }
  };

  const handleOrderComplete = useCallback(
    async (orderedProductIds) => {
      if (!authRef.current?.token) return;

      const token = authRef.current.token;

      try {
        if (orderedProductIds.length >= Object.keys(cartMap).length) {
          await cartApi.clear(token);
          setCartMap({});
        } else {
          for (const pid of orderedProductIds) {
            await cartApi.removeItem(token, pid);
          }

          const updatedCart = await cartApi.get(token);
          setCartMap(itemsArrayToMap(updatedCart.data));
        }
      } catch {
        try {
          const updatedCart = await cartApi.get(token);
          setCartMap(itemsArrayToMap(updatedCart.data));
        } catch {
          setCartMap({});
        }
      }

      await refreshProducts();
      await refreshOrdersCount();
    },
    [cartMap, refreshProducts, refreshOrdersCount]
  );

  const cartItems = useMemo(
    () =>
      products
        .filter((p) => (cartMap[p.product_id] || 0) > 0)
        .map((p) => ({ ...p, qty: cartMap[p.product_id] })),
    [products, cartMap]
  );

  const cartCount = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.qty, 0),
    [cartItems]
  );

  const cartTotal = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.qty * Number(item.price), 0),
    [cartItems]
  );

  const renderPage = () => {
    if (!auth?.token) {
      if (path === "/register") {
        return (
          <RegisterPage
            onRegistered={handleRegistered}
            onGoLogin={() => {
              setAuthNotice(null);
              navigate("/login");
            }}
          />
        );
      }

      return (
        <LoginPage
          notice={authNotice}
          onClearNotice={() => setAuthNotice(null)}
          onLoginSuccess={handleLoginSuccess}
          onGoRegister={() => {
            setAuthNotice(null);
            navigate("/register");
          }}
        />
      );
    }

    switch (path) {
      case "/products":
        return (
          <ProductsPage
            products={products}
            loading={productsLoading}
            cartMap={cartMap}
            cartCount={cartCount}
            onAddToCart={handleAddToCart}
            onRefresh={refreshProducts}
            onNavigate={navigate}
          />
        );

      case "/cart":
        return (
          <CartPage
            customer={auth.customer}
            cartItems={cartItems}
            cartTotal={cartTotal}
            onSetQty={handleSetCartQty}
            onRemoveItem={handleRemoveCartItem}
            onNavigate={navigate}
          />
        );

      case "/place-order":
        return (
          <PlaceOrderPage
            auth={auth}
            cartItems={cartItems}
            cartTotal={cartTotal}
            onOrderComplete={handleOrderComplete}
            onRefreshProducts={refreshProducts}
            onNavigate={navigate}
            onAuthError={() =>
              handleLogout("Your session expired. Please log in again.", "warning")
            }
          />
        );

      case "/orders":
        return (
          <MyOrdersPage
            auth={auth}
            products={products}
            onNavigate={navigate}
            onOrdersChanged={async () => {
              await refreshProducts();
              await refreshOrdersCount();
            }}
            onAuthError={() =>
              handleLogout("Your session expired. Please log in again.", "warning")
            }
          />
        );

      case "/operations":
        if (isStaffOrAdmin(auth.customer)) {
          return (
            <OperationsPage
              auth={auth}
              onRefreshProducts={refreshProducts}
              onAuthError={() =>
                handleLogout("Your session expired. Please log in again.", "warning")
              }
            />
          );
        }
        return (
          <DashboardPage
            token={auth.token}
            customer={auth.customer}
            products={products}
            productsLoading={productsLoading}
            cartMap={cartMap}
            cartCount={cartCount}
            cartTotal={cartTotal}
            ordersCount={ordersCount}
            onAddToCart={handleAddToCart}
            onNavigate={navigate}
          />
        );

      case "/dashboard":
      default:
        return (
          <DashboardPage
            token={auth.token}
            customer={auth.customer}
            products={products}
            productsLoading={productsLoading}
            cartMap={cartMap}
            cartCount={cartCount}
            cartTotal={cartTotal}
            ordersCount={ordersCount}
            onAddToCart={handleAddToCart}
            onNavigate={navigate}
          />
        );
    }
  };

  return (
    <Box
      sx={{
        minHeight: "100vh",
        bgcolor: "background.default",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {auth?.token ? (
        <>
          <Navbar
            customer={auth.customer}
            currentPath={path}
            cartCount={cartCount}
            onNavigate={navigate}
            onLogout={() => handleLogout("You have been logged out successfully.", "info")}
          />

          <Container maxWidth="lg" sx={{ py: { xs: 3, md: 5 }, flexGrow: 1 }}>
            {renderPage()}
          </Container>
        </>
      ) : (
        renderPage()
      )}

      <Snackbar
        open={toast.open}
        autoHideDuration={4000}
        onClose={() => setToast((t) => ({ ...t, open: false }))}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert
          severity={toast.type}
          variant="filled"
          onClose={() => setToast((t) => ({ ...t, open: false }))}
          action={
            toast.showCartBtn && auth?.token ? (
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  setToast((t) => ({ ...t, open: false }));
                  navigate("/cart");
                }}
              >
                View Cart
              </Button>
            ) : null
          }
          sx={{ width: "100%", alignItems: "center" }}
        >
          {toast.text}
        </Alert>
      </Snackbar>
    </Box>
  );
}
