// Import useMemo to optimize calculated values and useState to manage component state.
import { useMemo, useState } from "react";

// Import the Material UI components used to build the activity logs interface.
import {
  Box, // Provides a flexible layout container.
  Chip, // Displays compact labels such as engine names.
  Table, // Creates the activity logs table.
  TableBody, // Contains the table data rows.
  TableCell, // Represents an individual table cell.
  TableContainer, // Provides a container for the table.
  TableHead, // Contains the table column headings.
  TableRow, // Represents a table row.
  TextField, // Provides the search input field.
} from "@mui/material";

// Import the monitoring API functions used to retrieve activity logs from the backend.
import { monitoringApi } from "../../api";

// Import reusable UI components shared across E3 panels.
import {
  EmptyState, // Displays a message when no records are available.
  ErrorAlert, // Displays an error message when an API request fails.
  FilterChips, // Provides selectable engine filter chips.
  LoadingBar, // Displays a loading indicator.
  PanelCard, // Provides the main card layout for the panel.
  PanelToolbar, // Provides toolbar actions such as refresh.
  TablePaginationBar, // Provides pagination controls for the table.
} from "./e3Shared";

// Import utility functions for formatting dates, determining severity colors,
// and retrieving remote data from the backend.
import {
  formatDateTime, // Formats timestamps into readable date and time values.
  severityColor, // Returns a Material UI color based on log severity.
  useRemoteData, // Custom hook used to fetch and manage remote API data.
} from "./e3Utils";

// Define the maximum number of activity log records displayed on one page.
const PAGE_SIZE = 20;

