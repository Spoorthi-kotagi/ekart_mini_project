import { useMemo, useState } from "react";
import {
  Box,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
} from "@mui/material";
import { monitoringApi } from "../../api";
import { EmptyState, ErrorAlert, FilterChips, LoadingBar, PanelCard, PanelToolbar, TablePaginationBar } from "./e3Shared";
import { formatDateTime, severityColor, useRemoteData } from "./e3Utils";

const PAGE_SIZE = 20;

export default function ActivityLogsPanel({ token, refreshKey, onAuthError }) {
  const [engine, setEngine] = useState("");
  const [text, setText] = useState("");
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState(0);

  const { data, error, loading } = useRemoteData(
    async () => {
      const res = await monitoringApi.logs(token, engine, 100);
      return Array.isArray(res.data) ? res.data : [];
    },
    `${engine}|${refreshKey}|${reload}`,
    onAuthError,
    "Could not load activity logs."
  );

  const rows = useMemo(() => data || [], [data]);
  const needle = text.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle
        ? rows.filter((l) =>
            [l.action, l.message, l.entity_type, l.entity_id, l.actor_name]
              .filter((v) => v != null)
              .some((v) => String(v).toLowerCase().includes(needle))
          )
        : rows,
    [rows, needle]
  );
  const safePage = Math.min(page, Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1));
  const pagedVisible = useMemo(() => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE), [visible, safePage]);

  return (
    <PanelCard title="System Activity Logs" subtitle="Latest 100 events across E1, E2 and E3 (GET /api/monitoring/logs).">
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>
        <PanelToolbar onRefresh={() => setReload((n) => n + 1)} refreshing={loading}>
          <TextField
            size="small"
            label="Search logs"
            value={text}
            onChange={(e) => { setText(e.target.value); setPage(0); }}
            sx={{ width: { xs: "100%", sm: 260 } }}
          />
        </PanelToolbar>
        <FilterChips
          ariaLabel="Engine filter"
          value={engine}
          onChange={(v) => { setEngine(v); setPage(0); }}
          options={[
            { value: "", label: "All engines" },
            { value: "E1", label: "E1" },
            { value: "E2", label: "E2" },
            { value: "E3", label: "E3" },
          ]}
        />
      </Box>

      <LoadingBar show={loading} />
      <ErrorAlert message={error} onRetry={() => setReload((n) => n + 1)} />

      {!error && !loading && visible.length === 0 ? (
        <EmptyState title="No log entries" text="No activity matches the current filters." />
      ) : (
        visible.length > 0 && (
          <>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Engine</TableCell>
                    <TableCell>Action</TableCell>
                    <TableCell>Entity</TableCell>
                    <TableCell>Severity</TableCell>
                    <TableCell>Message</TableCell>
                    <TableCell>Actor</TableCell>
                    <TableCell>Time</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pagedVisible.map((l) => (
                  <TableRow key={l.log_id} hover>
                    <TableCell>
                      <Chip size="small" label={l.engine} color={severityColor(l.severity)} />
                    </TableCell>
                    <TableCell>{l.action}</TableCell>
                    <TableCell>{l.entity_type ? `${l.entity_type}${l.entity_id != null ? ` #${l.entity_id}` : ""}` : "—"}</TableCell>
                    <TableCell>{l.severity || "—"}</TableCell>
                    <TableCell sx={{ maxWidth: 420 }}>{l.message}</TableCell>
                    <TableCell>{l.actor_name || "System"}</TableCell>
                    <TableCell>{formatDateTime(l.created_at)}</TableCell>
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
  );
}
