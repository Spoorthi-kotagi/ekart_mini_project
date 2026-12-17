// Imports React hooks used for state, references, side effects and performance optimization.
import { useState, useRef, useEffect, useCallback, useMemo } from "react";

// Imports Material UI components used to build the application interface.
import {
  Alert,
  Box,
  Button,
  Container,
  Snackbar,
} from "@mui/material";

// Imports API functions and authentication utilities from the API module.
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

// Imports the navigation bar component.
import Navbar from "./components/Navbar";

// Imports the login page component.
import LoginPage from "./pages/LoginPage";

// Imports the registration page component.
import RegisterPage from "./pages/RegisterPage";

// Imports the dashboard page component.
import DashboardPage from "./pages/DashboardPage";

// Imports the products page component.
import ProductsPage from "./pages/ProductsPage";

// Imports the shopping cart page component.
import CartPage from "./pages/CartPage";

// Imports the order placement page component.
import PlaceOrderPage from "./pages/PlaceOrderPage";

// Imports the customer's order history page component.
import MyOrdersPage from "./pages/MyOrdersPage";

// Imports the operations management page component.
import OperationsPage from "./pages/OperationsPage";

// Defines the application routes that require authentication.
const PROTECTED_ROUTES = new Set([
  "/dashboard", // Dashboard route.
  "/products", // Products route.
  "/cart", // Shopping cart route.
  "/place-order", // Order placement route.
  "/orders", // Order history route.
  "/operations", // Operations management route.
]);

// Defines a helper function to validate and normalize application routes.
function normalizePath(rawPath, isAuthed, customer = null) {
  // Removes trailing slashes and assigns "/" if the route is empty.
  const clean = (rawPath || "/").replace(/\/+$/, "") || "/";

  // Checks whether the user is authenticated.
  if (!isAuthed) {
    // Allows registration or redirects the user to the login page.
    return clean === "/register" ? "/register" : "/login";
  }

  // Prevents customers without staff/admin privileges from accessing operations.
  if (clean === "/operations" && !isStaffOrAdmin(customer)) {
    // Redirects unauthorized users to the dashboard.
    return "/dashboard";
  }

  // Checks whether the requested route is a protected route.
  if (PROTECTED_ROUTES.has(clean)) {
    // Returns the requested valid protected route.
    return clean;
  }

  // Redirects unknown routes to the dashboard.
  return "/dashboard";
}

// Converts an array of cart items into a product-ID-to-quantity object.
function itemsArrayToMap(items) {
  // Creates an empty object to store product quantities.
  const map = {};

  // Checks whether the provided cart items are an array.
  if (Array.isArray(items)) {
    // Iterates through every item in the cart.
    for (const item of items) {
      // Stores the numeric quantity using the product ID as the key.
      map[item.product_id] = Number(item.quantity);
    }
  }

  // Returns the converted cart quantity object.
  return map;
}

