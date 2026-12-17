import { useMemo, useState } from "react";
import {
  Box,
  Button,
  Chip,
  TextField,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from "@mui/material";
import { formatCurrency } from "../../api";
import { NAVY } from "../../theme";
import { EmptyState, FilterChips, PanelCard, PanelToolbar, StatCard, SummaryGrid } from "./e3Shared";

function stockState(item) {
  const stock = Number(item.stock_quantity);
  const threshold = Number(item.low_stock_threshold);
  if (stock <= 0) return "OUT";
  if (Number.isFinite(threshold) && stock <= threshold) return "LOW";
  return "OK";
}

export default function InventoryPanel({ inventory, returnedStockUnits = 0, onAdjust, onEdit }) {
  const [filter, setFilter] = useState("ALL");
  const [text, setText] = useState("");

  const { enriched, low, out, mismatched, availableTotal, reservedTotal } = useMemo(() => {
    const list = inventory.map((i) => ({ ...i, _state: stockState(i) }));
    let lowCount = 0;
    let outCount = 0;
    let mismatchCount = 0;
    let avail = 0;
    let resv = 0;
    for (const i of list) {
      if (i._state === "LOW") lowCount += 1;
      else if (i._state === "OUT") outCount += 1;
      if (i.is_consistent === false) mismatchCount += 1;
      avail += Number(i.stock_quantity || 0);
      resv += Number(i.reserved_quantity || 0);
    }
    return {
      enriched: list,
      low: lowCount,
      out: outCount,
      mismatched: mismatchCount,
      availableTotal: avail,
      reservedTotal: resv,
    };
  }, [inventory]);

  const needle = text.trim().toLowerCase();
  const visible = useMemo(
    () =>
      enriched.filter((i) => {
        if (filter === "LOW" && i._state !== "LOW") return false;
        if (filter === "OUT" && i._state !== "OUT") return false;
        if (filter === "MISMATCH" && i.is_consistent !== false) return false;
        if (needle && !`${i.product_name} ${i.sku || ""} ${i.product_id}`.toLowerCase().includes(needle)) return false;
        return true;
      }),
    [enriched, filter, needle]
  );

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SummaryGrid columns={5}>
        <StatCard label="AVAILABLE STOCK" value={availableTotal} hint={`${inventory.length} products`} />
        <StatCard label="RESERVED STOCK" value={reservedTotal} hint="Held for active orders" />
        <StatCard label="RETURNED STOCK" value={`+${returnedStockUnits}`} hint="Verified return restocks" accent="#15803d" />
        <StatCard label="LOW / OUT" value={`${low} / ${out}`} hint="Low / out of stock" accent={low || out ? "#b45309" : undefined} />
        <StatCard
          label="CONSISTENCY"
          value={mismatched === 0 ? "All synced" : `${mismatched} mismatch`}
          hint="Central vs warehouse totals"
          accent={mismatched ? "#b91c1c" : "#15803d"}
        />
      </SummaryGrid>

      <PanelCard
        title="E3 Inventory & Warehouse Synchronization"
        subtitle="Available stock is what can still be sold; reserved stock is held for orders in progress."
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar>
            <TextField
              size="small"
              label="Search product or SKU"
              value={text}
              onChange={(e) => setText(e.target.value)}
              sx={{ width: { xs: "100%", sm: 260 } }}
            />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Inventory filter"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "ALL", label: "All", count: inventory.length },
              { value: "LOW", label: "Low stock", count: low },
              { value: "OUT", label: "Out of stock", count: out },
              { value: "MISMATCH", label: "Inconsistent", count: mismatched },
            ]}
          />
        </Box>

        {visible.length === 0 ? (
          <EmptyState
            title="No products to show"
            text={inventory.length === 0 ? "No inventory records were returned." : "No products match the current filters."}
          />
        ) : (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Product</TableCell>
                  <TableCell>Price</TableCell>
                  <TableCell align="right">Available</TableCell>
                  <TableCell align="right">Reserved</TableCell>
                  <TableCell>Stock level</TableCell>
                  <TableCell>Consistency</TableCell>
                  <TableCell>Warehouse breakdown (available / reserved)</TableCell>
                  <TableCell align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map((item) => (
                  <TableRow key={item.product_id} hover>
                    <TableCell>
                      <Typography variant="body2" fontWeight={700} sx={{ color: NAVY }}>
                        {item.product_name}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {item.sku || `#${item.product_id}`}
                      </Typography>
                    </TableCell>
                    <TableCell>{formatCurrency(item.price)}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700 }}>
                      {item.stock_quantity}
                    </TableCell>
                    <TableCell align="right">{item.reserved_quantity ?? 0}</TableCell>
                    <TableCell>
                      <Tooltip title={`Low-stock threshold: ${item.low_stock_threshold ?? "n/a"}`}>
                        <Chip
                          size="small"
                          label={item._state === "OUT" ? "Out of stock" : item._state === "LOW" ? "Low stock" : "In stock"}
                          color={item._state === "OUT" ? "error" : item._state === "LOW" ? "warning" : "success"}
                          variant={item._state === "OK" ? "outlined" : "filled"}
                        />
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      <Tooltip title={`Central ${item.stock_quantity} · Warehouse total ${item.warehouse_stock_total}`}>
                        <Chip
                          size="small"
                          label={item.is_consistent ? "Synced" : "Mismatch"}
                          color={item.is_consistent ? "success" : "error"}
                        />
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap" }}>
                        {(item.warehouses || []).map((w) => (
                          <Chip
                            key={w.warehouse_id}
                            size="small"
                            variant="outlined"
                            label={`${w.warehouse_name}: ${w.quantity_available} / ${w.reserved_quantity}`}
                          />
                        ))}
                        {(item.warehouses || []).length === 0 && (
                          <Typography variant="caption" color="text.secondary">
                            No warehouse stock rows
                          </Typography>
                        )}
                      </Box>
                    </TableCell>
                    <TableCell align="right">
                      <Box sx={{ display: "flex", gap: 0.75, justifyContent: "flex-end" }}>
                        {onEdit && (
                          <Button size="small" variant="text" onClick={() => onEdit(item)}>
                            Edit
                          </Button>
                        )}
                        <Button size="small" variant="outlined" onClick={() => onAdjust(item)}>
                          Adjust Stock
                        </Button>
                      </Box>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </PanelCard>
    </Box>
  );
}
