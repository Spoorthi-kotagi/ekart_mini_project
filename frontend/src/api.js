// Imports Axios to make HTTP requests between the frontend and backend.
import axios from "axios";

// In development, the API uses the local backend.
// In production, the backend URL must come from the VITE_API_URL environment variable.
// This prevents deployed users' browsers from incorrectly accessing their own localhost.
const RAW_API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000" : "");

// Removes trailing slashes from the configured API URL.
export const API_URL = RAW_API_URL.replace(/\/+$/, "");

// Checks whether the backend API URL is missing.
export const API_URL_MISSING = !API_URL;

// Sets the Axios request timeout to 60 seconds.
// This allows sufficient time for free hosting instances to wake up.
axios.defaults.timeout = 60000;

// Converts Axios errors into understandable messages for users.
export function getApiErrorMessage(err, fallback = "Something went wrong. Please try again.") {
  // Checks whether the backend URL has been configured.
  if (API_URL_MISSING) {
    // Returns an error message explaining the missing backend configuration.
    return "This app is not connected to its server (VITE_API_URL is not configured). Please contact the site owner.";
  }

  // Returns the error message provided by the backend, if available.
  if (err?.response?.data?.message) return err.response.data.message;

  // Checks whether the request exceeded the configured timeout.
  if (err?.code === "ECONNABORTED") {
    // Returns a timeout-related message.
    return "The server took too long to respond. It may be waking up - please try again in a minute.";
  }

  // Checks whether a request was sent but no server response was received.
  if (err?.request && !err?.response) {
    // Returns a message indicating that the server cannot be reached.
    return "Cannot reach the server. Check your internet connection and try again in a moment.";
  }

  // Returns the supplied fallback message for other errors.
  return fallback;
}

// Defines the local storage key used to save authentication information.
export const AUTH_STORAGE_KEY = "ecart_auth";

// Defines the delivery areas supported by the E2 warehouse road map.
export const DELIVERY_AREAS = [
  // Defines the Hubballi delivery area with its identifier.
  { id: 4, name: "Hubballi Area" },

  // Defines the Bengaluru delivery area with its identifier.
  { id: 5, name: "Bengaluru Area" },
];

// Defines the payment methods available in the application.
export const PAYMENT_METHODS = [
  // Defines the simulated UPI payment option.
  { value: "SIMULATED_UPI", label: "Google Pay / UPI (Simulated)", hint: "Instant simulated UPI authorization" },

  // Defines the simulated credit or debit card payment option.
  { value: "SIMULATED_CARD", label: "Credit / Debit Card (Simulated)", hint: "Instant simulated card authorization" },

  // Defines the Cash on Delivery payment option.
  { value: "SIMULATED_COD", label: "Cash on Delivery (COD)", hint: "Pay cash upon delivery (remains PENDING until collected)" },
];

// Formats a numeric amount into Indian currency notation.
export function formatCurrency(amount) {
  // Returns the amount with the Indian Rupee symbol and locale formatting.
  return `₹${Number(amount || 0).toLocaleString("en-IN", {
    // Specifies that at least zero decimal places should be displayed.
    minimumFractionDigits: 0,

    // Limits the currency display to two decimal places.
    maximumFractionDigits: 2,
  })}`;
}

// Converts an estimated delivery time in minutes into a readable format.
export function formatEta(minutes) {
  // Returns Pending when the supplied delivery time is missing or invalid.
  if (minutes == null || Number.isNaN(Number(minutes))) return "Pending";

  // Converts the supplied delivery time into a rounded whole number.
  const total = Math.round(Number(minutes));

  // Calculates the number of complete hours.
  const h = Math.floor(total / 60);

  // Calculates the remaining minutes after removing complete hours.
  const m = total % 60;

  // Returns hours and minutes when both values are greater than zero.
  if (h > 0 && m > 0) return `${h}h ${m}m`;

  // Returns only hours when there are no remaining minutes.
  if (h > 0) return `${h}h`;

  // Returns only minutes when the duration is less than one hour.
  return `${m} min`;
}

// Initializes the fallback request counter.
let requestCounter = 0;

// Generates a unique request identifier using the supplied prefix.
export function makeRequestId(prefix = "req") {
  // Checks whether the browser supports the Crypto API and randomUUID method.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    // Generates a request ID using a random UUID.
    return `${prefix}-${crypto.randomUUID()}`;
  }

  // Increments the fallback request counter when UUID generation is unavailable.
  requestCounter += 1;

  // Generates a fallback request ID using the prefix, timestamp and counter.
  return `${prefix}-${Date.now()}-${requestCounter}`;
}

