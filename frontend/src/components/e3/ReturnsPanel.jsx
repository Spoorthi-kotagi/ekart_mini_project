import { useMemo, useState } from "react";
import { Alert, Box, Button, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from "@mui/material";
import { formatCurrency, returnsApi } from "../../api";
import { EmptyState, ErrorAlert, FilterChips, LoadingBar, OrderIdSearch, PanelCard, PanelToolbar, StatCard, StatusChip, SummaryGrid, TablePaginationBar } from "./e3Shared";
import { apiErrorMessage, formatDateTime, useRemoteData } from "./e3Utils";

const PAGE_SIZE = 20;

export default function ReturnsPanel({ token, refreshKey, onAuthError, onRefresh, onOrderChanged, refreshing }) {
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [page, setPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const res = await returnsApi.list(token);
      return Array.isArray(res.data) ? res.data : [];
    },
    `${refreshKey}|${reload}`,
    onAuthError,
    "Could not load return requests."
  );

  const rows = useMemo(() => data || [], [data]);
  const counts = useMemo(() => {
    const res = { PENDING: 0, APPROVED: 0, COMPLETED: 0, REJECTED: 0 };
    for (const r of rows) {
      if (res[r.status] !== undefined) res[r.status] += 1;
    }
    return res;
  }, [rows]);

  const visible = useMemo(
    () => rows.filter((r) => (filter === "ALL" || r.status === filter) && (!search || String(r.order_id).includes(search))),
    [rows, filter, search]
  );
  const safePage = Math.min(page, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(() => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE), [visible, safePage]);

  const handleAction = async (row, action) => {
    if (busyId != null) return;
    setBusyId(row.return_id);
    setActionError("");
    setNotice("");
    try {
      const res =
        action === "approve"
          ? await returnsApi.approve(token, row.return_id)
          : action === "complete"
            ? await returnsApi.complete(token, row.return_id)
            : await returnsApi.reject(token, row.return_id, { reason: "Return request rejected by staff" });
      setNotice(res.data?.message || `Return #${row.return_id} updated.`);
      setReload((n) => n + 1);
      await onOrderChanged?.();
    } catch (err) {
      if (err.response?.status === 401 || err.response?.status === 403) onAuthError?.();
      setActionError(apiErrorMessage(err, `Could not ${action} return #${row.return_id}.`));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SummaryGrid columns={5}>
        <StatCard label="TOTAL RETURNS" value={rows.length} />
        <StatCard label="PENDING" value={counts.PENDING} hint="Awaiting approval" />
        <StatCard label="APPROVED" value={counts.APPROVED} hint="Awaiting item receipt" />
        <StatCard label="COMPLETED" value={counts.COMPLETED} hint="Stock verified & restored" accent="#15803d" />
        <StatCard label="REJECTED" value={counts.REJECTED} accent={counts.REJECTED ? "#b91c1c" : undefined} />
      </SummaryGrid>

      {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
      {actionError && <Alert severity="error" onClose={() => setActionError("")}>{actionError}</Alert>}

      <PanelCard
        title="Product Return Management"
        subtitle="Inventory is restored only after staff approve the return and confirm physical receipt."
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar onRefresh={() => { setReload((n) => n + 1); onRefresh?.(); }} refreshing={refreshing || loading}>
            <OrderIdSearch value={search} onChange={(v) => { setSearch(v); setPage(0); }} onClear={() => { setSearch(""); setPage(0); }} />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Return status filter"
            value={filter}
            onChange={(v) => { setFilter(v); setPage(0); }}
            options={[
              { value: "ALL", label: "All", count: rows.length },
              { value: "PENDING", label: "Pending", count: counts.PENDING },
              { value: "APPROVED", label: "Approved", count: counts.APPROVED },
              { value: "COMPLETED", label: "Completed", count: counts.COMPLETED },
              { value: "REJECTED", label: "Rejected", count: counts.REJECTED },
            ]}
          />
        </Box>

        <LoadingBar show={loading} />
        <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />

        {!error && !loading && visible.length === 0 ? (
          <EmptyState title="No return requests" text="Customer return requests for delivered orders appear here." />
        ) : (
          visible.length > 0 && (
            <>
              <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Return Ref</TableCell>
                    <TableCell>Order / Customer</TableCell>
                    <TableCell>Product &amp; Qty</TableCell>
                    <TableCell align="right">Refundable</TableCell>
                    <TableCell>Reason</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Created</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pagedVisible.map((row) => (
                    <TableRow key={row.return_id} hover>
                      <TableCell>
                        #{row.return_id}
                        <Typography variant="caption" display="block">{row.return_ref}</Typography>
                      </TableCell>
                      <TableCell>
                        Order #{row.order_id}
                        <Typography variant="caption" display="block">{row.customer_name}</Typography>
                      </TableCell>
                      <TableCell>
                        {row.product_name} × {row.quantity}
                        {row.stock_restored && (
                          <Typography variant="caption" color="success.main" display="block">Stock restored</Typography>
                        )}
                      </TableCell>
                      <TableCell align="right">
                        {Number(row.refund_amount) > 0 ? formatCurrency(row.refund_amount) : "₹0 (COD/Unpaid)"}
                      </TableCell>
                      <TableCell sx={{ maxWidth: 220 }}>{row.reason}</TableCell>
                      <TableCell><StatusChip status={row.status} /></TableCell>
                      <TableCell>{formatDateTime(row.created_at)}</TableCell>
                      <TableCell align="right">
                        {row.status === "PENDING" && (
                          <Box sx={{ display: "flex", gap: 0.75, justifyContent: "flex-end" }}>
                            <Button size="small" color="error" disabled={busyId != null} onClick={() => handleAction(row, "reject")}>
                              Reject
                            </Button>
                            <Button size="small" variant="contained" disabled={busyId != null} onClick={() => handleAction(row, "approve")}>
                              Approve
                            </Button>
                          </Box>
                        )}
                        {row.status === "APPROVED" && (
                          <Box sx={{ display: "flex", gap: 0.75, justifyContent: "flex-end" }}>
                            <Button size="small" color="error" disabled={busyId != null} onClick={() => handleAction(row, "reject")}>
                              Reject
                            </Button>
                            <Button size="small" color="success" variant="contained" disabled={busyId != null} onClick={() => handleAction(row, "complete")}>
                              Confirm Receipt &amp; Complete
                            </Button>
                          </Box>
                        )}
                        {!["PENDING", "APPROVED"].includes(row.status) && "—"}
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
