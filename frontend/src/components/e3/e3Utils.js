import { useEffect, useRef, useState } from "react";
import { PAYMENT_METHODS } from "../../api";

export function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function apiErrorMessage(err, fallback) {
  const fromServer = err?.response?.data?.message;
  if (fromServer) return fromServer;
  if (!err?.response && err?.message) return `${fallback} (${err.message})`;
  return fallback;
}

export function paymentMethodLabel(value) {
  if (!value) return "—";
  if (value === "SIMULATED_EXCHANGE") return "Exchange Replacement (₹0)";
  return PAYMENT_METHODS.find((m) => m.value === value)?.label || value;
}

// MUI chip colour for every status string the E3 backend can return.
export function statusColor(status) {
  switch (String(status || "").toUpperCase()) {
    case "PAID":
    case "COMPLETED":
    case "SHIPPED":
    case "DELIVERED":
    case "ALLOCATED":
    case "CONFIRMED":
    case "RESTOCK":
    case "RESTORE":
    case "RETURN_RESTORE":
      return "success";
    case "PENDING":
    case "DEDUCT":
    case "RESTORED":
      return "warning";
    case "FAILED":
    case "CANCELLED":
    case "REJECTED":
      return "error";
    case "REFUNDED":
    case "RESERVED":
    case "RESERVE":
    case "APPROVED":
      return "info";
    case "ADJUSTMENT":
    case "PICKED":
    case "PACKED":
      return "primary";
    default:
      return "default";
  }
}

export function severityColor(sev) {
  switch (sev) {
    case "CRITICAL":
    case "ERROR":
      return "error";
    case "WARN":
      return "warning";
    default:
      return "info";
  }
}

/**
 * Loads data when `requestKey` changes. `loading` is derived (not set inside the
 * effect), so a refresh keeps the previous rows on screen while the new request runs.
 */
export function useRemoteData(fetcher, requestKey, onAuthError, fallbackMessage) {
  const latest = useRef({ fetcher, onAuthError, fallbackMessage });
  useEffect(() => {
    latest.current = { fetcher, onAuthError, fallbackMessage };
  });
  const [result, setResult] = useState({ key: null, data: null, error: "" });

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await latest.current.fetcher();
        if (active) setResult({ key: requestKey, data, error: "" });
      } catch (err) {
        if (!active) return;
        if (err?.response?.status === 401) {
          latest.current.onAuthError?.();
          return;
        }
        setResult({
          key: requestKey,
          data: null,
          error: apiErrorMessage(err, latest.current.fallbackMessage || "Request failed."),
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [requestKey]);

  return { data: result.data, error: result.error, loading: result.key !== requestKey };
}