// Define the ActivityLogsPanel component.
// token is used for API authentication.
// refreshKey triggers data refreshes when the parent component updates.
// onAuthError handles authentication-related errors.
export default function ActivityLogsPanel({ token, refreshKey, onAuthError }) {

  // Store the currently selected engine filter.
  // An empty string means that logs from all engines are displayed.
  const [engine, setEngine] = useState("");

  // Store the text entered by the user in the search field.
  const [text, setText] = useState("");

  // Maintain a reload counter to trigger another API request when refreshed.
  const [reload, setReload] = useState(0);

  // Store the currently selected pagination page.
  // The initial page is 0, representing the first page.
  const [page, setPage] = useState(0);

  // Retrieve activity logs from the backend using the custom useRemoteData hook.
  // The hook manages the returned data, loading state, and error state.
  const { data, error, loading } = useRemoteData(

    // Define the asynchronous function responsible for fetching activity logs.
    async () => {

      // Request the latest 100 activity logs from the monitoring API.
      // The selected engine and authentication token are passed to the API.
      const res = await monitoringApi.logs(token, engine, 100);

      // Check whether the API response contains an array.
      // Return the response data if it is an array; otherwise, return an empty array.
      return Array.isArray(res.data) ? res.data : [];
    },

    // Create a dependency key using the selected engine, parent refresh key,
    // and local reload counter so that data can be refreshed when they change.
    `${engine}|${refreshKey}|${reload}`,

    // Pass the authentication error handler to the custom data hook.
    onAuthError,

    // Specify the error message displayed when activity logs cannot be loaded.
    "Could not load activity logs."
  );

  // Create a memoized array containing the retrieved logs.
  // If data is null or undefined, use an empty array instead.
  const rows = useMemo(() => data || [], [data]);

  // Remove leading and trailing spaces from the search text
  // and convert it to lowercase for case-insensitive searching.
  const needle = text.trim().toLowerCase();

  // Calculate the activity logs that match the search text.
  const visible = useMemo(

    // Execute the filtering operation only when the search text changes
    // or when the original log records are updated.
    () =>
      needle

        // If a search term exists, filter the activity log records.
        ? rows.filter((l) =>

            // Collect the fields that should be checked against the search term.
            [l.action, l.message, l.entity_type, l.entity_id, l.actor_name]

              // Remove null and undefined values before searching.
              .filter((v) => v != null)

              // Convert each available field into a string and lowercase it.
              // Check whether any field contains the entered search term.
              .some((v) => String(v).toLowerCase().includes(needle))
          )

        // If the search field is empty, display all retrieved log records.
        : rows,

    // Recalculate the filtered records when rows or the search term changes.
    [rows, needle]
  );

  // Calculate a safe page number to prevent pagination from exceeding
  // the available number of pages after filtering.
  const safePage = Math.min(
    page,
    Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1)
  );

  // Extract only the records belonging to the currently selected page.
  const pagedVisible = useMemo(
    () => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),

    // Recalculate the displayed page whenever filtered records or page changes.
    [visible, safePage]
  );

  // Return the complete activity logs panel interface.
  return (

    // Display the activity logs inside the reusable panel card component.
    <PanelCard
      title="System Activity Logs"
      subtitle="Latest 100 events across E1, E2 and E3 (GET /api/monitoring/logs)."
    >

      {/* Create a vertical container for the toolbar and engine filters. */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>

        {/* Display the refresh button and search field inside the toolbar. */}
        <PanelToolbar
          // Increase the reload counter to request fresh activity logs.
          onRefresh={() => setReload((n) => n + 1)}

          // Indicate whether the activity logs are currently being loaded.
          refreshing={loading}
        >

          {/* Create the search input field for filtering activity logs. */}
          <TextField
            // Use the compact Material UI input size.
            size="small"

            // Display the search field label.
            label="Search logs"

            // Connect the input value to the component's text state.
            value={text}

            // Update the search text whenever the user types.
            // Reset pagination to the first page after changing the search.
            onChange={(e) => { setText(e.target.value); setPage(0); }}

            // Set the search field width to 100% on small screens
            // and 260 pixels on larger screens.
            sx={{ width: { xs: "100%", sm: 260 } }}
          />
        </PanelToolbar>

        {/* Display selectable chips for filtering logs by engine. */}
        <FilterChips

          // Provide an accessible label for the engine filter.
          ariaLabel="Engine filter"

          // Set the currently selected engine filter.
          value={engine}

          // Update the selected engine and reset pagination to the first page.
          onChange={(v) => { setEngine(v); setPage(0); }}

          // Define the available engine filtering options.
          options={[
            { value: "", label: "All engines" }, // Display logs from all engines.
            { value: "E1", label: "E1" }, // Filter logs belonging to E1.
            { value: "E2", label: "E2" }, // Filter logs belonging to E2.
            { value: "E3", label: "E3" }, // Filter logs belonging to E3.
          ]}
        />
      </Box>

      {/* Display a loading indicator while the API request is running. */}
      <LoadingBar show={loading} />

      {/* Display an error message if the activity logs request fails.
          The retry button triggers another API request. */}
      <ErrorAlert
        message={error}
        onRetry={() => setReload((n) => n + 1)}
      />

      {/* Display the empty state when there is no error, loading is complete,
          and no activity logs match the current filters. */}
      {!error && !loading && visible.length === 0 ? (

        // Show a message indicating that no matching activity records exist.
        <EmptyState
          title="No log entries"
          text="No activity matches the current filters."
        />

      ) : (

        // Display the activity logs table only when matching records exist.
        visible.length > 0 && (
          <>

            {/* Provide a horizontally scrollable container for the table. */}
            <TableContainer>

              {/* Create a compact Material UI table for activity logs. */}
              <Table size="small">

                {/* Define the table column headings. */}
                <TableHead>
                  <TableRow>
                    <TableCell>Engine</TableCell> {/* Displays the engine name. */}
                    <TableCell>Action</TableCell> {/* Displays the recorded action. */}
                    <TableCell>Entity</TableCell> {/* Displays the affected entity. */}
                    <TableCell>Severity</TableCell> {/* Displays the log severity. */}
                    <TableCell>Message</TableCell> {/* Displays the log description. */}
                    <TableCell>Actor</TableCell> {/* Displays the user or system responsible. */}
                    <TableCell>Time</TableCell> {/* Displays the event timestamp. */}
                  </TableRow>
                </TableHead>

                {/* Populate the table with records from the current page. */}
                <TableBody>

                  {/* Iterate through the paginated activity log records. */}
                  {pagedVisible.map((l) => (

                    // Use log_id as the unique React key for each table row.
                    <TableRow key={l.log_id} hover>

                      {/* Display the engine name inside a colored chip.
                          The chip color is determined by the log severity. */}
                      <TableCell>
                        <Chip
                          size="small"
                          label={l.engine}
                          color={severityColor(l.severity)}
                        />
                      </TableCell>

                      {/* Display the action recorded in the activity log. */}
                      <TableCell>{l.action}</TableCell>

                      {/* Display the entity type and its ID when available.
                          If no entity type exists, display an em dash. */}
                      <TableCell>
                        {l.entity_type
                          ? `${l.entity_type}${l.entity_id != null ? ` #${l.entity_id}` : ""}`
                          : "—"}
                      </TableCell>

                      {/* Display the severity level.
                          If severity is unavailable, display an em dash. */}
                      <TableCell>{l.severity || "—"}</TableCell>

                      {/* Display the activity message with a maximum width of 420 pixels. */}
                      <TableCell sx={{ maxWidth: 420 }}>{l.message}</TableCell>

                      {/* Display the name of the person responsible for the action.
                          Use System when the actor name is unavailable. */}
                      <TableCell>{l.actor_name || "System"}</TableCell>

                      {/* Format and display the date and time of the activity. */}
                      <TableCell>{formatDateTime(l.created_at)}</TableCell>

                    </TableRow>
                  ))}

                </TableBody>
              </Table>
            </TableContainer>

            {/* Display pagination controls for navigating through activity logs.
                Pass the current page, total records, page size, and page-change handler. */}
            <TablePaginationBar
              page={safePage}
              totalRows={visible.length}
              pageSize={PAGE_SIZE}
              onPageChange={setPage}
            />

          </>
        )
      )}
    </PanelCard>
  );
}
