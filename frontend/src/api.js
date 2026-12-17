import axios from "axios";

// In development the API defaults to the local backend. In a production build the URL MUST come
// from VITE_API_URL (set in Vercel), otherwise every visitor's browser would call THEIR OWN
// localhost:5000 and registration/login would fail for everyone except the developer.
const RAW_API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000" : "");
export const API_URL = RAW_API_URL.replace(/\/+$/, "");
export const API_URL_MISSING = !API_URL;

// Render free instances can take ~50s to wake up, so allow a generous timeout.
axios.defaults.timeout = 60000;

// Turns an axios error into a message the user can act on.
export function getApiErrorMessage(err, fallback = "Something went wrong. Please try again.") {
  if (API_URL_MISSING) {
    return "This app is not connected to its server (VITE_API_URL is not configured). Please contact the site owner.";
  }
  if (err?.response?.data?.message) return err.response.data.message;
  if (err?.code === "ECONNABORTED") {
    return "The server took too long to respond. It may be waking up - please try again in a minute.";
  }
  if (err?.request && !err?.response) {
    return "Cannot reach the server. Check your internet connection and try again in a moment.";
  }
  return fallback;
}
export const AUTH_STORAGE_KEY = "ecart_auth";

// Delivery areas known to the E2 warehouse road map
export const DELIVERY_AREAS = [
  { id: 4, name: "Hubballi Area" },
  { id: 5, name: "Bengaluru Area" },
];

export const PAYMENT_METHODS = [
  { value: "SIMULATED_UPI", label: "Google Pay / UPI (Simulated)", hint: "Instant simulated UPI authorization" },
  { value: "SIMULATED_CARD", label: "Credit / Debit Card (Simulated)", hint: "Instant simulated card authorization" },
  { value: "SIMULATED_COD", label: "Cash on Delivery (COD)", hint: "Pay cash upon delivery (remains PENDING until collected)" },
];

export function formatCurrency(amount) {
  return `₹${Number(amount || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function formatEta(minutes) {
  if (minutes == null || Number.isNaN(Number(minutes))) return "Pending";
  const total = Math.round(Number(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m} min`;
}

let requestCounter = 0;

export function makeRequestId(prefix = "req") {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  requestCounter += 1;
  return `${prefix}-${Date.now()}-${requestCounter}`;
}

export function isTokenExpired(token) {
  if (!token || typeof token !== "string") return true;
  const parts = token.split(".");
  if (parts.length !== 3) return true;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(base64));
    if (!payload.exp) return false;
    return payload.exp * 1000 <= Date.now();
  } catch {
    return true;
  }
}

export function loadSavedAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.customer?.customer_id || isTokenExpired(parsed.token)) {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveAuthSession(authData) {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authData));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearAuthSession() {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    sessionStorage.removeItem("ecart_confirmed_order");
  } catch {
    // Ignore storage errors
  }
}

export function isStaffOrAdmin(customer) {
  const role = String(customer?.role || "").toUpperCase();
  return role === "STAFF" || role === "ADMIN";
}

function authHeaders(token) {
  return { headers: { Authorization: `Bearer ${token}` } };
}

export const authApi = {
  login: (payload) => axios.post(`${API_URL}/api/auth/login`, payload),
  register: (payload) => axios.post(`${API_URL}/api/auth/register`, payload),
  me: (token) => axios.get(`${API_URL}/api/auth/me`, authHeaders(token)),
  logout: (token) => axios.post(`${API_URL}/api/auth/logout`, {}, authHeaders(token)),
};

export const productsApi = {
  list: (params = {}) => axios.get(`${API_URL}/api/products`, { params }),
  getById: (id) => axios.get(`${API_URL}/api/products/${id}`),
  create: (token, payload) => axios.post(`${API_URL}/api/products`, payload, authHeaders(token)),
  update: (token, id, payload) => axios.put(`${API_URL}/api/products/${id}`, payload, authHeaders(token)),
};

export const cartApi = {
  get: (token) => axios.get(`${API_URL}/api/cart`, authHeaders(token)),
  addItem: (token, productId, quantity = 1) =>
    axios.post(`${API_URL}/api/cart/items`, { product_id: productId, quantity }, authHeaders(token)),
  setItemQty: (token, productId, quantity) =>
    axios.put(`${API_URL}/api/cart/items/${productId}`, { quantity }, authHeaders(token)),
  removeItem: (token, productId) =>
    axios.delete(`${API_URL}/api/cart/items/${productId}`, authHeaders(token)),
  clear: (token) => axios.delete(`${API_URL}/api/cart`, authHeaders(token)),
};

export const ordersApi = {
  place: (token, payload) => axios.post(`${API_URL}/api/orders`, payload, authHeaders(token)),
  mine: (token) => axios.get(`${API_URL}/api/orders/mine`, authHeaders(token)),
  listAll: (token, status = "") =>
    axios.get(`${API_URL}/api/orders`, { ...authHeaders(token), params: status ? { status } : {} }),
  getById: (token, id) => axios.get(`${API_URL}/api/orders/${id}`, authHeaders(token)),
  cancel: (token, id, reason = "Cancelled by customer") =>
    axios.post(`${API_URL}/api/orders/${id}/cancel`, { reason }, authHeaders(token)),
  metrics: (token) => axios.get(`${API_URL}/api/orders/metrics`, authHeaders(token)),
};

