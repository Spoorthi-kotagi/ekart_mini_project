import { useState } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  TextField,
  Button,
  Alert,
  InputAdornment,
  IconButton,
  Divider,
  CircularProgress,
} from "@mui/material";
import ShoppingBagIcon from "@mui/icons-material/ShoppingBag";
import EmailOutlinedIcon from "@mui/icons-material/EmailOutlined";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import LoginIcon from "@mui/icons-material/Login";
import PersonAddAltIcon from "@mui/icons-material/PersonAddAlt";
import { authApi, getApiErrorMessage } from "../api";
import { NAVY } from "../theme";

export default function LoginPage({ notice, onClearNotice, onLoginSuccess, onGoRegister }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notRegistered, setNotRegistered] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setNotRegistered(false);
    if (onClearNotice) onClearNotice();

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError("Please enter your registered email address and password.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await authApi.login({ email: trimmedEmail, password });
      onLoginSuccess(res.data);
    } catch (err) {
      const msg = getApiErrorMessage(err, "Unable to log in. Please try again.");
      const code = err.response?.data?.code;
      setError(msg);
      if (code === "NOT_REGISTERED" || msg.toLowerCase().includes("not registered")) {
        setNotRegistered(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: `linear-gradient(135deg, ${NAVY} 0%, #1e3a8a 55%, #f4f7fb 55%, #f4f7fb 100%)`,
        p: { xs: 2, sm: 3 },
      }}
    >
      <Card
        sx={{
          width: "100%",
          maxWidth: 460,
          borderRadius: 4,
          boxShadow: "0 20px 50px rgba(15, 36, 84, 0.22)",
          overflow: "hidden",
        }}
      >
        <Box sx={{ bgcolor: NAVY, color: "#fff", px: 4, py: 3.5, textAlign: "center" }}>
          <Box sx={{ display: "inline-flex", alignItems: "center", gap: 1.2, mb: 1 }}>
            <ShoppingBagIcon sx={{ fontSize: 36, color: "#93c5fd" }} />
            <Typography variant="h4" sx={{ fontWeight: 800, color: "#fff" }}>
              eCart
            </Typography>
          </Box>
          <Typography variant="body2" sx={{ color: "#cbd5e1" }}>
            Smart Customer Shopping &amp; Multi-Warehouse Delivery
          </Typography>
        </Box>

        <CardContent sx={{ p: { xs: 3, sm: 4 } }}>
          <Typography variant="h5" sx={{ color: NAVY, mb: 0.5 }}>
            Customer Login
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            Sign in with your registered email address and password.
          </Typography>

          {notice?.text && (
            <Alert severity={notice.type || "success"} sx={{ mb: 2.5 }} onClose={onClearNotice}>
              {notice.text}
            </Alert>
          )}

          {error && (
            <Alert
              severity={notRegistered ? "warning" : "error"}
              sx={{ mb: 2.5 }}
              action={
                notRegistered ? (
                  <Button color="inherit" size="small" onClick={onGoRegister}>
                    Register
                  </Button>
                ) : null
              }
            >
              {error}
            </Alert>
          )}

          <Box component="form" onSubmit={handleSubmit} noValidate>
            <TextField
              label="Email Address / Username"
              type="email"
              fullWidth
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              margin="normal"
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <EmailOutlinedIcon color="action" />
                    </InputAdornment>
                  ),
                },
              }}
            />

            <TextField
              label="Password"
              type={showPassword ? "text" : "password"}
              fullWidth
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              margin="normal"
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <LockOutlinedIcon color="action" />
                    </InputAdornment>
                  ),
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        onClick={() => setShowPassword((prev) => !prev)}
                        edge="end"
                      >
                        {showPassword ? <VisibilityOffIcon /> : <VisibilityIcon />}
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />

            <Button
              type="submit"
              variant="contained"
              fullWidth
              size="large"
              disabled={submitting}
              startIcon={submitting ? <CircularProgress size={18} color="inherit" /> : <LoginIcon />}
              sx={{ mt: 2.5, py: 1.3, bgcolor: NAVY, "&:hover": { bgcolor: "#1e3a8a" } }}
            >
              {submitting ? "Logging in..." : "Login"}
            </Button>
          </Box>

          <Divider sx={{ my: 3 }}>
            <Typography variant="caption" color="text.secondary">
              NEW TO ECART?
            </Typography>
          </Divider>

          <Button
            variant="outlined"
            fullWidth
            size="large"
            startIcon={<PersonAddAltIcon />}
            onClick={onGoRegister}
            sx={{
              borderColor: NAVY,
              color: NAVY,
              "&:hover": { bgcolor: "rgba(15, 36, 84, 0.05)", borderColor: "#1e3a8a" },
            }}
          >
            Register / Create Account
          </Button>
        </CardContent>
      </Card>
    </Box>
  );
}
