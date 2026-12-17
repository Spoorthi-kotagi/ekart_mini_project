import { memo } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  InputAdornment,
  LinearProgress,
  TextField,
  Typography,
} from "@mui/material";
import SearchIcon from "@mui/icons-material/Search";
import RefreshIcon from "@mui/icons-material/Refresh";
import InboxOutlinedIcon from "@mui/icons-material/InboxOutlined";
import { NAVY } from "../../theme";
import { statusColor } from "./e3Utils";

export const StatusChip = memo(function StatusChip({ status, label, variant = "filled" }) {
  if (!status) return <Chip size="small" label={label || "—"} variant="outlined" />;
  return <Chip size="small" label={label || status} color={statusColor(status)} variant={variant} />;
});

export function SummaryGrid({ children, columns = 4 }) {
  return (
    <Box
      sx={{
        display: "grid",
        gap: 2,
        gridTemplateColumns: {
          xs: "repeat(2, 1fr)",
          md: `repeat(${Math.min(columns, 4)}, 1fr)`,
          lg: `repeat(${columns}, 1fr)`,
        },
      }}
    >
      {children}
    </Box>
  );
}

export const StatCard = memo(function StatCard({ label, value, hint, accent }) {
  return (
    <Card>
      <CardContent sx={{ p: 2, "&:last-child": { pb: 2 } }}>
        <Typography variant="caption" color="text.secondary" fontWeight={700}>
          {label}
        </Typography>
        <Typography variant="h5" sx={{ color: accent || NAVY, mt: 0.25 }}>
          {value}
        </Typography>
        {hint && (
          <Typography variant="caption" color="text.secondary">
            {hint}
          </Typography>
        )}
      </CardContent>
    </Card>
  );
});

export function SimulatedBanner({ children }) {
  return (
    <Alert severity="info" variant="outlined">
      {children ||
        "Payments and refunds in eCart are simulated. No real payment gateway is connected and no money moves."}
    </Alert>
  );
}

export function PanelToolbar({ children, onRefresh, refreshing }) {
  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1.5 }}>
      {children}
      {onRefresh && (
        <Button
          variant="outlined"
          size="small"
          startIcon={<RefreshIcon />}
          onClick={onRefresh}
          disabled={refreshing}
          sx={{ ml: { sm: "auto" }, borderColor: NAVY, color: NAVY }}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </Button>
      )}
    </Box>
  );
}

// Clickable filter chips. options: [{ value, label, count }]
export function FilterChips({ options, value, onChange, ariaLabel }) {
  return (
    <Box role="group" aria-label={ariaLabel} sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <Chip
            key={opt.value}
            size="small"
            clickable
            aria-pressed={selected}
            onClick={() => onChange(opt.value)}
            label={opt.count == null ? opt.label : `${opt.label} (${opt.count})`}
            color={selected ? "primary" : "default"}
            variant={selected ? "filled" : "outlined"}
          />
        );
      })}
    </Box>
  );
}

/**
 * Order ID search box. With onSubmit it is a "search then call the API" box;
 * without it, it filters already-loaded rows as you type.
 */
export function OrderIdSearch({ value, onChange, onSubmit, onClear, appliedValue }) {
  const submitMode = typeof onSubmit === "function";
  return (
    <Box
      component="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (submitMode) onSubmit();
      }}
      sx={{ display: "flex", gap: 1, alignItems: "center" }}
    >
      <TextField
        size="small"
        label="Search by order ID"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ""))}
        slotProps={{
          htmlInput: { inputMode: "numeric", "aria-label": "Search by order ID" },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          },
        }}
        sx={{ width: { xs: "100%", sm: 220 } }}
      />
      {submitMode && (
        <Button type="submit" size="small" variant="contained" sx={{ bgcolor: NAVY }}>
          Search
        </Button>
      )}
      {(value || appliedValue) && (
        <Button size="small" onClick={onClear}>
          Clear
        </Button>
      )}
    </Box>
  );
}

export function LoadingBar({ show }) {
  return show ? <LinearProgress sx={{ borderRadius: 1 }} /> : <Box sx={{ height: 4 }} />;
}

export function EmptyState({ title, text }) {
  return (
    <Box sx={{ textAlign: "center", py: 5, px: 2 }}>
      <InboxOutlinedIcon sx={{ fontSize: 44, color: "#94a3b8", mb: 1 }} />
      <Typography variant="subtitle1" sx={{ color: NAVY, fontWeight: 700 }}>
        {title}
      </Typography>
      {text && (
        <Typography variant="body2" color="text.secondary">
          {text}
        </Typography>
      )}
    </Box>
  );
}

export function ErrorAlert({ message, onRetry }) {
  if (!message) return null;
  return (
    <Alert
      severity="error"
      action={
        onRetry ? (
          <Button color="inherit" size="small" onClick={onRetry}>
            Retry
          </Button>
        ) : null
      }
    >
      {message}
    </Alert>
  );
}

export function PanelCard({ title, subtitle, children }) {
  return (
    <Card>
      <CardContent sx={{ p: { xs: 2, sm: 3 } }}>
        {title && (
          <Typography variant="h6" sx={{ color: NAVY }}>
            {title}
          </Typography>
        )}
        {subtitle && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {subtitle}
          </Typography>
        )}
        {children}
      </CardContent>
    </Card>
  );
}

export function TablePaginationBar({ page, totalRows, pageSize = 20, onPageChange }) {
  if (totalRows <= pageSize) return null;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mt: 1.5 }}>
      <Typography variant="caption" color="text.secondary">
        Page {safePage + 1} of {totalPages} ({totalRows} records)
      </Typography>
      <Box sx={{ display: "flex", gap: 1 }}>
        <Button size="small" variant="outlined" disabled={safePage <= 0} onClick={() => onPageChange(Math.max(0, safePage - 1))}>
          Previous
        </Button>
        <Button size="small" variant="outlined" disabled={safePage >= totalPages - 1} onClick={() => onPageChange(Math.min(totalPages - 1, safePage + 1))}>
          Next
        </Button>
      </Box>
    </Box>
  );
}