// Checks whether a JWT authentication token has expired.
export function isTokenExpired(token) {
  // Treats missing or invalid token values as expired.
  if (!token || typeof token !== "string") return true;

  // Splits the JWT token into its three standard sections.
  const parts = token.split(".");

  // Checks whether the token contains all three required sections.
  if (parts.length !== 3) return true;

  // Starts the token payload decoding operation.
  try {
    // Converts URL-safe Base64 characters into standard Base64 characters.
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");

    // Decodes the JWT payload from Base64 into a JavaScript object.
    const payload = JSON.parse(atob(base64));

    // Treats tokens without an expiration field as not expired by this check.
    if (!payload.exp) return false;

    // Compares the token expiration timestamp with the current time.
    return payload.exp * 1000 <= Date.now();
  } catch {
    // Treats tokens that cannot be decoded as expired or invalid.
    return true;
  }
}

// Loads and validates the saved authentication session.
export function loadSavedAuth() {
  // Starts the local storage retrieval operation.
  try {
    // Retrieves the saved authentication data using its storage key.
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);

    // Returns null when no authentication information is stored.
    if (!raw) return null;

    // Converts the stored JSON string into a JavaScript object.
    const parsed = JSON.parse(raw);

    // Checks for a valid token, customer ID and unexpired authentication token.
    if (!parsed?.token || !parsed?.customer?.customer_id || isTokenExpired(parsed.token)) {
      // Removes invalid or expired authentication data from local storage.
      localStorage.removeItem(AUTH_STORAGE_KEY);

      // Returns null because the saved session is not valid.
      return null;
    }

    // Returns the validated authentication information.
    return parsed;
  } catch {
    // Returns null if local storage access or JSON parsing fails.
    return null;
  }
}

// Saves the authentication session in browser local storage.
export function saveAuthSession(authData) {
  // Starts the authentication storage operation.
  try {
    // Converts the authentication object into JSON and saves it.
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authData));
  } catch {
    // Ignores storage quota errors without interrupting application execution.
  }
}

// Clears the saved authentication session and confirmed order information.
export function clearAuthSession() {
  // Starts the browser storage cleanup operation.
  try {
    // Removes the saved authentication information.
    localStorage.removeItem(AUTH_STORAGE_KEY);

    // Removes the confirmed order information from session storage.
    sessionStorage.removeItem("ecart_confirmed_order");
  } catch {
    // Ignores storage errors during cleanup.
  }
}

// Checks whether a customer has staff or administrator privileges.
export function isStaffOrAdmin(customer) {
  // Retrieves the customer's role and converts it into uppercase.
  const role = String(customer?.role || "").toUpperCase();

  // Returns true when the customer is either STAFF or ADMIN.
  return role === "STAFF" || role === "ADMIN";
}

// Creates the authorization headers required for protected backend requests.
function authHeaders(token) {
  // Returns the HTTP Authorization header containing the Bearer token.
  return { headers: { Authorization: `Bearer ${token}` } };
}

// Defines the authentication API operations.
export const authApi = {
  // Sends customer login credentials to the backend.
  login: (payload) => axios.post(`${API_URL}/api/auth/login`, payload),

  // Sends customer registration information to the backend.
  register: (payload) => axios.post(`${API_URL}/api/auth/register`, payload),

  // Retrieves the currently authenticated customer's profile.
  me: (token) => axios.get(`${API_URL}/api/auth/me`, authHeaders(token)),

  // Sends a logout request to the backend.
  logout: (token) => axios.post(`${API_URL}/api/auth/logout`, {}, authHeaders(token)),
};

// Defines the product management API operations.
export const productsApi = {
  // Retrieves the product list with optional query parameters.
  list: (params = {}) => axios.get(`${API_URL}/api/products`, { params }),

  // Retrieves an individual product using its ID.
  getById: (id) => axios.get(`${API_URL}/api/products/${id}`),

  // Creates a new product using authenticated access.
  create: (token, payload) => axios.post(`${API_URL}/api/products`, payload, authHeaders(token)),

  // Updates an existing product using its ID and supplied information.
  update: (token, id, payload) => axios.put(`${API_URL}/api/products/${id}`, payload, authHeaders(token)),
};