// Defines and exports the main application component.
export default function App() {
  // Initializes authentication state using the saved browser session.
  const [auth, setAuth] = useState(() => loadSavedAuth());

  // Initializes the current route using the saved authentication information.
  const [path, setPath] = useState(() => {
    // Loads the previously saved authentication session.
    const saved = loadSavedAuth();

    // Determines the initial route based on the URL and login status.
    return normalizePath(window.location.pathname, Boolean(saved?.token), saved?.customer);
  });

  // Stores authentication-related notification messages.
  const [authNotice, setAuthNotice] = useState(null);

  // Stores the products retrieved from the backend.
  const [products, setProducts] = useState([]);

  // Tracks whether the product list is currently loading.
  const [productsLoading, setProductsLoading] = useState(false);

  // Stores cart quantities using product IDs as keys.
  const [cartMap, setCartMap] = useState({});

  // Stores the total number of orders belonging to the customer.
  const [ordersCount, setOrdersCount] = useState(null);

  // Stores notification visibility, message, severity and cart button status.
  const [toast, setToast] = useState({ open: false, text: "", type: "info", showCartBtn: false });

  // Creates a reference to the current authentication state.
  const authRef = useRef(auth);

  // Synchronizes the authentication reference whenever authentication state changes.
  useEffect(() => {
    // Updates the reference with the latest authentication information.
    authRef.current = auth;
  }, [auth]); // Runs whenever authentication state changes.

  // Creates a reusable function for displaying toast notifications.
  const showToast = useCallback((text, type = "info", showCartBtn = false) => {
    // Updates the toast with the supplied message, severity and button visibility.
    setToast({ open: true, text, type, showCartBtn });
  }, []); // Keeps the callback reference stable.

  // Defines the application navigation function.
  const navigate = useCallback((targetPath, { replace = false } = {}) => {
    // Checks whether the current user has a valid authentication token.
    const isAuthed = Boolean(authRef.current?.token);

    // Validates the requested route using the current authentication information.
    const next = normalizePath(targetPath, isAuthed, authRef.current?.customer);

    // Checks whether the requested route differs from the current browser URL.
    if (window.location.pathname !== next) {
      // Replaces the current browser history entry when replace is enabled.
      if (replace) window.history.replaceState({}, "", next);
      // Otherwise, adds a new route to browser history.
      else window.history.pushState({}, "", next);
    }

    // Updates the application's current route state.
    setPath(next);

    // Smoothly scrolls the browser window to the top.
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []); // Keeps the navigation callback stable.

  // Defines the logout function and its optional notification parameters.
  const handleLogout = useCallback(
    (noticeText = "You have been logged out.", noticeType = "info") => {
      // Retrieves the currently stored authentication token.
      const currentToken = authRef.current?.token;

      // Checks whether a token exists before sending the logout request.
      if (currentToken) {
        // Sends the logout request to the backend and ignores request failures during cleanup.
        authApi.logout(currentToken).catch(() => {});
      }

      // Clears the authentication session stored in the browser.
      clearAuthSession();

      // Resets the authentication reference.
      authRef.current = null;

      // Clears authentication state.
      setAuth(null);

      // Clears all cart quantities.
      setCartMap({});

      // Clears the currently loaded products.
      setProducts([]);

      // Resets the order count.
      setOrdersCount(null);

      // Displays the logout notification if a message is provided.
      setAuthNotice(noticeText ? { text: noticeText, type: noticeType } : null);

      // Replaces the browser URL with the login route.
      window.history.replaceState({}, "", "/login");

      // Updates the application route to the login page.
      setPath("/login");
    },
    [] // Keeps the logout callback stable.
  );

  // Synchronizes the browser URL and protects Back/Forward navigation.
  useEffect(() => {
    // Calculates the valid initial route using the current session.
    const initialNormalized = normalizePath(
      window.location.pathname,
      Boolean(authRef.current?.token),
      authRef.current?.customer
    );

    // Checks whether the browser URL needs correction.
    if (window.location.pathname !== initialNormalized) {
      // Replaces the browser URL with the valid route.
      window.history.replaceState({}, "", initialNormalized);
    }

    // Handles browser Back and Forward navigation events.
    const onPopState = () => {
      // Retrieves the saved authentication session.
      const saved = loadSavedAuth();

      // Confirms that both the current and saved sessions contain a token.
      const isAuthed = Boolean(authRef.current?.token && saved?.token);

      // Checks whether the authentication session has expired.
      if (!isAuthed && authRef.current) {
        // Logs out the user and displays a session-expired warning.
        handleLogout("Session ended. Please log in again.", "warning");
        return; // Stops further navigation processing.
      }

      // Validates the browser's current route.
      const next = normalizePath(window.location.pathname, isAuthed, authRef.current?.customer);

      // Checks whether the current URL differs from the validated route.
      if (window.location.pathname !== next) {
        // Replaces the invalid browser URL.
        window.history.replaceState({}, "", next);
      }

      // Updates the application route.
      setPath(next);
    };

    // Handles pages restored from the browser's back-forward cache.
    const onPageShow = (event) => {
      // Checks whether the page was restored from the browser cache.
      if (event.persisted) {
        // Loads the saved authentication session.
        const saved = loadSavedAuth();

        // Checks whether the session is missing while authentication state exists.
        if (!saved && authRef.current) {
          // Logs out the user because the session is no longer available.
          handleLogout("Session ended. Please log in again.", "warning");
        }
      }
    };

    // Registers the browser Back/Forward navigation event listener.
    window.addEventListener("popstate", onPopState);

    // Registers the browser page restoration event listener.
    window.addEventListener("pageshow", onPageShow);

    // Returns the cleanup function when the effect is removed.
    return () => {
      // Removes the Back/Forward navigation event listener.
      window.removeEventListener("popstate", onPopState);

      // Removes the page restoration event listener.
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [handleLogout]); // Re-runs when the logout callback changes.

// Defines a reusable asynchronous function to refresh product information.
const refreshProducts = useCallback(async () => {
  // Enables the product-loading indicator.
  setProductsLoading(true);

  // Starts the backend product-fetching operation.
  try {
    // Requests the latest product list from the backend.
    const res = await productsApi.list();

    // Updates product state with the returned array or an empty array.
    setProducts(Array.isArray(res.data) ? res.data : []);
  } catch {
    // Displays an error if products cannot be retrieved.
    showToast("Could not load products from the backend.", "error");
  } finally {
    // Disables the loading indicator after the request finishes.
    setProductsLoading(false);
  }
}, [showToast]); // Recreates the callback only when showToast changes.

// Defines a function to refresh the customer's order count.
const refreshOrdersCount = useCallback(async () => {
  // Retrieves the current authentication token.
  const token = authRef.current?.token;

  // Stops execution if no authentication token exists.
  if (!token) return;

  // Starts the backend order-count retrieval operation.
  try {
    // Fetches the orders belonging to the authenticated customer.
    const ordRes = await ordersApi.mine(token);

    // Updates the order count using the returned order array.
    setOrdersCount(Array.isArray(ordRes.data) ? ordRes.data.length : 0);
  } catch {
    // Handles a non-critical order count update failure.
  }
}, []); // Keeps the callback reference stable.

// Retrieves the authentication token from the current authentication state.
const token = auth?.token;

// Runs authentication validation and loads application data after login.
useEffect(() => {
  // Stops execution if the authentication token is unavailable.
  if (!token) return undefined;

  // Tracks whether this effect is still active.
  let active = true;

  // Executes the asynchronous initialization operation.
  (async () => {
    // Starts the backend authentication and data retrieval process.
    try {
      // Retrieves the latest authenticated customer information.
      const meRes = await authApi.me(token);

      // Prevents state updates if the effect has already been cleaned up.
      if (!active) return;

      // Checks whether the backend returned customer information.
      if (meRes.data?.customer) {
        // Retrieves the current authentication information.
        const currentAuth = authRef.current;

        // Checks whether the customer information has changed.
        if (
          currentAuth &&
          JSON.stringify(currentAuth.customer) !== JSON.stringify(meRes.data.customer)
        ) {
          // Creates an updated authentication object with the latest customer data.
          const updated = { ...currentAuth, customer: meRes.data.customer };

          // Saves the updated authentication session.
          saveAuthSession(updated);

          // Updates the authentication reference.
          authRef.current = updated;

          // Updates the authentication state.
          setAuth(updated);
        }
      }

      // Fetches products, cart items and orders concurrently.
      const [prodRes, cartRes, ordRes] = await Promise.allSettled([
        // Requests the product list.
        productsApi.list(),

        // Retrieves the authenticated customer's cart.
        cartApi.get(token),

        // Retrieves the authenticated customer's orders.
        ordersApi.mine(token),
      ]);

      // Stops processing if the effect is no longer active.
      if (!active) return;

      // Checks whether the product request completed successfully.
      if (prodRes.status === "fulfilled") {
        // Updates the product list with the backend response.
        setProducts(Array.isArray(prodRes.value.data) ? prodRes.value.data : []);
      }

      // Checks whether the cart request completed successfully.
      if (cartRes.status === "fulfilled") {
        // Converts the returned cart items into the quantity map.
        setCartMap(itemsArrayToMap(cartRes.value.data));
      } else if (cartRes.reason?.response?.status === 401) {
        // Logs out the user when the backend reports an unauthorized session.
        handleLogout("Your session expired. Please log in again.", "warning");

        // Stops further processing.
        return;
      }

      // Checks whether the order request completed successfully.
      if (ordRes.status === "fulfilled") {
        // Updates the order count using the returned order list.
        setOrdersCount(Array.isArray(ordRes.value.data) ? ordRes.value.data.length : 0);
      }
    } catch (err) {
      // Prevents state updates if the effect has already been cleaned up.
      if (!active) return;

      // Checks whether the backend returned an unauthorized response.
      if (err.response?.status === 401) {
        // Logs out the user because the authentication session has expired.
        handleLogout("Your session expired. Please log in again.", "warning");
      }
    }
  })();

  // Returns the cleanup function for the effect.
  return () => {
    // Marks the effect as inactive to prevent outdated asynchronous updates.
    active = false;
  };
}, [token, handleLogout]); // Runs when the token or logout callback changes.

// Defines the function executed after successful login.
const handleLoginSuccess = (loginData) => {
  // Saves the received authentication information.
  saveAuthSession(loginData);

  // Updates the authentication reference.
  authRef.current = loginData;

  // Updates the authentication state.
  setAuth(loginData);

  // Clears any previous authentication notification.
  setAuthNotice(null);

  // Adds the dashboard route to browser history.
  window.history.pushState({}, "", "/dashboard");

  // Updates the current application route.
  setPath("/dashboard");

  // Displays a personalized welcome notification.
  showToast(`Welcome, ${loginData.customer.name}!`, "success");
};

// Defines the function executed after successful registration.
const handleRegistered = (message) => {
  // Displays the registration success message.
  setAuthNotice({ text: message, type: "success" });

  // Navigates the browser to the login page.
  window.history.pushState({}, "", "/login");

  // Updates the current application route.
  setPath("/login");
};

// Defines the asynchronous function for adding a product to the cart.
const handleAddToCart = async (product) => {
  // Checks whether the user is authenticated.
  if (!auth?.token) {
    // Requests login before allowing the cart operation.
    handleLogout("Please log in to add products to your cart.", "warning");

    // Stops execution when the user is not authenticated.
    return;
  }

  // Converts the product's available stock into a number.
  const stock = Number(product.stock_quantity);

  // Retrieves the current quantity of this product in the cart.
  const currentQty = cartMap[product.product_id] || 0;

  // Checks whether the product is out of stock.
  if (stock <= 0) {
    // Displays an out-of-stock notification.
    showToast("This product is currently out of stock.", "warning");

    // Stops the add-to-cart operation.
    return;
  }

  // Checks whether adding one more unit would exceed available stock.
  if (currentQty + 1 > stock) {
    // Displays a warning showing the available stock quantity.
    showToast(`Cannot exceed available stock (${stock} available).`, "warning");

    // Stops the operation to prevent exceeding stock.
    return;
  }

  // Starts the backend add-to-cart request.
  try {
    // Sends the product ID and quantity of one to the backend.
    const res = await cartApi.addItem(auth.token, product.product_id, 1);

    // Updates the cart using the backend's returned cart items.
    setCartMap(itemsArrayToMap(res.data.items));

    // Displays a success message and enables the View Cart button.
    showToast("This product has been selected successfully!", "success", true);
  } catch (err) {
    // Checks whether the backend reports an expired authentication session.
    if (err.response?.status === 401) {
      // Logs out the user and displays an authentication warning.
      handleLogout("Your session expired. Please log in again.", "warning");

      // Stops further error processing.
      return;
    }

    // Displays the backend error message or a default error message.
    showToast(err.response?.data?.message || "Could not add product to cart.", "error");
  }
};

// Defines the asynchronous function for updating cart item quantities.
const handleSetCartQty = async (item, nextQty) => {
  // Stops execution if the user is not authenticated.
  if (!auth?.token) return;

  // Retrieves the available stock for the selected product.
  const stock = Number(item.stock_quantity);

  // Checks whether the requested quantity exceeds available stock.
  if (nextQty > stock) {
    // Displays a warning about the available stock.
    showToast(`Cannot exceed available stock (${stock} available).`, "warning");

    // Stops the quantity update.
    return;
  }

  // Starts the backend cart quantity update.
  try {
    // Sends the product ID and requested quantity to the backend.
    const res = await cartApi.setItemQty(auth.token, item.product_id, nextQty);

    // Updates the local cart using the backend response.
    setCartMap(itemsArrayToMap(res.data.items));
  } catch (err) {
    // Checks whether the authentication session has expired.
    if (err.response?.status === 401) {
      // Logs out the user and displays a session warning.
      handleLogout("Your session expired. Please log in again.", "warning");

      // Stops further error processing.
      return;
    }

    // Displays the backend error message or the default update error.
    showToast(err.response?.data?.message || "Could not update cart quantity.", "error");
  }
};

// Defines the asynchronous function for removing a product from the cart.
const handleRemoveCartItem = async (productId) => {
  // Stops execution if the user is not authenticated.
  if (!auth?.token) return;

  // Starts the backend cart removal operation.
  try {
    // Sends the product ID to the backend removal API.
    const res = await cartApi.removeItem(auth.token, productId);

    // Updates the local cart using the returned cart items.
    setCartMap(itemsArrayToMap(res.data.items));

    // Displays a notification confirming product removal.
    showToast("Product removed from cart.", "info");
  } catch (err) {
    // Checks whether the backend reports an expired session.
    if (err.response?.status === 401) {
      // Logs out the user and displays a session warning.
      handleLogout("Your session expired. Please log in again.", "warning");

      // Stops further error processing.
      return;
    }

    // Displays the backend error message or a default removal error.
    showToast(err.response?.data?.message || "Could not remove product.", "error");
  }
};

// Defines a memoized asynchronous function for handling completed orders.
const handleOrderComplete = useCallback(
  async (orderedProductIds) => {
    // Stops execution if the authentication token is unavailable.
    if (!authRef.current?.token) return;

    // Retrieves the current authentication token.
    const token = authRef.current.token;

    // Starts the cart synchronization process after order completion.
    try {
      // Checks whether all cart products were included in the completed order.
      if (orderedProductIds.length >= Object.keys(cartMap).length) {
        // Clears the complete backend cart.
        await cartApi.clear(token);

        // Resets the local cart state.
        setCartMap({});
      } else {
        // Iterates through the product IDs included in the completed order.
        for (const pid of orderedProductIds) {
          // Removes each ordered product from the backend cart.
          await cartApi.removeItem(token, pid);
        }

        // Retrieves the remaining cart items from the backend.
        const updatedCart = await cartApi.get(token);

        // Updates the local cart using the latest backend response.
        setCartMap(itemsArrayToMap(updatedCart.data));
      }
    } catch {
      // Attempts to synchronize the cart again if the previous operation fails.
      try {
        // Retrieves the latest cart information from the backend.
        const updatedCart = await cartApi.get(token);

        // Updates the local cart using the retrieved data.
        setCartMap(itemsArrayToMap(updatedCart.data));
      } catch {
        // Resets the local cart if synchronization also fails.
        setCartMap({});
      }
    }

    // Refreshes the product list after order completion.
    await refreshProducts();

    // Refreshes the customer's order count after order completion.
    await refreshOrdersCount();
  },
  [cartMap, refreshProducts, refreshOrdersCount] // Lists the dependencies of the memoized callback.
);

// Creates the cart items by combining product information with cart quantities.
const cartItems = useMemo(
  // Calculates the products that currently exist in the cart.
  () =>
    products
      // Keeps only products whose cart quantity is greater than zero.
      .filter((p) => (cartMap[p.product_id] || 0) > 0)
      // Adds the selected quantity to each matching product object.
      .map((p) => ({ ...p, qty: cartMap[p.product_id] })),
  [products, cartMap] // Recalculates when products or cart quantities change.
);

// Calculates the total number of individual items in the cart.
const cartCount = useMemo(
  // Adds the quantity of every cart item.
  () => cartItems.reduce((sum, item) => sum + item.qty, 0),
  [cartItems] // Recalculates when cart items change.
);

// Calculates the total monetary value of the cart.
const cartTotal = useMemo(
  // Multiplies each item's quantity by its price and adds all item totals.
  () => cartItems.reduce((sum, item) => sum + item.qty * Number(item.price), 0),
  [cartItems] // Recalculates when cart items change.
);

// Defines the function responsible for selecting and rendering the correct page.
const renderPage = () => {
  // Checks whether the user is currently authenticated.
  if (!auth?.token) {
    // Checks whether the user has navigated to the registration page.
    if (path === "/register") {
      // Renders the registration page component.
      return (
        <RegisterPage
          // Passes the registration success handler to the registration page.
          onRegistered={handleRegistered}
          // Passes the callback used to navigate back to login.
          onGoLogin={() => {
            // Clears any existing authentication notification.
            setAuthNotice(null);

            // Navigates to the login page.
            navigate("/login");
          }}
        />
      );
    }

    // Renders the login page when the user is not authenticated.
    return (
      <LoginPage
        // Passes the current authentication notification.
        notice={authNotice}
        // Passes the callback for clearing authentication notifications.
        onClearNotice={() => setAuthNotice(null)}
        // Passes the successful login handler.
        onLoginSuccess={handleLoginSuccess}
        // Passes the callback for navigating to registration.
        onGoRegister={() => {
          // Clears any previous authentication notification.
          setAuthNotice(null);

          // Navigates to the registration page.
          navigate("/register");
        }}
      />
    );
  }

  // Selects the appropriate authenticated page using the current route.
  switch (path) {
    // Handles navigation to the products page.
    case "/products":
      // Renders the products page with product and cart information.
      return (
        <ProductsPage
          // Supplies the products retrieved from the backend.
          products={products}
          // Supplies the product loading status.
          loading={productsLoading}
          // Supplies the current cart quantity map.
          cartMap={cartMap}
          // Supplies the total number of cart items.
          cartCount={cartCount}
          // Passes the function for adding products to the cart.
          onAddToCart={handleAddToCart}
          // Passes the function for refreshing product information.
          onRefresh={refreshProducts}
          // Passes the application navigation function.
          onNavigate={navigate}
        />
      );

    // Handles navigation to the shopping cart page.
    case "/cart":
      // Renders the cart page with customer and cart information.
      return (
        <CartPage
          // Supplies the currently authenticated customer.
          customer={auth.customer}
          // Supplies the products currently selected in the cart.
          cartItems={cartItems}
          // Supplies the calculated total cart value.
          cartTotal={cartTotal}
          // Passes the function for changing cart item quantities.
          onSetQty={handleSetCartQty}
          // Passes the function for removing cart products.
          onRemoveItem={handleRemoveCartItem}
          // Passes the application navigation function.
          onNavigate={navigate}
        />
      );

    // Handles navigation to the order placement page.
    case "/place-order":
      // Renders the order placement page.
      return (
        <PlaceOrderPage
          // Supplies the current authentication information.
          auth={auth}
          // Supplies the selected cart products.
          cartItems={cartItems}
          // Supplies the total cart amount.
          cartTotal={cartTotal}
          // Passes the callback for handling completed orders.
          onOrderComplete={handleOrderComplete}
          // Passes the callback for refreshing products.
          onRefreshProducts={refreshProducts}
          // Passes the application navigation function.
          onNavigate={navigate}
          // Passes the callback for handling authentication errors.
          onAuthError={() =>
            // Logs out the user if the order operation reports an expired session.
            handleLogout("Your session expired. Please log in again.", "warning")
          }
        />
      );

    // Handles navigation to the customer's order history page.
    case "/orders":
      // Renders the order history page.
      return (
        <MyOrdersPage
          // Supplies the current authentication information.
          auth={auth}
          // Supplies the available product information.
          products={products}
          // Passes the application navigation function.
          onNavigate={navigate}
          // Passes the callback executed when order information changes.
          onOrdersChanged={async () => {
            // Refreshes the product list.
            await refreshProducts();

            // Refreshes the customer's order count.
            await refreshOrdersCount();
          }}
          // Passes the callback for handling authentication errors.
          onAuthError={() =>
            // Logs out the user when the authentication session expires.
            handleLogout("Your session expired. Please log in again.", "warning")
          }
        />
      );

    // Handles navigation to the operations management page.
    case "/operations":
      // Checks whether the authenticated customer has staff or admin privileges.
      if (isStaffOrAdmin(auth.customer)) {
        // Renders the operations management page for authorized users.
        return (
          <OperationsPage
            // Supplies the current authentication information.
            auth={auth}
            // Passes the product refresh callback.
            onRefreshProducts={refreshProducts}
            // Passes the authentication error handler.
            onAuthError={() =>
              // Logs out the user if the session has expired.
              handleLogout("Your session expired. Please log in again.", "warning")
            }
          />
        );
      }

      // Renders the dashboard if the user does not have operations permissions.
      return (
        <DashboardPage
          // Supplies the authentication token.
          token={auth.token}
          // Supplies the authenticated customer information.
          customer={auth.customer}
          // Supplies the current product list.
          products={products}
          // Supplies the product loading status.
          productsLoading={productsLoading}
          // Supplies the current cart quantity map.
          cartMap={cartMap}
          // Supplies the total number of cart items.
          cartCount={cartCount}
          // Supplies the calculated cart amount.
          cartTotal={cartTotal}
          // Supplies the customer's order count.
          ordersCount={ordersCount}
          // Passes the function for adding products to the cart.
          onAddToCart={handleAddToCart}
          // Passes the application navigation function.
          onNavigate={navigate}
        />
      );

    // Handles the dashboard route and all other fallback routes.
    case "/dashboard":
    default:
      // Renders the main customer dashboard.
      return (
        <DashboardPage
          // Supplies the authentication token.
          token={auth.token}
          // Supplies the authenticated customer information.
          customer={auth.customer}
          // Supplies the current product list.
          products={products}
          // Supplies the product loading status.
          productsLoading={productsLoading}
          // Supplies the current cart quantity map.
          cartMap={cartMap}
          // Supplies the total number of cart items.
          cartCount={cartCount}
          // Supplies the calculated cart amount.
          cartTotal={cartTotal}
          // Supplies the customer's order count.
          ordersCount={ordersCount}
          // Passes the function for adding products to the cart.
          onAddToCart={handleAddToCart}
          // Passes the application navigation function.
          onNavigate={navigate}
        />
      );
  }
};

// Begins the main JSX rendering of the application.
return (
  // Creates the main Material UI container for the application.
  <Box
    // Configures the visual layout of the main application container.
    sx={{
      // Ensures that the application occupies at least the full viewport height.
      minHeight: "100vh",

      // Applies the default background color from the Material UI theme.
      bgcolor: "background.default",

      // Uses flexbox for arranging the main application elements.
      display: "flex",

      // Arranges the child elements vertically.
      flexDirection: "column",
    }}
  >
    {/* Checks whether the user is authenticated before displaying the navigation bar. */}
    {auth?.token ? (
      <>
        {/* Renders the main navigation bar for authenticated users. */}
        <Navbar
          // Supplies the authenticated customer information.
          customer={auth.customer}
          // Supplies the currently active application route.
          currentPath={path}
          // Supplies the total number of items in the cart.
          cartCount={cartCount}
          // Passes the navigation function to the navigation bar.
          onNavigate={navigate}
          // Passes the logout function to the navigation bar.
          onLogout={() => handleLogout("You have been logged out successfully.", "info")}
        />

        {/* Creates the main content container with responsive spacing. */}
        <Container maxWidth="lg" sx={{ py: { xs: 3, md: 5 }, flexGrow: 1 }}>
          {/* Renders the page selected by the renderPage function. */}
          {renderPage()}
        </Container>
      </>
    ) : (
      // Renders the login or registration page when the user is logged out.
      renderPage()
    )}

    {/* Displays application notifications using the Material UI Snackbar component. */}
    <Snackbar
      // Controls whether the notification is visible.
      open={toast.open}
      // Automatically hides the notification after 4000 milliseconds.
      autoHideDuration={4000}
      // Closes the notification when its close event is triggered.
      onClose={() => setToast((t) => ({ ...t, open: false }))}
      // Positions the notification at the bottom center of the screen.
      anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
    >
      {/* Displays the notification message with the configured severity. */}
      <Alert
        // Sets the notification severity using the current toast type.
        severity={toast.type}
        // Uses the filled Material UI alert style.
        variant="filled"
        // Provides the function for closing the alert.
        onClose={() => setToast((t) => ({ ...t, open: false }))}
        // Configures the alert width and vertical alignment.
        action={
          // Checks whether the View Cart button should be displayed.
          toast.showCartBtn && auth?.token ? (
            // Renders the View Cart button.
            <Button
              // Uses the inherited text color for the button.
              color="inherit"
              // Sets the button size to small.
              size="small"
              // Defines the action executed when the button is clicked.
              onClick={() => {
                // Closes the current notification.
                setToast((t) => ({ ...t, open: false }));

                // Navigates the user to the shopping cart page.
                navigate("/cart");
              }}
            >
              {/* Displays the button label. */}
              View Cart
            </Button>
          ) : null
        }
        // Sets the alert width and vertical alignment.
        sx={{ width: "100%", alignItems: "center" }}
      >
        {/* Displays the current toast notification message. */}
        {toast.text}
      </Alert>
    </Snackbar>
  </Box>
);
} // Closes the main App component.
