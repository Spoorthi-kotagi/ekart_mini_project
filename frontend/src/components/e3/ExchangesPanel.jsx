import { useMemo, useState } from "react";
import { Alert, Box, Button, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from "@mui/material";
import { exchangesApi } from "../../api";
import { EmptyState, ErrorAlert, FilterChips, LoadingBar, OrderIdSearch, PanelCard, PanelToolbar, StatCard, StatusChip, SummaryGrid, TablePaginationBar } from "./e3Shared";
import { apiErrorMessage, formatDateTime, useRemoteData } from "./e3Utils";

const PAGE_SIZE = 20;

export default function ExchangesPanel({ token, refreshKey, onAuthError, onRefresh, onOrderChanged, refreshing }) {
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [page, setPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const res = await exchangesApi.list(token);
      return Array.isArray(res.data) ? res.data : [];
    },
    `${refreshKey}|${reload}`,
    onAuthError,
    "Could not load exchange requests."
  );

  const rows = useMemo(() => data || [], [data]);
  const counts = useMemo(() => {
    const res = { PENDING: 0, APPROVED: 0, COMPLETED: 0, REJECTED: 0 };
    for (const r of rows) {
      if (r.status === "PENDING") res.PENDING += 1;
      else if (r.status === "APPROVED" || r.status === "ALLOCATED") res.APPROVED += 1;
      else if (r.status === "COMPLETED") res.COMPLETED += 1;
      else if (r.status === "REJECTED") res.REJECTED += 1;
    }
    return res;
  }, [rows]);

  const visible = useMemo(
    () =>
      rows.filter((r) => {
        if (filter === "APPROVED_GROUP") {
          if (r.status !== "APPROVED" && r.status !== "ALLOCATED") return false;
        } else if (filter !== "ALL" && r.status !== filter) {
          return false;
        }
        return !search || String(r.order_id).includes(search);
      }),
    [rows, filter, search]
  );

  const safePage = Math.min(page, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(() => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE), [visible, safePage]);

  const handleAction = async (row, action) => {
    if (busyId != null) return;
    setBusyId(row.exchange_id);
    setActionError("");
    setNotice("");
    try {
      const res =
        action === "approve"
          ? await exchangesApi.approve(token, row.exchange_id)
          : action === "complete"
            ? await exchangesApi.complete(token, row.exchange_id)
            : await exchangesApi.reject(token, row.exchange_id, { reason: "Exchange request rejected by staff" });
      setNotice(res.data?.message || `Exchange #${row.exchange_id} updated.`);
      setReload((n) => n + 1);
      await onOrderChanged?.();
    } catch (err) {
      if (err.response?.status === 401 || err.response?.status === 403) onAuthError?.();
      setActionError(apiErrorMessage(err, `Could not ${action} exchange #${row.exchange_id}.`));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SummaryGrid columns={5}>
        <StatCard label="TOTAL EXCHANGES" value={rows.length} />
        <StatCard label="PENDING" value={counts.PENDING} hint="Awaiting approval" />
        <StatCard label="ALLOCATED (E2)" value={counts.APPROVED} hint="Replacement scheduled" />
        <StatCard label="COMPLETED" value={counts.COMPLETED} accent="#15803d" />
        <StatCard label="REJECTED" value={counts.REJECTED} accent={counts.REJECTED ? "#b91c1c" : undefined} />
      </SummaryGrid>

      {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
      {actionError && <Alert severity="error" onClose={() => setActionError("")}>{actionError}</Alert>}

      <PanelCard
        title="Product Exchange Management"
        subtitle="Approving an exchange validates replacement stock and schedules fulfilment through the existing E2 warehouse allocator."
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar onRefresh={() => { setReload((n) => n + 1); onRefresh?.(); }} refreshing={refreshing || loading}>
            <OrderIdSearch value={search} onChange={(v) => { setSearch(v); setPage(0); }} onClear={() => { setSearch(""); setPage(0); }} />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Exchange status filter"
            value={filter}
            onChange={(v) => { setFilter(v); setPage(0); }}
            options={[
              { value: "ALL", label: "All", count: rows.length },
              { value: "PENDING", label: "Pending", count: counts.PENDING },
              { value: "APPROVED_GROUP", label: "Approved / Allocated", count: counts.APPROVED },
              { value: "COMPLETED", label: "Completed", count: counts.COMPLETED },
              { value: "REJECTED", label: "Rejected", count: counts.REJECTED },
            ]}
          />
        </Box>

        <LoadingBar show={loading} />
        <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />

        {!error && !loading && visible.length === 0 ? (
          <EmptyState title="No exchange requests" text="Customer product exchange requests appear here." />
        ) : (
          visible.length > 0 && (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Exchange Ref</TableCell>
                      <TableCell>Order / Customer</TableCell>
                      <TableCell>Replacement Plan</TableCell>
                      <TableCell>Replacement Order</TableCell>
                      <TableCell>Reason</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Created</TableCell>
                      <TableCell align="right">Actions</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedVisible.map((row) => (
                    <TableRow key={row.exchange_id} hover>
                      <TableCell>
                        #{row.exchange_id}
                        <Typography variant="caption" display="block">{row.exchange_ref}</Typography>
                      </TableCell>
                      <TableCell>
                        Order #{row.order_id}
                        <Typography variant="caption" display="block">{row.customer_name}</Typography>
                      </TableCell>
                      <TableCell>
                        {row.original_product_name} → <strong>{row.replacement_product_name}</strong> (× {row.quantity})
                      </TableCell>
                      <TableCell>
                        {row.replacement_order_id ? `#${row.replacement_order_id} (${row.replacement_order_status || "ALLOCATED"})` : "—"}
                      </TableCell>
                      <TableCell sx={{ maxWidth: 200 }}>{row.reason}</TableCell>
                      <TableCell><StatusChip status={row.status} /></TableCell>
                      <TableCell>{formatDateTime(row.created_at)}</TableCell>
                      <TableCell align="right">
                        {row.status === "PENDING" && (
                          <Box sx={{ display: "flex", gap: 0.75, justifyContent: "flex-end" }}>
                            <Button size="small" color="error" disabled={busyId != null} onClick={() => handleAction(row, "reject")}>
                              Reject
                            </Button>
                            <Button size="small" variant="contained" disabled={busyId != null} onClick={() => handleAction(row, "approve")}>
                              Approve &amp; Allocate
                            </Button>
                          </Box>
                        )}
                        {(row.status === "APPROVED" || row.status === "ALLOCATED") && (
                          <Button size="small" color="success" variant="contained" disabled={busyId != null} onClick={() => handleAction(row, "complete")}>
                            Complete Exchange
                          </Button>
                        )}
                        {!["PENDING", "APPROVED", "ALLOCATED"].includes(row.status) && "—"}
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
