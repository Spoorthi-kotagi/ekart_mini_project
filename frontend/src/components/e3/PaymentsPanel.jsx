import { useMemo, useState } from "react";
import {
  Box,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { formatCurrency, paymentsApi } from "../../api";
import {
  EmptyState,
  ErrorAlert,
  FilterChips,
  LoadingBar,
  OrderIdSearch,
  PanelCard,
  PanelToolbar,
  SimulatedBanner,
  StatCard,
  StatusChip,
  SummaryGrid,
  TablePaginationBar,
} from "./e3Shared";
import { formatDateTime, useRemoteData } from "./e3Utils";
import OrderDetailsDialog from "./OrderDetailsDialog";

const STATUSES = ["PAID", "PENDING", "FAILED", "REFUNDED"];
const PAGE_SIZE = 20;

export default function PaymentsPanel({ token, refreshKey, onAuthError, onRefresh, refreshing, onOrderChanged }) {
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [detailId, setDetailId] = useState(null);
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const res = await paymentsApi.list(token, { limit: 500 });
      return Array.isArray(res.data) ? res.data : [];
    },
    `${refreshKey}|${reload}`,
    onAuthError,
    "Could not load payment records."
  );
  const rows = useMemo(() => data || [], [data]);
  const stats = useMemo(() => {
    const counts = { PAID: 0, PENDING: 0, FAILED: 0, REFUNDED: 0 };
    const sums = { PAID: 0, PENDING: 0, FAILED: 0, REFUNDED: 0 };
    for (const r of rows) {
      if (counts[r.status] !== undefined) {
        counts[r.status] += 1;
        sums[r.status] += Number(r.amount || 0);
      }
    }
    return { counts, sums };
  }, [rows]);

  const visible = useMemo(
    () =>
      rows.filter((r) => {
        if (filter !== "ALL" && r.status !== filter) return false;
        if (search && !String(r.order_id).includes(search)) return false;
        return true;
      }),
    [rows, filter, search]
  );

  const safePage = Math.min(page, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(
    () => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),
    [visible, safePage]
  );

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SimulatedBanner />
      <SummaryGrid columns={5}>
        <StatCard label="PAYMENTS LOADED" value={rows.length} hint="Latest 500 payment records" />
        {STATUSES.map((s) => (
          <StatCard
            key={s}
            label={s}
            value={stats.counts[s]}
            hint={stats.counts[s] ? `Payment amounts: ${formatCurrency(stats.sums[s])}` : "No payments"}
          />
        ))}
      </SummaryGrid>

      <PanelCard
        title="Payment Management"
        subtitle="Payment records are loaded from GET /api/payments. Open an order for its full payment and refund details."
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar onRefresh={onRefresh} refreshing={refreshing}>
            <OrderIdSearch value={search} onChange={(v) => { setSearch(v); setPage(0); }} onClear={() => { setSearch(""); setPage(0); }} />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Payment status filter"
            value={filter}
            onChange={(v) => { setFilter(v); setPage(0); }}
            options={[
              { value: "ALL", label: "All", count: rows.length },
              ...STATUSES.map((s) => ({ value: s, label: s, count: stats.counts[s] })),
            ]}
          />
        </Box>

        <LoadingBar show={loading} />
        <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />

        {!error && !loading && visible.length === 0 ? (
          <EmptyState
            title="No payments to show"
            text={rows.length === 0 ? "No simulated payment records have been created yet." : "No payments match the current filters."}
          />
        ) : (
          visible.length > 0 && (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Order</TableCell>
                      <TableCell>Customer</TableCell>
                      <TableCell>Transaction</TableCell>
                      <TableCell>Method</TableCell>
                      <TableCell align="right">Amount</TableCell>
                      <TableCell>Payment status</TableCell>
                      <TableCell>Payment date</TableCell>
                      <TableCell align="right">Details</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedVisible.map((o) => (
                      <TableRow key={o.payment_id} hover>
                        <TableCell>#{o.order_id}</TableCell>
                        <TableCell>
                          <Typography variant="body2" fontWeight={600}>
                            {o.customer_name || "—"}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {o.customer_email || ""}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          {o.transaction_ref || "No transaction"}
                          {o.payment_id != null && (
                            <Typography variant="caption" color="text.secondary" display="block">
                              Payment #{o.payment_id}
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell>{o.payment_method || "—"}</TableCell>
                        <TableCell align="right">
                          {o.amount != null ? formatCurrency(o.amount) : "—"}
                        </TableCell>
                        <TableCell>
                          <StatusChip status={o.status} />
                        </TableCell>
                        <TableCell>{formatDateTime(o.created_at)}</TableCell>
                        <TableCell align="right">
                          <Button size="small" onClick={() => setDetailId(o.order_id)}>
                            View
                          </Button>
                        </TableCell>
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

      {detailId != null && (
        <OrderDetailsDialog
          orderId={detailId}
          token={token}
          allowCancel
          onAuthError={onAuthError}
          onOrderChanged={onOrderChanged}
          onClose={() => setDetailId(null)}
        />
      )}
    </Box>
  );
}
