import { createTheme } from "@mui/material/styles";

export const NAVY = "#0f2454";
export const NAVY_LIGHT = "#1d3b7a";
export const NAVY_DARK = "#091738";

const theme = createTheme({
  palette: {
    mode: "light",
    primary: {
      main: NAVY,
      light: NAVY_LIGHT,
      dark: NAVY_DARK,
      contrastText: "#ffffff",
    },
    secondary: {
      main: "#2563eb",
      contrastText: "#ffffff",
    },
    background: {
      default: "#f4f7fb",
      paper: "#ffffff",
    },
    text: {
      primary: "#0f172a",
      secondary: "#475569",
    },
  },
  shape: {
    borderRadius: 12,
  },
  typography: {
    fontFamily: '"Inter", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    h4: {
      fontWeight: 700,
      letterSpacing: "-0.02em",
    },
    h5: {
      fontWeight: 700,
      letterSpacing: "-0.01em",
    },
    h6: {
      fontWeight: 600,
    },
    button: {
      textTransform: "none",
      fontWeight: 600,
    },
  },
  components: {
    MuiCard: {
      styleOverrides: {
        root: {
          border: "1px solid #e2e8f0",
          boxShadow: "0 4px 20px rgba(15, 36, 84, 0.06)",
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
          paddingInline: 18,
          paddingBlock: 9,
        },
      },
    },
  },
});

export default theme;
