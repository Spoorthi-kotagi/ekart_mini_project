// Import useMemo to optimize calculated values and useState to manage component state.
import { useMemo, useState } from "react";

// Import Material UI components used to create the exchanges management interface.
import {
  Alert, // Displays success and error messages.
  Box, // Provides flexible layout containers.
  Button, // Creates clickable action buttons.
  Table, // Creates the exchanges data table.
  TableBody, // Contains the table data rows.
  TableCell, // Represents individual table cells.
  TableContainer, // Wraps the table and supports scrolling.
  TableHead, // Contains the table column headings.
  TableRow, // Represents individual table rows.
  Typography, // Displays styled text.
} from "@mui/material";

// Import the exchanges API functions used to retrieve and update exchange requests.
import { exchangesApi } from "../../api";

// Import reusable UI components shared across the E3 management panels.
import {
  EmptyState, // Displays a message when no exchange requests are available.
  ErrorAlert, // Displays API errors and provides a retry option.
  FilterChips, // Provides exchange status filtering options.
  LoadingBar, // Displays a loading indicator.
  OrderIdSearch, // Provides a search field for filtering by order ID.
  PanelCard, // Provides the main card layout.
  PanelToolbar, // Displays toolbar actions such as refresh and search.
  StatCard, // Displays summary statistics.
  StatusChip, // Displays an exchange status label.
  SummaryGrid, // Arranges summary cards in a grid.
  TablePaginationBar, // Provides pagination controls for the table.
} from "./e3Shared";

// Import utility functions for formatting API errors and timestamps,
// and for retrieving remote data.
import {
  apiErrorMessage, // Converts API errors into readable messages.
  formatDateTime, // Formats timestamps into readable date and time values.
  useRemoteData, // Custom hook for fetching and managing remote data.
} from "./e3Utils";

// Define the maximum number of exchange requests displayed on one page.
const PAGE_SIZE = 20;