export const paymentsApi = {
  list: (token, params = {}) =>
    axios.get(`${API_URL}/api/payments`, { ...authHeaders(token), params }),
};

export const refundsApi = {
  list: (token) => axios.get(`${API_URL}/api/refunds`, authHeaders(token)),
  request: (token, orderId, reason) =>
    axios.post(`${API_URL}/api/refunds/${orderId}/request`, { reason }, authHeaders(token)),
  process: (token, refundId) =>
    axios.post(`${API_URL}/api/refunds/${refundId}/process`, {}, authHeaders(token)),
  reject: (token, refundId, reason) =>
    axios.post(`${API_URL}/api/refunds/${refundId}/reject`, { reason }, authHeaders(token)),
};

export const returnsApi = {
  config: (token) => axios.get(`${API_URL}/api/returns/config`, authHeaders(token)),
  list: (token, params = {}) => axios.get(`${API_URL}/api/returns`, { ...authHeaders(token), params }),
  request: (token, orderId, payload) =>
    axios.post(`${API_URL}/api/returns/${orderId}/request`, payload, authHeaders(token)),
  approve: (token, returnId, payload = {}) =>
    axios.post(`${API_URL}/api/returns/${returnId}/approve`, payload, authHeaders(token)),
  complete: (token, returnId, payload = {}) =>
    axios.post(`${API_URL}/api/returns/${returnId}/complete`, payload, authHeaders(token)),
  reject: (token, returnId, payload = {}) =>
    axios.post(`${API_URL}/api/returns/${returnId}/reject`, payload, authHeaders(token)),
};

export const exchangesApi = {
  list: (token, params = {}) => axios.get(`${API_URL}/api/exchanges`, { ...authHeaders(token), params }),
  request: (token, orderId, payload) =>
    axios.post(`${API_URL}/api/exchanges/${orderId}/request`, payload, authHeaders(token)),
  approve: (token, exchangeId, payload = {}) =>
    axios.post(`${API_URL}/api/exchanges/${exchangeId}/approve`, payload, authHeaders(token)),
  complete: (token, exchangeId, payload = {}) =>
    axios.post(`${API_URL}/api/exchanges/${exchangeId}/complete`, payload, authHeaders(token)),
  reject: (token, exchangeId, payload = {}) =>
    axios.post(`${API_URL}/api/exchanges/${exchangeId}/reject`, payload, authHeaders(token)),
};

export const inventoryApi = {
  list: (token) => axios.get(`${API_URL}/api/inventory`, authHeaders(token)),
  getByProduct: (token, productId) => axios.get(`${API_URL}/api/inventory/${productId}`, authHeaders(token)),
  transactions: (token, params = {}) =>
    axios.get(`${API_URL}/api/inventory/transactions`, { ...authHeaders(token), params }),
  reservations: (token, params = {}) =>
    axios.get(`${API_URL}/api/inventory/reservations`, { ...authHeaders(token), params }),
  myReservations: (token) => axios.get(`${API_URL}/api/inventory/reservations/mine`, authHeaders(token)),
  alerts: (token, all = false) =>
    axios.get(`${API_URL}/api/inventory/alerts`, { ...authHeaders(token), params: { all } }),
  resolveAlert: (token, alertId) =>
    axios.post(`${API_URL}/api/inventory/alerts/${alertId}/resolve`, {}, authHeaders(token)),
  adjust: (token, payload) => axios.post(`${API_URL}/api/inventory/adjust`, payload, authHeaders(token)),
};

export const fulfilmentApi = {
  list: (token) => axios.get(`${API_URL}/api/fulfilment`, authHeaders(token)),
  getByOrder: (token, orderId) => axios.get(`${API_URL}/api/fulfilment/${orderId}`, authHeaders(token)),
  metrics: (token) => axios.get(`${API_URL}/api/fulfilment/metrics`, authHeaders(token)),
  setStage: (token, orderId, payload) =>
    axios.put(`${API_URL}/api/fulfilment/orders/${orderId}/stage`, payload, authHeaders(token)),
  deliver: (token, orderId, payload = {}) =>
    axios.post(`${API_URL}/api/fulfilment/orders/${orderId}/deliver`, payload, authHeaders(token)),
  reallocate: (token, payload) =>
    axios.post(`${API_URL}/api/fulfilment/reallocate`, payload, authHeaders(token)),
};

export const monitoringApi = {
  summary: (token) => axios.get(`${API_URL}/api/monitoring/summary`, authHeaders(token)),
  health: (token) => axios.get(`${API_URL}/api/monitoring/health`, authHeaders(token)),
  logs: (token, engine = "", limit = null) =>
    axios.get(`${API_URL}/api/monitoring/logs`, {
      ...authHeaders(token),
      params: { ...(engine ? { engine } : {}), ...(limit ? { limit } : {}) },
    }),
  warehouses: (token) => axios.get(`${API_URL}/api/monitoring/warehouses`, authHeaders(token)),
};
