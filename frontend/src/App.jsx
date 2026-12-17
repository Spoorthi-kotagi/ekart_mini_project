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