// Defines the shopping cart API operations.
export const cartApi = {
  // Retrieves the authenticated customer's cart.
  get: (token) => axios.get(`${API_URL}/api/cart`, authHeaders(token)),

  // Adds a product and its requested quantity to the cart.
  addItem: (token, productId, quantity = 1) =>
    axios.post(`${API_URL}/api/cart/items`, { product_id: productId, quantity }, authHeaders(token)),

  // Updates the quantity of an existing cart product.
  setItemQty: (token, productId, quantity) =>
    axios.put(`${API_URL}/api/cart/items/${productId}`, { quantity }, authHeaders(token)),

  // Removes a particular product from the cart.
  removeItem: (token, productId) =>
    axios.delete(`${API_URL}/api/cart/items/${productId}`, authHeaders(token)),

  // Removes all products from the authenticated customer's cart.
  clear: (token) => axios.delete(`${API_URL}/api/cart`, authHeaders(token)),
};

// Defines the order management API operations.
export const ordersApi = {
  // Creates a new order using the supplied order information.
  place: (token, payload) => axios.post(`${API_URL}/api/orders`, payload, authHeaders(token)),

  // Retrieves orders belonging to the authenticated customer.
  mine: (token) => axios.get(`${API_URL}/api/orders/mine`, authHeaders(token)),

  // Retrieves all orders with an optional status filter.
  listAll: (token, status = "") =>
    axios.get(`${API_URL}/api/orders`, { ...authHeaders(token), params: status ? { status } : {} }),

  // Retrieves an individual order using its ID.
  getById: (token, id) => axios.get(`${API_URL}/api/orders/${id}`, authHeaders(token)),

  // Sends a cancellation request for the specified order.
  cancel: (token, id, reason = "Cancelled by customer") =>
    axios.post(`${API_URL}/api/orders/${id}/cancel`, { reason }, authHeaders(token)),

  // Retrieves order-related performance and business metrics.
  metrics: (token) => axios.get(`${API_URL}/api/orders/metrics`, authHeaders(token)),
};

// Defines the payment management API operations.
export const paymentsApi = {
  // Retrieves payment records with optional query parameters.
  list: (token, params = {}) =>
    axios.get(`${API_URL}/api/payments`, { ...authHeaders(token), params }),
};

// Defines the refund management API operations.
export const refundsApi = {
  // Retrieves refund records from the backend.
  list: (token) => axios.get(`${API_URL}/api/refunds`, authHeaders(token)),

  // Submits a refund request for the specified order.
  request: (token, orderId, reason) =>
    axios.post(`${API_URL}/api/refunds/${orderId}/request`, { reason }, authHeaders(token)),

  // Processes an existing refund using its refund ID.
  process: (token, refundId) =>
    axios.post(`${API_URL}/api/refunds/${refundId}/process`, {}, authHeaders(token)),

  // Rejects a refund request and sends the rejection reason.
  reject: (token, refundId, reason) =>
    axios.post(`${API_URL}/api/refunds/${refundId}/reject`, { reason }, authHeaders(token)),
};


// Defines the product return management API operations.
export const returnsApi = {
  // Retrieves the return configuration from the backend.
  config: (token) => axios.get(`${API_URL}/api/returns/config`, authHeaders(token)),

  // Retrieves return records using optional filtering parameters.
  list: (token, params = {}) => axios.get(`${API_URL}/api/returns`, { ...authHeaders(token), params }),

  // Submits a return request for a specified order.
  request: (token, orderId, payload) =>
    axios.post(`${API_URL}/api/returns/${orderId}/request`, payload, authHeaders(token)),

  // Approves a return request using its return ID.
  approve: (token, returnId, payload = {}) =>
    axios.post(`${API_URL}/api/returns/${returnId}/approve`, payload, authHeaders(token)),

  // Marks an approved return as completed.
  complete: (token, returnId, payload = {}) =>
    axios.post(`${API_URL}/api/returns/${returnId}/complete`, payload, authHeaders(token)),

  // Rejects a return request using its return ID.
  reject: (token, returnId, payload = {}) =>
    axios.post(`${API_URL}/api/returns/${returnId}/reject`, payload, authHeaders(token)),
};