// Define the ExchangesPanel component.
// token provides authentication for API requests.
// refreshKey triggers data refreshes from the parent component.
// onAuthError handles authentication-related errors.
// onRefresh triggers the parent refresh function.
// onOrderChanged notifies the parent when an order-related action succeeds.
// refreshing indicates whether the parent component is refreshing.
export default function ExchangesPanel({
  token,
  refreshKey,
  onAuthError,
  onRefresh,
  onOrderChanged,
  refreshing
}) {

  // Store the currently selected exchange status filter.
  // ALL means that exchange requests of every status are displayed.
  const [filter, setFilter] = useState("ALL");

  // Store the order ID entered in the search field.
  const [search, setSearch] = useState("");

  // Maintain a reload counter to trigger another API request.
  const [reload, setReload] = useState(0);

  // Store the ID of the exchange currently being processed.
  // null means that no exchange action is currently running.
  const [busyId, setBusyId] = useState(null);

  // Store success notification messages displayed after an exchange action.
  const [notice, setNotice] = useState("");

  // Store error messages generated when an exchange action fails.
  const [actionError, setActionError] = useState("");

  // Store the currently selected pagination page.
  // The initial page is 0, representing the first page.
  const [page, setPage] = useState(0);

  // Fetch exchange requests from the backend using the custom useRemoteData hook.
  // The hook manages the returned data, loading state, and error state.
  const { data, error, loading } = useRemoteData(

    // Define the asynchronous function responsible for retrieving exchange requests.
    async () => {

      // Call the exchange list API using the authentication token.
      const res = await exchangesApi.list(token);

      // Check whether the API response contains an array.
      // Return the exchange records if valid; otherwise, return an empty array.
      return Array.isArray(res.data) ? res.data : [];
    },

    // Create a dependency key using the parent refresh key and local reload counter.
    // Changes to either value trigger a new data retrieval.
    `${refreshKey}|${reload}`,

    // Pass the authentication error handler to the custom data hook.
    onAuthError,

    // Specify the error message displayed if exchange requests cannot be loaded.
    "Could not load exchange requests."
  );

  // Create a memoized array containing the retrieved exchange records.
  // Use an empty array when the API data is unavailable.
  const rows = useMemo(() => data || [], [data]);

  // Calculate the number of exchange requests belonging to each status.
  const counts = useMemo(() => {

    // Initialize the exchange status counters with zero values.
    const res = { PENDING: 0, APPROVED: 0, COMPLETED: 0, REJECTED: 0 };

    // Iterate through every exchange request.
    for (const r of rows) {

      // Increase the pending counter when the request is awaiting approval.
      if (r.status === "PENDING") res.PENDING += 1;

      // Count both APPROVED and ALLOCATED requests under the approved category.
      else if (r.status === "APPROVED" || r.status === "ALLOCATED") res.APPROVED += 1;

      // Increase the completed counter for successfully completed exchanges.
      else if (r.status === "COMPLETED") res.COMPLETED += 1;

      // Increase the rejected counter for rejected exchange requests.
      else if (r.status === "REJECTED") res.REJECTED += 1;
    }

    // Return the calculated exchange status counts.
    return res;

  // Recalculate the status counts whenever the exchange records change.
  }, [rows]);

  // Calculate which exchange requests should be displayed
  // based on the selected status filter and order ID search.
  const visible = useMemo(

    // Filter the exchange request records.
    () =>
      rows.filter((r) => {

        // Handle the combined Approved / Allocated filter.
        if (filter === "APPROVED_GROUP") {

          // Exclude records that are neither APPROVED nor ALLOCATED.
          if (r.status !== "APPROVED" && r.status !== "ALLOCATED") return false;

        // For other filters, check whether the request status matches.
        } else if (filter !== "ALL" && r.status !== filter) {

          // Exclude records that do not match the selected status.
          return false;
        }

        // If a search value exists, compare it with the order ID.
        // If the search value is empty, include the record.
        return !search || String(r.order_id).includes(search);
      }),

    // Recalculate the filtered records when rows, filter, or search changes.
    [rows, filter, search]
  );

  // Calculate a safe pagination page number.
  // This prevents the current page from exceeding the available pages
  // after the user changes the filters or search term.
  const safePage = Math.min(
    page,
    Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1)
  );

  // Extract only the exchange records belonging to the current page.
  const pagedVisible = useMemo(
    () => visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),

    // Recalculate the displayed records when the filtered data or page changes.
    [visible, safePage]
  );

  // Define the asynchronous function used to approve, complete,
  // or reject an exchange request.
  const handleAction = async (row, action) => {

    // Prevent another exchange action from starting while one is already running.
    if (busyId != null) return;

    // Store the exchange ID currently being processed.
    setBusyId(row.exchange_id);

    // Clear any previous action error message.
    setActionError("");

    // Clear any previous success notification.
    setNotice("");

    // Execute the requested exchange operation inside a try block.
    try {

      // Select the correct API operation based on the requested action.
      const res =

        // If the action is approve, send an approval request to the backend.
        action === "approve"
          ? await exchangesApi.approve(token, row.exchange_id)

          // If the action is complete, mark the exchange as completed.
          : action === "complete"
            ? await exchangesApi.complete(token, row.exchange_id)

            // Otherwise, reject the exchange request with the specified reason.
            : await exchangesApi.reject(token, row.exchange_id, {
                reason: "Exchange request rejected by staff"
              });

      // Display the success message returned by the backend.
      // Use a generated message if the backend does not provide one.
      setNotice(res.data?.message || `Exchange #${row.exchange_id} updated.`);

      // Increase the reload counter to retrieve the latest exchange records.
      setReload((n) => n + 1);

      // Notify the parent component that an order-related operation succeeded.
      // Optional chaining prevents an error if the callback is not provided.
      await onOrderChanged?.();

    } catch (err) {

      // Check whether the API request failed because authentication
      // is missing or the user does not have permission.
      if (err.response?.status === 401 || err.response?.status === 403) {

        // Trigger the authentication error handler when available.
        onAuthError?.();
      }

      // Convert the API error into a readable message.
      // Use an action-specific fallback message if necessary.
      setActionError(
        apiErrorMessage(err, `Could not ${action} exchange #${row.exchange_id}.`)
      );

    } finally {

      // Clear the busy exchange ID after the operation finishes,
      // regardless of whether it succeeded or failed.
      setBusyId(null);
    }
  };

  // Return the complete exchanges management interface.
  return (

    // Create the main vertical layout containing summary cards,
    // notifications, filters, and the exchange requests table.
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>

      {/* Display the exchange summary statistics in a five-column grid. */}
      <SummaryGrid columns={5}>

        {/* Display the total number of exchange requests. */}
        <StatCard label="TOTAL EXCHANGES" value={rows.length} />

        {/* Display the number of pending exchange requests. */}
        <StatCard
          label="PENDING"
          value={counts.PENDING}
          hint="Awaiting approval"
        />

        {/* Display approved and allocated exchanges.
            These represent replacement requests scheduled through E2. */}
        <StatCard
          label="ALLOCATED (E2)"
          value={counts.APPROVED}
          hint="Replacement scheduled"
        />

        {/* Display the number of completed exchange requests.
            Use green as the accent color. */}
        <StatCard
          label="COMPLETED"
          value={counts.COMPLETED}
          accent="#15803d"
        />

        {/* Display the number of rejected exchange requests.
            Use red only when at least one request has been rejected. */}
        <StatCard
          label="REJECTED"
          value={counts.REJECTED}
          accent={counts.REJECTED ? "#b91c1c" : undefined}
        />
      </SummaryGrid>

      {/* Display a success notification when an exchange action succeeds.
          Allow the user to close the notification. */}
      {notice && (
        <Alert severity="success" onClose={() => setNotice("")}>
          {notice}
        </Alert>
      )}

      {/* Display an error notification when an exchange action fails.
          Allow the user to close the error message. */}
      {actionError && (
        <Alert severity="error" onClose={() => setActionError("")}>
          {actionError}
        </Alert>
      )}

      {/* Create the main card containing exchange management controls and records. */}
      <PanelCard
        title="Product Exchange Management"

        // Explain that approval validates replacement stock
        // and schedules fulfilment through the E2 warehouse allocator.
        subtitle="Approving an exchange validates replacement stock and schedules fulfilment through the existing E2 warehouse allocator."
      >

        {/* Create a vertical container for search, refresh, and status filters. */}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mb: 1.5 }}>

          {/* Display the refresh action and order ID search field. */}
          <PanelToolbar

            // Refresh the exchange data and notify the parent component.
            onRefresh={() => {
              setReload((n) => n + 1);
              onRefresh?.();
            }}

            // Indicate whether either the parent or local component is refreshing.
            refreshing={refreshing || loading}
          >

            {/* Provide an order ID search field.
                Reset pagination when the search value changes or is cleared. */}
            <OrderIdSearch
              value={search}
              onChange={(v) => {
                setSearch(v);
                setPage(0);
              }}
              onClear={() => {
                setSearch("");
                setPage(0);
              }}
            />
          </PanelToolbar>

          {/* Display the available exchange status filter chips. */}
          <FilterChips

            // Provide an accessible label for the exchange status filter.
            ariaLabel="Exchange status filter"

            // Set the currently selected filter.
            value={filter}

            // Update the filter and reset pagination to the first page.
            onChange={(v) => {
              setFilter(v);
              setPage(0);
            }}

            // Define the available status filter options and their counts.
            options={[
              { value: "ALL", label: "All", count: rows.length }, // Show every exchange request.
              { value: "PENDING", label: "Pending", count: counts.PENDING }, // Show pending requests.
              { value: "APPROVED_GROUP", label: "Approved / Allocated", count: counts.APPROVED }, // Show approved and allocated requests.
              { value: "COMPLETED", label: "Completed", count: counts.COMPLETED }, // Show completed requests.
              { value: "REJECTED", label: "Rejected", count: counts.REJECTED }, // Show rejected requests.
            ]}
          />
        </Box>

        {/* Display the loading indicator while exchange data is being retrieved. */}
        <LoadingBar show={loading} />

        {/* Display API loading errors and allow the user to retry the request.
            Increasing the reload counter triggers another data fetch. */}
        <ErrorAlert
          message={error}
          onRetry={() => setReload((n) => n + 1)}
        />

        {/* Display an empty state when loading has finished,
            no error exists, and no exchange requests match the filters. */}
        {!error && !loading && visible.length === 0 ? (

          // Show a message explaining that no exchange requests are available.
          <EmptyState
            title="No exchange requests"
            text="Customer product exchange requests appear here."
          />

        ) : (

          // Display the exchange records table only when matching records exist.
          visible.length > 0 && (
            <>

              {/* Provide a container for the exchange requests table. */}
              <TableContainer>

                {/* Create a compact table displaying exchange request information. */}
                <Table size="small">

                  {/* Define the column headings for the exchange table. */}
                  <TableHead>
                    <TableRow>
                      <TableCell>Exchange Ref</TableCell> {/* Displays the exchange reference. */}
                      <TableCell>Order / Customer</TableCell> {/* Displays order and customer information. */}
                      <TableCell>Replacement Plan</TableCell> {/* Displays original and replacement products. */}
                      <TableCell>Replacement Order</TableCell> {/* Displays the replacement order information. */}
                      <TableCell>Reason</TableCell> {/* Displays the exchange reason. */}
                      <TableCell>Status</TableCell> {/* Displays the current exchange status. */}
                      <TableCell>Created</TableCell> {/* Displays the exchange creation timestamp. */}
                      <TableCell align="right">Actions</TableCell> {/* Displays available staff actions. */}
                    </TableRow>
                  </TableHead>

                  {/* Populate the table with the exchange records on the current page. */}
                  <TableBody>

                    {/* Iterate through the paginated exchange requests. */}
                    {pagedVisible.map((row) => (

                      // Use exchange_id as the unique React key for each row.
                      <TableRow key={row.exchange_id} hover>

                        {/* Display the exchange ID and reference number. */}
                        <TableCell>
                          #{row.exchange_id}

                          {/* Display the exchange reference below the exchange ID. */}
                          <Typography variant="caption" display="block">
                            {row.exchange_ref}
                          </Typography>
                        </TableCell>

                        {/* Display the original order ID and customer name. */}
                        <TableCell>
                          Order #{row.order_id}

                          {/* Display the customer name below the order ID. */}
                          <Typography variant="caption" display="block">
                            {row.customer_name}
                          </Typography>
                        </TableCell>

                        {/* Display the original product, replacement product,
                            and requested exchange quantity. */}
                        <TableCell>
                          {row.original_product_name} → <strong>{row.replacement_product_name}</strong> (× {row.quantity})
                        </TableCell>

                        {/* Display the replacement order ID and its status.
                            Use ALLOCATED when no replacement order status is provided.
                            Display an em dash when no replacement order exists. */}
                        <TableCell>
                          {row.replacement_order_id
                            ? `#${row.replacement_order_id} (${row.replacement_order_status || "ALLOCATED"})`
                            : "—"}
                        </TableCell>

                        {/* Display the customer's exchange reason.
                            Restrict the cell's maximum width to 200 pixels. */}
                        <TableCell sx={{ maxWidth: 200 }}>
                          {row.reason}
                        </TableCell>

                        {/* Display the current exchange status using the reusable StatusChip. */}
                        <TableCell>
                          <StatusChip status={row.status} />
                        </TableCell>

                        {/* Format and display the exchange request creation date and time. */}
                        <TableCell>
                          {formatDateTime(row.created_at)}
                        </TableCell>

                        {/* Display the available staff actions based on exchange status. */}
                        <TableCell align="right">

                          {/* Show Reject and Approve & Allocate buttons
                              only when the exchange request is pending. */}
                          {row.status === "PENDING" && (
                            <Box sx={{ display: "flex", gap: 0.75, justifyContent: "flex-end" }}>

                              {/* Reject the pending exchange request.
                                  Disable the button while another action is running. */}
                              <Button
                                size="small"
                                color="error"
                                disabled={busyId != null}
                                onClick={() => handleAction(row, "reject")}
                              >
                                Reject
                              </Button>

                              {/* Approve the exchange request and initiate replacement allocation.
                                  The backend handles the exchange approval and E2 allocation workflow. */}
                              <Button
                                size="small"
                                variant="contained"
                                disabled={busyId != null}
                                onClick={() => handleAction(row, "approve")}
                              >
                                Approve &amp; Allocate
                              </Button>
                            </Box>
                          )}

                          {/* Show the Complete Exchange button when the request
                              has been approved or allocated. */}
                          {(row.status === "APPROVED" || row.status === "ALLOCATED") && (

                            // Complete the exchange through the backend API.
                            <Button
                              size="small"
                              color="success"
                              variant="contained"
                              disabled={busyId != null}
                              onClick={() => handleAction(row, "complete")}
                            >
                              Complete Exchange
                            </Button>
                          )}

                          {/* Display an em dash when the exchange is already completed,
                              rejected, or has another status without an available action. */}
                          {!["PENDING", "APPROVED", "ALLOCATED"].includes(row.status) && "—"}

                        </TableCell>
                      </TableRow>
                    ))}

                  </TableBody>
                </Table>
              </TableContainer>

              {/* Display pagination controls for navigating through exchange requests.
                  Pass the current page, total matching records, page size,
                  and page-change handler. */}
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
    </Box>
  );
}
