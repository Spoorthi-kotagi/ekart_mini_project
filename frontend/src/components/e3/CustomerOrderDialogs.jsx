// Import useState to manage the input values inside the dialog components.
import { useState } from "react";

// Import Material UI components used to create order cancellation,
// product return, and product exchange dialogs.
import {
  Alert, // Displays informational, warning, and status messages.
  Button, // Creates clickable action buttons.
  Dialog, // Creates a modal popup dialog.
  DialogActions, // Contains the action buttons at the bottom of a dialog.
  DialogContent, // Contains the main content of a dialog.
  DialogTitle, // Displays the heading of a dialog.
  MenuItem, // Represents an individual option in a dropdown.
  TextField, // Creates text inputs, number inputs, and dropdown fields.
  Typography, // Displays styled text.
} from "@mui/material";

// Import the currency formatting function from the API module.
import { formatCurrency } from "../../api";

// Import the NAVY theme color used for dialog headings and action buttons.
import { NAVY } from "../../theme";

// Define the dialog component used to cancel an existing order.
// order contains the order details.
// busy indicates whether the cancellation operation is in progress.
// onClose closes the dialog.
// onConfirm handles the order cancellation confirmation.
export function CancelOrderDialog({ order, busy, onClose, onConfirm }) {

  // Store the cancellation reason entered by the user.
  // Set a default cancellation reason when the dialog opens.
  const [reason, setReason] = useState("Cancelled by customer from My Orders");

  // If no order is selected, do not render the cancellation dialog.
  if (!order) return null;

  // Check whether the order has already been paid for.
  // This determines which cancellation information is displayed.
  const isPaid = order.payment_status === "PAID";

  // Return the order cancellation dialog interface.
  return (

    // Create a modal dialog.
    // Disable the close handler while a cancellation operation is running.
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>

      {/* Display the dialog heading with the NAVY background and white text. */}
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>
        Cancel Order #{order.order_id}?
      </DialogTitle>

      {/* Display the cancellation information and reason input field. */}
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>

        {/* Show different cancellation information depending on payment status. */}
        <Alert severity={isPaid ? "info" : "warning"}>

          {/* If the order is paid, explain the cancellation and simulated refund process. */}
          {isPaid
            ? `This paid order (${formatCurrency(order.total_price)}) will be cancelled, reserved stock will be restored, and a simulated refund will be issued.`

            // If the order is unpaid or COD, explain that cancellation restores stock
            // without creating a refund because no payment was collected.
            : "This COD/unpaid order will be cancelled and reserved stock will be restored. No refund will be created because no payment was collected."}
        </Alert>

        {/* Provide an input field for entering the cancellation reason. */}
        <TextField

          // Display the cancellation reason field label.
          label="Cancellation reason"

          // Use the compact input field size.
          size="small"

          // Make the input field occupy the available dialog width.
          fullWidth

          // Display the current cancellation reason.
          value={reason}

          // Update the cancellation reason whenever the user types.
          onChange={(e) => setReason(e.target.value)}

          // Disable editing while the cancellation request is processing.
          disabled={busy}
        />
      </DialogContent>

      {/* Display the action buttons at the bottom of the cancellation dialog. */}
      <DialogActions sx={{ px: 3, pb: 2 }}>

        {/* Close the dialog without cancelling the order.
            Disable the button while an operation is running. */}
        <Button onClick={onClose} disabled={busy}>
          Keep Order
        </Button>

        {/* Confirm the cancellation and send the order ID and reason
            to the parent component through the onConfirm callback. */}
        <Button
          color="error"
          variant="contained"
          disabled={busy}
          onClick={() => onConfirm(order.order_id, reason)}
        >

          {/* Display a loading message while cancellation is processing.
              Otherwise, display the normal confirmation button text. */}
          {busy ? "Cancelling…" : "Confirm Cancel"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// Define the dialog component used to request a product return.
// order contains the order details.
// busy indicates whether the return request is processing.
// onClose closes the dialog.
// onSubmit submits the return request.
export function ReturnProductDialog({ order, busy, onClose, onSubmit }) {

  // Retrieve the products belonging to the order.
  // If the order has no items array, use an empty array.
  const items = order?.items || [];

  // Initialize the selected product ID using the first ordered item.
  // If no items array is available, use the order-level product ID.
  // Use an empty string when neither value is available.
  const [productId, setProductId] = useState(items[0]?.product_id || order?.product_id || "");

  // Find the selected product by comparing product IDs as numbers.
  // If no matching product is found, use the first ordered item.
  const selected = items.find((i) => Number(i.product_id) === Number(productId)) || items[0];

  // Determine the maximum quantity that can be returned.
  // Prefer the selected item's quantity, then the order quantity,
  // and finally use 1 as the default quantity.
  const maxQty = Number(selected?.quantity || order?.quantity || 1);

  // Initialize the return quantity using the maximum available quantity.
  const [quantity, setQuantity] = useState(maxQty);

  // Store the reason provided by the customer for returning the product.
  // Initially, the return reason is empty.
  const [reason, setReason] = useState("");

  // If no order is selected, do not display the return dialog.
  if (!order) return null;

  // Return the product return request dialog interface.
  return (

    // Create the modal return dialog.
    // Prevent closing through the dialog handler while processing.
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>

      {/* Display the return dialog title with the order ID. */}
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>
        Return Product — Order #{order.order_id}
      </DialogTitle>

      {/* Display the return instructions and input fields. */}
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>

        {/* Inform the customer that inventory is restored only after
            staff approve the request and verify receipt of the product. */}
        <Typography variant="body2" color="text.secondary">
          Inventory is restored only after staff approve and verify receipt of the returned product.
        </Typography>

        {/* Display the product selection dropdown only when the order
            contains more than one product. */}
        {items.length > 1 && (

          // Create a dropdown for selecting the product to return.
          <TextField
            select
            label="Product to return"
            size="small"
            fullWidth

            // Set the currently selected product ID.
            value={productId}

            // Update the selected product whenever the dropdown changes.
            onChange={(e) => {

              // Convert the selected product ID into a number.
              const pid = Number(e.target.value);

              // Update the selected product ID in component state.
              setProductId(pid);

              // Find the selected product from the order items.
              const next = items.find((i) => Number(i.product_id) === pid);

              // If the selected product exists, update the return quantity
              // to match the quantity originally ordered.
              if (next) setQuantity(Number(next.quantity));
            }}
          >

            {/* Generate one dropdown option for every ordered product. */}
            {items.map((it) => (

              // Use the product ID as the unique React key.
              <MenuItem key={it.product_id} value={it.product_id}>

                {/* Display the product name and its originally ordered quantity. */}
                {it.product_name} (Ordered: {it.quantity})
              </MenuItem>
            ))}
          </TextField>
        )}

        {/* Provide a number input for specifying the return quantity. */}
        <TextField

          // Display the maximum permitted return quantity in the label.
          label={`Quantity (max ${maxQty})`}

          // Configure the input as a numeric field.
          type="number"

          size="small"
          fullWidth

          // Restrict the input range between 1 and the maximum return quantity.
          slotProps={{ htmlInput: { min: 1, max: maxQty } }}

          // Display the currently selected return quantity.
          value={quantity}

          // Update the return quantity when the user changes the input.
          onChange={(e) =>

            // Ensure the quantity is never below 1 or above maxQty.
            // Convert the input into a number and use 1 if it is invalid or empty.
            setQuantity(Math.min(maxQty, Math.max(1, Number(e.target.value) || 1)))
          }
        />

        {/* Provide a multiline text field for entering the return reason. */}
        <TextField
          label="Return reason"
          size="small"
          fullWidth

          // Mark the return reason as a required field.
          required

          // Allow the customer to enter multiple lines of text.
          multiline
          rows={2}

          // Display an example of an acceptable return reason.
          placeholder="e.g., Damaged on arrival, wrong size, no longer needed"

          // Connect the field to the reason state.
          value={reason}

          // Update the return reason whenever the customer types.
          onChange={(e) => setReason(e.target.value)}
        />
      </DialogContent>

      {/* Display the return dialog action buttons. */}
      <DialogActions sx={{ px: 3, pb: 2 }}>

        {/* Close the dialog without submitting the return request. */}
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>

        {/* Submit the return request when the customer confirms. */}
        <Button
          variant="contained"

          // Disable submission while processing or when the return reason is empty.
          disabled={busy || !reason.trim()}

          // Apply the NAVY theme color to the submit button.
          sx={{ bgcolor: NAVY }}

          // Pass the order ID and return details to the parent component.
          onClick={() => onSubmit(order.order_id, { product_id: Number(productId), quantity: Number(quantity), reason })}
        >

          {/* Display the processing message while submitting the request.
              Otherwise, display the normal submit button label. */}
          {busy ? "Submitting…" : "Submit Return"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// Define the dialog component used to exchange an ordered product
// for another product.
// order contains the original order details.
// products contains the available product records.
// busy indicates whether the exchange request is processing.
// onClose closes the dialog.
// onSubmit submits the exchange request.
export function ExchangeProductDialog({ order, products, busy, onClose, onSubmit }) {

  // Retrieve the products belonging to the original order.
  // Use an empty array when no items array is available.
  const items = order?.items || [];

  // Filter the product list to include only products with stock greater than zero.
  const activeProducts = products.filter((p) => Number(p.stock_quantity) > 0);

  // Use products with available stock when possible.
  // If no products have stock, fall back to the complete products list.
  const selectableProducts = activeProducts.length ? activeProducts : products;

  // Determine the initial original product ID using the first order item.
  // If there are no items, use the order-level product ID.
  const initialOrigPid = items[0]?.product_id || order?.product_id || "";

  // Check whether the original product is present in the selectable products list.
  // If it exists, use it as the initial replacement product.
  // Otherwise, select the first available product or fall back to the original ID.
  const initialRepPid = selectableProducts.some((p) => Number(p.product_id) === Number(initialOrigPid))
    ? initialOrigPid
    : (selectableProducts[0]?.product_id ?? initialOrigPid);

  // Store the product ID of the originally ordered product.
  const [originalProductId, setOriginalProductId] = useState(initialOrigPid);

  // Find the selected original product in the order items.
  // If no matching product is found, use the first order item.
  const selected = items.find((i) => Number(i.product_id) === Number(originalProductId)) || items[0];

  // Determine the maximum quantity that can be exchanged.
  // Prefer the selected item's quantity, then the order quantity,
  // and finally use 1 as the default.
  const maxQty = Number(selected?.quantity || order?.quantity || 1);

  // Initialize the exchange quantity using the maximum available quantity.
  const [quantity, setQuantity] = useState(maxQty);

  // Store the ID of the product selected as the replacement.
  // Initialize it using the previously determined replacement product ID.
  const [replacementProductId, setReplacementProductId] = useState(initialRepPid);

  // Store the reason provided by the customer for requesting an exchange.
  const [reason, setReason] = useState("");

  // If no order is selected, do not display the exchange dialog.
  if (!order) return null;

  // Return the product exchange dialog interface.
  return (

    // Create the modal exchange dialog.
    // Prevent closing through the dialog handler while processing.
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>

      {/* Display the exchange dialog heading with the order ID. */}
      <DialogTitle sx={{ bgcolor: NAVY, color: "#ffffff" }}>
        Exchange Product — Order #{order.order_id}
      </DialogTitle>

      {/* Display the exchange information and selection fields. */}
      <DialogContent sx={{ pt: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>

        {/* Explain that the exchange uses E2 warehouse replacement scheduling
            instead of processing a refund. */}
        <Alert severity="info">
          Choosing an exchange schedules a replacement through E2 warehouses instead of issuing a refund.
        </Alert>

        {/* Display the original product dropdown only when the order
            contains more than one product. */}
        {items.length > 1 && (

          // Create a dropdown for selecting the originally ordered product.
          <TextField
            select
            label="Original product"
            size="small"
            fullWidth

            // Display the currently selected original product ID.
            value={originalProductId}

            // Update the original product selection when the dropdown changes.
            onChange={(e) => {

              // Convert the selected product ID into a number.
              const pid = Number(e.target.value);

              // Update the original product ID.
              setOriginalProductId(pid);

              // Set the replacement product ID to the newly selected original product.
              setReplacementProductId(pid);

              // Find the selected product in the original order items.
              const next = items.find((i) => Number(i.product_id) === pid);

              // If the selected product exists, update the exchange quantity
              // to match the quantity originally ordered.
              if (next) setQuantity(Number(next.quantity));
            }}
          >

            {/* Generate a dropdown option for every product in the order. */}
            {items.map((it) => (

              // Use the product ID as the unique React key.
              <MenuItem key={it.product_id} value={it.product_id}>

                {/* Display the original product name and ordered quantity. */}
                {it.product_name} (Ordered: {it.quantity})
              </MenuItem>
            ))}
          </TextField>
        )}

        {/* Provide a dropdown for selecting the replacement product. */}
        <TextField
          select
          label="Replacement product"
          size="small"
          fullWidth

          // Display the currently selected replacement product ID.
          value={replacementProductId}

          // Update the replacement product ID when the selection changes.
          onChange={(e) => setReplacementProductId(Number(e.target.value))}
        >

          {/* Generate dropdown options from the selectable products list. */}
          {selectableProducts.map((p) => (

            // Use the product ID as the unique React key.
            <MenuItem key={p.product_id} value={p.product_id}>

              {/* Display the replacement product name and available stock quantity. */}
              {p.product_name} (In stock: {p.stock_quantity})
            </MenuItem>
          ))}
        </TextField>

        {/* Provide a numeric field for specifying the exchange quantity. */}
        <TextField

          // Display the maximum permitted exchange quantity in the label.
          label={`Quantity (max ${maxQty})`}

          // Configure the input as a numeric field.
          type="number"
          size="small"
          fullWidth

          // Restrict the quantity between 1 and maxQty.
          slotProps={{ htmlInput: { min: 1, max: maxQty } }}

          // Display the currently selected exchange quantity.
          value={quantity}

          // Update the exchange quantity whenever the input changes.
          onChange={(e) =>

            // Ensure the quantity stays within the allowed range.
            // Use 1 if the entered value is invalid or empty.
            setQuantity(Math.min(maxQty, Math.max(1, Number(e.target.value) || 1)))
          }
        />

        {/* Provide a multiline text field for entering the exchange reason. */}
        <TextField
          label="Exchange reason"
          size="small"
          fullWidth

          // Mark the exchange reason as a required field.
          required

          // Allow multiple lines for the reason.
          multiline
          rows={2}

          // Provide an example exchange reason.
          placeholder="e.g., Defective unit, prefer another item"

          // Connect the field to the reason state.
          value={reason}

          // Update the exchange reason whenever the customer types.
          onChange={(e) => setReason(e.target.value)}
        />
      </DialogContent>

      {/* Display the action buttons at the bottom of the exchange dialog. */}
      <DialogActions sx={{ px: 3, pb: 2 }}>

        {/* Close the exchange dialog without submitting the request. */}
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>

        {/* Submit the exchange request to the parent component. */}
        <Button
          variant="contained"

          // Disable submission while processing, when the reason is empty,
          // or when no replacement product is selected.
          disabled={busy || !reason.trim() || !replacementProductId}

          // Apply the NAVY theme color to the submit button.
          sx={{ bgcolor: NAVY }}

          // Send the order ID and exchange information to the parent component.
          onClick={() =>
            onSubmit(order.order_id, {

              // Send the ID of the originally ordered product as a number.
              product_id: Number(originalProductId),

              // Send the ID of the selected replacement product as a number.
              replacement_product_id: Number(replacementProductId),

              // Send the requested exchange quantity as a number.
              quantity: Number(quantity),

              // Send the customer's exchange reason.
              reason,
            })
          }
        >

          {/* Display the processing message while the exchange is being submitted.
              Otherwise, display the normal exchange submission label. */}
          {busy ? "Submitting…" : "Submit Exchange"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
