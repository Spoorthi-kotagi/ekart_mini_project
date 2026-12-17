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
import { formatCurrency, inventoryApi, paymentsApi } from "../../api";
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

// inventory_transactions.tx_type CHECK values
const TX_TYPES = ["RESERVE", "DEDUCT", "RELEASE", "RESTORE", "RESTOCK", "ADJUSTMENT", "RETURN_RESTORE"];
const LIMIT = 200;
const PAGE_SIZE = 20;

export default function TransactionsPanel({ token, refreshKey, onAuthError }) {
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [draftOrderId, setDraftOrderId] = useState("");
  const [orderId, setOrderId] = useState("");
  const [reload, setReload] = useState(0);
  const [txPage, setTxPage] = useState(0);
  const [payPage, setPayPage] = useState(0);
  const [refPage, setRefPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const params = { limit: LIMIT };
      if (orderId) params.orderId = orderId;
      const res = await inventoryApi.transactions(token, params);
      return Array.isArray(res.data) ? res.data : [];
    },
    `${orderId}|${refreshKey}|${reload}`,
    onAuthError,
    "Could not load inventory transactions."
  );

  const { data: paymentData, error: paymentError, loading: paymentsLoading } = useRemoteData(
    async () => {
      const params = { limit: 500 };
      if (orderId) params.orderId = orderId;
      const res = await paymentsApi.list(token, params);
      return Array.isArray(res.data) ? res.data : [];
    },
    `${orderId}|${refreshKey}|${reload}`,
    onAuthError,
    "Could not load payment transactions."
  );

  const rows = useMemo(() => data || [], [data]);
  const paymentRows = useMemo(() => paymentData || [], [paymentData]);
  const refundRows = useMemo(
    () => paymentRows.filter((payment) => payment.refund_id != null),
    [paymentRows]
  );

  const txStats = useMemo(() => {
    const counts = {};
    for (const t of TX_TYPES) counts[t] = 0;
    let added = 0;
    let removed = 0;
    let orderLinked = 0;
    for (const r of rows) {
      if (counts[r.tx_type] !== undefined) counts[r.tx_type] += 1;
      const ch = Number(r.quantity_change) || 0;
      if (ch > 0) added += ch;
      else if (ch < 0) removed += Math.abs(ch);
      if (r.order_id != null) orderLinked += 1;
    }
    return { counts, added, removed, orderLinked };
  }, [rows]);

  const visible = useMemo(
    () => (typeFilter === "ALL" ? rows : rows.filter((r) => r.tx_type === typeFilter)),
    [rows, typeFilter]
  );
  const safeTxPage = Math.min(txPage, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(
    () => visible.slice(safeTxPage * PAGE_SIZE, (safeTxPage + 1) * PAGE_SIZE),
    [visible, safeTxPage]
  );

  const safePayPage = Math.min(payPage, Math.max(0, Math.ceil(paymentRows.length / PAGE_SIZE) - 1));
  const pagedPayments = useMemo(
    () => paymentRows.slice(safePayPage * PAGE_SIZE, (safePayPage + 1) * PAGE_SIZE),
    [paymentRows, safePayPage]
  );

  const safeRefPage = Math.min(refPage, Math.max(0, Math.ceil(refundRows.length / PAGE_SIZE) - 1));
  const pagedRefunds = useMemo(
    () => refundRows.slice(safeRefPage * PAGE_SIZE, (safeRefPage + 1) * PAGE_SIZE),
    [refundRows, safeRefPage]
  );

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <PanelCard
        title="Payment Transaction History"
        subtitle="Actual payment and refund records from the backend payment tables. Failed and pending statuses are included when present."
      >
        <LoadingBar show={paymentsLoading} />
        <ErrorAlert message={paymentError} onRetry={() => setReload((n) => n + 1)} />
        {!paymentError && !paymentsLoading && paymentRows.length === 0 ? (
          <EmptyState title="No payment transactions to show" text="Payments are recorded with order placement." />
        ) : (
          paymentRows.length > 0 && (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Order</TableCell>
                      <TableCell>Transaction ID</TableCell>
                      <TableCell>Reference</TableCell>
                      <TableCell align="right">Amount</TableCell>
                      <TableCell>Method</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Date</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedPayments.map((payment) => (
                      <TableRow key={payment.payment_id} hover>
                        <TableCell>#{payment.order_id}</TableCell>
                        <TableCell>#{payment.payment_id}</TableCell>
                        <TableCell>{payment.transaction_ref}</TableCell>
                        <TableCell align="right">
                          {payment.amount != null ? formatCurrency(payment.amount) : "—"}
                        </TableCell>
                        <TableCell>{payment.payment_method || "—"}</TableCell>
                        <TableCell><StatusChip status={payment.status} /></TableCell>
                        <TableCell>{formatDateTime(payment.created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <TablePaginationBar page={safePayPage} totalRows={paymentRows.length} pageSize={PAGE_SIZE} onPageChange={setPayPage} />
            </>
          )
        )}
      </PanelCard>

      <PanelCard
        title="Refund Transaction History"
        subtitle="Refunds recorded by E3 for eligible paid orders. Refund rows come directly from the backend refund table."
      >
        {!paymentError && !paymentsLoading && refundRows.length === 0 ? (
          <EmptyState
            title="No refund transactions to show"
            text="E3 records a simulated refund when an eligible paid order is cancelled."
          />
        ) : (
          refundRows.length > 0 && (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Refund ID</TableCell>
                      <TableCell>Order</TableCell>
                      <TableCell>Refund reference</TableCell>
                      <TableCell align="right">Amount</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Date</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {pagedRefunds.map((refund) => (
                      <TableRow key={refund.refund_id} hover>
                        <TableCell>#{refund.refund_id}</TableCell>
                        <TableCell>#{refund.order_id}</TableCell>
                        <TableCell>{refund.refund_ref || "No reference"}</TableCell>
                        <TableCell align="right">
                          {refund.refund_amount != null ? formatCurrency(refund.refund_amount) : "—"}
                        </TableCell>
                        <TableCell><StatusChip status={refund.refund_status} /></TableCell>
                        <TableCell>{formatDateTime(refund.refund_created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <TablePaginationBar page={safeRefPage} totalRows={refundRows.length} pageSize={PAGE_SIZE} onPageChange={setRefPage} />
            </>
          )
        )}
      </PanelCard>

      <SummaryGrid>
        <StatCard label="TRANSACTIONS LOADED" value={rows.length} hint={`Latest ${LIMIT} max`} />
        <StatCard label="UNITS ADDED" value={`+${txStats.added}`} hint="Positive stock changes" accent="#15803d" />
        <StatCard label="UNITS REMOVED" value={`−${txStats.removed}`} hint="Negative stock changes" accent="#b91c1c" />
        <StatCard label="ORDER-LINKED" value={txStats.orderLinked} hint={`${rows.length - txStats.orderLinked} manual / system`} />
      </SummaryGrid>

      <PanelCard
        title="Inventory Transaction History"
        subtitle={
          orderId
            ? `Showing transactions for order #${orderId}.`
            : "Stock movements recorded by E3 (GET /api/inventory/transactions)."
        }
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
          <PanelToolbar onRefresh={() => setReload((n) => n + 1)} refreshing={loading}>
            <OrderIdSearch
              value={draftOrderId}
              onChange={setDraftOrderId}
              appliedValue={orderId}
              onSubmit={() => { setOrderId(draftOrderId); setTxPage(0); setPayPage(0); setRefPage(0); }}
              onClear={() => {
                setDraftOrderId("");
                setOrderId("");
                setTxPage(0);
                setPayPage(0);
                setRefPage(0);
              }}
            />
          </PanelToolbar>
          <FilterChips
            ariaLabel="Transaction type filter"
            value={typeFilter}
            onChange={(v) => { setTypeFilter(v); setTxPage(0); }}
            options={[
              { value: "ALL", label: "All types", count: rows.length },
              ...TX_TYPES.map((t) => ({ value: t, label: t, count: txStats.counts[t] })),
            ]}
          />
        </Box>

        <LoadingBar show={loading} />
        <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />

        {!error && !loading && visible.length === 0 ? (
          <EmptyState
            title="No transactions to show"
            text={
              rows.length === 0
                ? orderId
                  ? `No inventory transactions are linked to order #${orderId}.`
                  : "Transactions are recorded when orders are placed, cancelled or stock is adjusted."
                : "No transactions match the selected type."
            }
          />
        ) : (
          visible.length > 0 && (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Tx ID</TableCell>
                    <TableCell>Order</TableCell>
                    <TableCell>Product</TableCell>
                    <TableCell>Warehouse</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell align="right">Change</TableCell>
                    <TableCell>Stock</TableCell>
                    <TableCell>Reference / note</TableCell>
                    <TableCell>Timestamp</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pagedVisible.map((tx) => {
                    const change = Number(tx.quantity_change);
                    return (
                      <TableRow key={tx.tx_id} hover>
                        <TableCell>#{tx.tx_id}</TableCell>
                        <TableCell>{tx.order_id != null ? `#${tx.order_id}` : "—"}</TableCell>
                        <TableCell>
                          <Typography variant="body2" fontWeight={600}>
                            {tx.product_name || `Product #${tx.product_id}`}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            ID {tx.product_id}
                          </Typography>
                        </TableCell>
                        <TableCell>{tx.warehouse_name || "Central"}</TableCell>
                        <TableCell>
                          <StatusChip status={tx.tx_type} variant="outlined" />
                        </TableCell>
                        <TableCell
                          align="right"
                          sx={{ fontWeight: 700, color: change > 0 ? "#15803d" : change < 0 ? "#b91c1c" : "inherit" }}
                        >
                          {change > 0 ? `+${change}` : change}
                        </TableCell>
                        <TableCell sx={{ whiteSpace: "nowrap" }}>
                          {tx.previous_stock} → {tx.new_stock}
                        </TableCell>
                        <TableCell sx={{ maxWidth: 320 }}>{tx.note || "—"}</TableCell>
                        <TableCell>{formatDateTime(tx.created_at)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )
        )}
        <TablePaginationBar page={safeTxPage} totalRows={visible.length} pageSize={PAGE_SIZE} onPageChange={setTxPage} />
      </PanelCard>
    </Box>
  );
}