// Defines the product exchange management API operations.
export const exchangesApi = {
  // Retrieves exchange records with optional filtering parameters.
  list: (token, params = {}) => axios.get(`${API_URL}/api/exchanges`, { ...authHeaders(token), params }),

  // Submits an exchange request for a specified order.
  request: (token, orderId, payload) =>
    axios.post(`${API_URL}/api/exchanges/${orderId}/request`, payload, authHeaders(token)),

  // Approves an exchange request using its exchange ID.
  approve: (token, exchangeId, payload = {}) =>
    axios.post(`${API_URL}/api/exchanges/${exchangeId}/approve`, payload, authHeaders(token)),

  // Marks an approved exchange as completed.
  complete: (token, exchangeId, payload = {}) =>
    axios.post(`${API_URL}/api/exchanges/${exchangeId}/complete`, payload, authHeaders(token)),

  // Rejects an exchange request using its exchange ID.
  reject: (token, exchangeId, payload = {}) =>
    axios.post(`${API_URL}/api/exchanges/${exchangeId}/reject`, payload, authHeaders(token)),
};

// Defines the inventory management API operations.
export const inventoryApi = {
  // Retrieves the inventory list from the backend.
  list: (token) => axios.get(`${API_URL}/api/inventory`, authHeaders(token)),

  // Retrieves inventory information for a particular product.
  getByProduct: (token, productId) => axios.get(`${API_URL}/api/inventory/${productId}`, authHeaders(token)),

  // Retrieves inventory transaction records with optional filters.
  transactions: (token, params = {}) =>
    axios.get(`${API_URL}/api/inventory/transactions`, { ...authHeaders(token), params }),

  // Retrieves inventory reservation records with optional filters.
  reservations: (token, params = {}) =>
    axios.get(`${API_URL}/api/inventory/reservations`, { ...authHeaders(token), params }),

  // Retrieves reservations belonging to the authenticated customer.
  myReservations: (token) => axios.get(`${API_URL}/api/inventory/reservations/mine`, authHeaders(token)),

  // Retrieves inventory alerts and optionally includes all alerts.
  alerts: (token, all = false) =>
    axios.get(`${API_URL}/api/inventory/alerts`, { ...authHeaders(token), params: { all } }),

  // Marks a specified inventory alert as resolved.
  resolveAlert: (token, alertId) =>
    axios.post(`${API_URL}/api/inventory/alerts/${alertId}/resolve`, {}, authHeaders(token)),

  // Submits an inventory adjustment request to the backend.
  adjust: (token, payload) => axios.post(`${API_URL}/api/inventory/adjust`, payload, authHeaders(token)),
};

// Defines the order fulfilment and warehouse operations API.
export const fulfilmentApi = {
  // Retrieves the list of fulfilment records.
  list: (token) => axios.get(`${API_URL}/api/fulfilment`, authHeaders(token)),

  // Retrieves fulfilment information for a particular order.
  getByOrder: (token, orderId) => axios.get(`${API_URL}/api/fulfilment/${orderId}`, authHeaders(token)),

  // Retrieves fulfilment performance metrics.
  metrics: (token) => axios.get(`${API_URL}/api/fulfilment/metrics`, authHeaders(token)),

  // Updates the fulfilment stage for a specified order.
  setStage: (token, orderId, payload) =>
    axios.put(`${API_URL}/api/fulfilment/orders/${orderId}/stage`, payload, authHeaders(token)),

  // Marks an order as delivered.
  deliver: (token, orderId, payload = {}) =>
    axios.post(`${API_URL}/api/fulfilment/orders/${orderId}/deliver`, payload, authHeaders(token)),

  // Requests warehouse reallocation for the supplied fulfilment information.
  reallocate: (token, payload) =>
    axios.post(`${API_URL}/api/fulfilment/reallocate`, payload, authHeaders(token)),
};

// Defines the application monitoring and performance API operations.
export const monitoringApi = {
  // Retrieves the overall system monitoring summary.
  summary: (token) => axios.get(`${API_URL}/api/monitoring/summary`, authHeaders(token)),

  // Retrieves the backend system health information.
  health: (token) => axios.get(`${API_URL}/api/monitoring/health`, authHeaders(token)),

  // Retrieves monitoring logs with optional engine and record limit filters.
  logs: (token, engine = "", limit = null) =>
    axios.get(`${API_URL}/api/monitoring/logs`, {
      // Adds the authentication header to the monitoring request.
      ...authHeaders(token),

      // Includes only the optional engine and limit parameters when provided.
      params: { ...(engine ? { engine } : {}), ...(limit ? { limit } : {}) },
    }),

  // Retrieves warehouse information for monitoring purposes.
  warehouses: (token) => axios.get(`${API_URL}/api/monitoring/warehouses`, authHeaders(token)),
};
