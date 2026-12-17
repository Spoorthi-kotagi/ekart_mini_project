import { useMemo, useState } from "react";
import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { inventoryApi } from "../../api";
import {
  EmptyState,
  ErrorAlert,
  FilterChips,
  LoadingBar,
  OrderIdSearch,
  PanelCard,
  PanelToolbar,
  StatCard,
  StatusChip,
  SummaryGrid,
  TablePaginationBar,
} from "./e3Shared";
import { formatDateTime, useRemoteData } from "./e3Utils";

// Backend statuses (stock_reservations.status CHECK): RESERVED, CONFIRMED, RELEASED, RESTORED.
const ACTIVE_SET = new Set(["RESERVED", "CONFIRMED"]);
const PAGE_SIZE = 20;

export default function ReservationsPanel({ token, refreshKey, onAuthError }) {
  const [filter, setFilter] = useState("ALL");
  const [draftOrderId, setDraftOrderId] = useState("");
  const [orderId, setOrderId] = useState("");
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const res = await inventoryApi.reservations(token, orderId ? { orderId } : {});
      return Array.isArray(res.data) ? res.data : [];
    },
    `${orderId}|${refreshKey}|${reload}`,
    onAuthError,
    "Could not load stock reservations."
  );

  const rows = useMemo(() => data || [], [data]);
  const stats = useMemo(() => {
    const counts = { ALL: rows.length, ACTIVE: 0, RESERVED: 0, CONFIRMED: 0, RELEASED: 0, RESTORED: 0 };
    const units = { ALL: 0, ACTIVE: 0, RELEASED: 0, RESTORED: 0 };
    for (const r of rows) {
      const q = Number(r.quantity || 0);
      units.ALL += q;
      if (ACTIVE_SET.has(r.status)) {
        counts.ACTIVE += 1;
        units.ACTIVE += q;
      }
      if (counts[r.status] !== undefined) counts[r.status] += 1;
      if (units[r.status] !== undefined) units[r.status] += q;
    }
    return { counts, units };
  }, [rows]);

  const visible = useMemo(
    () =>
      rows.filter((r) => {
        if (filter === "ALL") return true;
        if (filter === "ACTIVE") return ACTIVE_SET.has(r.status);
        return r.status === filter;
      }),
    [rows, filter]
  );

  const safePage = Math.min(page, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(() => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE), [visible, safePage]);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SummaryGrid columns={5}>
        <StatCard label="LOADED" value={stats.counts.ALL} hint={`${stats.units.ALL} units in total`} />
        <StatCard
          label="ACTIVE HOLDS"
          value={stats.counts.ACTIVE}
          hint={`${stats.units.ACTIVE} units held`}
        />
        <StatCard label="CONFIRMED" value={stats.counts.CONFIRMED} hint={`${stats.counts.RESERVED} still reserved`} />
        <StatCard label="RELEASED" value={stats.counts.RELEASED} hint={`${stats.units.RELEASED} units`} />
        <StatCard label="RESTORED" value={stats.counts.RESTORED} hint={`${stats.units.RESTORED} units`} />
      </SummaryGrid>

      <PanelCard
        title="Stock Reservations"
        subtitle={
          orderId
            ? `Showing reservations for order #${orderId}.`
            : "Most recent 100 reservations returned by GET /api/inventory/reservations."
        }
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar onRefresh={() => setReload((n) => n + 1)} refreshing={loading}>
            <OrderIdSearch
              value={draftOrderId}
              onChange={setDraftOrderId}
              appliedValue={orderId}
              onSubmit={() => { setOrderId(draftOrderId); setPage(0); }}
              onClear={() => {
                setDraftOrderId("");
                setOrderId("");
                setPage(0);
              }}
            />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Reservation status filter"
            value={filter}
            onChange={(v) => { setFilter(v); setPage(0); }}
            options={[
              { value: "ALL", label: "All", count: stats.counts.ALL },
              { value: "ACTIVE", label: "Active (reserved + confirmed)", count: stats.counts.ACTIVE },
              { value: "RESERVED", label: "Reserved", count: stats.counts.RESERVED },
              { value: "CONFIRMED", label: "Confirmed", count: stats.counts.CONFIRMED },
              { value: "RELEASED", label: "Released", count: stats.counts.RELEASED },
              { value: "RESTORED", label: "Restored", count: stats.counts.RESTORED },
            ]}
          />
        </Box>

        <LoadingBar show={loading} />
        <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />

        {!error && !loading && visible.length === 0 ? (
          <EmptyState
            title="No reservations to show"
            text={
              rows.length === 0
                ? orderId
                  ? `No reservations exist for order #${orderId}.`
                  : "Reservations appear here once orders are allocated to warehouses."
                : "No reservations match the selected status."
            }
          />
        ) : (
          visible.length > 0 && (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Reservation</TableCell>
                      <TableCell>Order</TableCell>
                      <TableCell>Product</TableCell>
                      <TableCell>Warehouse</TableCell>
                      <TableCell align="right">Reserved qty</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Plan</TableCell>
                      <TableCell>Created</TableCell>
                      <TableCell>Updated</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedVisible.map((r) => (
                    <TableRow key={r.reservation_id} hover>
                      <TableCell>#{r.reservation_id}</TableCell>
                      <TableCell>#{r.order_id}</TableCell>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>
                          {r.product_name || `Product #${r.product_id}`}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          ID {r.product_id}
                        </Typography>
                      </TableCell>
                      <TableCell>{r.warehouse_name || `Warehouse #${r.warehouse_id}`}</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 700 }}>
                        {r.quantity}
                      </TableCell>
                      <TableCell>
                        <StatusChip status={r.status} />
                      </TableCell>
                      <TableCell>
                        <Typography variant="caption" color="text.secondary">
                          Round {r.round_no} · Rank {r.plan_rank}
                        </Typography>
                      </TableCell>
                      <TableCell>{formatDateTime(r.created_at)}</TableCell>
                      <TableCell>{formatDateTime(r.updated_at)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            <TablePaginationBar page={safePage} totalRows={visible.length} pageSize={PAGE_SIZE} onPageChange={setPage} />
            </>
          )
        )}
      </PanelCard>
    </Box>
  );
}
