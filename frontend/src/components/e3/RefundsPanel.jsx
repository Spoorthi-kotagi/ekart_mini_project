import { useMemo, useState } from "react";
import { Alert, Box, Button, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from "@mui/material";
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
import { formatCurrency, refundsApi } from "../../api";
import { apiErrorMessage, formatDateTime, useRemoteData } from "./e3Utils";

const PAGE_SIZE = 20;

export default function RefundsPanel({ token, refreshKey, onAuthError, onRefresh, onOrderChanged, refreshing }) {
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const response = await refundsApi.list(token);
      return Array.isArray(response.data) ? response.data : [];
    },
    `${refreshKey}|${reload}`,
    onAuthError,
    "Could not load refund requests."
  );

  const rows = useMemo(() => data || [], [data]);
  const counts = useMemo(() => {
    const res = { PENDING: 0, COMPLETED: 0, FAILED: 0 };
    for (const row of rows) {
      if (res[row.status] !== undefined) res[row.status] += 1;
    }
    return res;
  }, [rows]);

  const visible = useMemo(
    () =>
      rows.filter(
        (row) => (filter === "ALL" || row.status === filter) && (!search || String(row.order_id).includes(search))
      ),
    [rows, filter, search]
  );

  const safePage = Math.min(page, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(
    () => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),
    [visible, safePage]
  );

  const decide = async (row, action) => {
    if (busyId != null) return;
    setBusyId(row.refund_id);
    setActionError("");
    setNotice("");
    try {
      const result =
        action === "process"
          ? await refundsApi.process(token, row.refund_id)
          : await refundsApi.reject(token, row.refund_id, "Refund request rejected by staff");
      setNotice(result.data?.message || (action === "process" ? "Refund processed." : "Refund request rejected."));
      setReload((n) => n + 1);
      await onOrderChanged?.();
    } catch (err) {
      if (err.response?.status === 401 || err.response?.status === 403) onAuthError?.();
      setActionError(apiErrorMessage(err, `Could not ${action} this refund request.`));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SimulatedBanner>
        Refund requests are simulated. Customers submit a request; staff can approve it to cancel the order, restore reserved stock, and mark its payment refunded, or reject it. No real money moves.
      </SimulatedBanner>
      {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
      {actionError && <Alert severity="error" onClose={() => setActionError("")}>{actionError}</Alert>}
      <SummaryGrid columns={4}>
        <StatCard label="TOTAL REFUNDS" value={rows.length} hint="All refund records" />
        <StatCard label="PENDING" value={counts.PENDING} hint="Awaiting staff decision" />
        <StatCard label="COMPLETED" value={counts.COMPLETED} hint="Completed simulated refunds" accent="#15803d" />
        <StatCard label="FAILED / REJECTED" value={counts.FAILED} hint="Not refunded" accent={counts.FAILED ? "#b91c1c" : undefined} />
      </SummaryGrid>
      <PanelCard title="Refund Requests" subtitle="Requests are loaded from GET /api/refunds. Approving one also cancels the order and restores its reserved stock.">
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar onRefresh={() => { setReload((n) => n + 1); onRefresh?.(); }} refreshing={refreshing || loading}>
            <OrderIdSearch value={search} onChange={(v) => { setSearch(v); setPage(0); }} onClear={() => { setSearch(""); setPage(0); }} />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Refund status filter"
            value={filter}
            onChange={(v) => { setFilter(v); setPage(0); }}
            options={[
              { value: "ALL", label: "All", count: rows.length },
              { value: "PENDING", label: "Pending", count: counts.PENDING },
              { value: "COMPLETED", label: "Refunded", count: counts.COMPLETED },
              { value: "FAILED", label: "Rejected / failed", count: counts.FAILED },
            ]}
          />
        </Box>
        <LoadingBar show={loading} />
        <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />
        {!error && !loading && visible.length === 0 ? (
          <EmptyState title="No refund requests" text="A request appears here after a customer submits it from My Orders." />
        ) : (
          visible.length > 0 && (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Request</TableCell>
                      <TableCell>Order / Customer</TableCell>
                      <TableCell>Amount</TableCell>
                      <TableCell>Payment</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Created</TableCell>
                      <TableCell align="right">Decision</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedVisible.map((row) => (
                      <TableRow key={row.refund_id} hover>
                        <TableCell>
                          #{row.refund_id}
                          <Typography variant="caption" display="block">{row.refund_ref || "—"}</Typography>
                        </TableCell>
                        <TableCell>
                          Order #{row.order_id}
                          <Typography variant="caption" display="block">{row.customer_name || `Customer #${row.customer_id}`}</Typography>
                        </TableCell>
                        <TableCell>{formatCurrency(row.amount)}</TableCell>
                        <TableCell><StatusChip status={row.payment_status} variant="outlined" /></TableCell>
                        <TableCell><StatusChip status={row.status} /></TableCell>
                        <TableCell>{formatDateTime(row.created_at)}</TableCell>
                        <TableCell align="right">
                          {row.status === "PENDING" ? (
                            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
                              <Button size="small" color="error" disabled={busyId != null} onClick={() => decide(row, "reject")}>
                                {busyId === row.refund_id ? "Working…" : "Reject"}
                              </Button>
                              <Button size="small" variant="contained" disabled={busyId != null} onClick={() => decide(row, "process")}>
                                {busyId === row.refund_id ? "Working…" : "Approve & refund"}
                              </Button>
                            </Box>
                          ) : (
                            "—"
                          )}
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
    </Box>
  );
}
