import { useState } from "react";
import {
  AppBar,
  Toolbar,
  Typography,
  Button,
  IconButton,
  Badge,
  Box,
  Chip,
  Drawer,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Divider,
} from "@mui/material";
import ShoppingBagIcon from "@mui/icons-material/ShoppingBag";
import ShoppingCartIcon from "@mui/icons-material/ShoppingCart";
import DashboardIcon from "@mui/icons-material/Dashboard";
import StorefrontIcon from "@mui/icons-material/Storefront";
import ReceiptLongIcon from "@mui/icons-material/ReceiptLong";
import MonitorHeartIcon from "@mui/icons-material/MonitorHeart";
import LogoutIcon from "@mui/icons-material/Logout";
import MenuIcon from "@mui/icons-material/Menu";
import PersonIcon from "@mui/icons-material/Person";
import { NAVY, NAVY_LIGHT } from "../theme";
import { isStaffOrAdmin } from "../api";

export default function Navbar({ customer, currentPath, cartCount, onNavigate, onLogout }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const staffUser = isStaffOrAdmin(customer);

  const navItems = [
    { label: "Dashboard", path: "/dashboard", icon: <DashboardIcon fontSize="small" /> },
    { label: "Products", path: "/products", icon: <StorefrontIcon fontSize="small" /> },
    { label: "My Orders", path: "/orders", icon: <ReceiptLongIcon fontSize="small" /> },
    ...(staffUser
      ? [{ label: "Operations", path: "/operations", icon: <MonitorHeartIcon fontSize="small" /> }]
      : []),
  ];

  const handleNav = (path) => {
    setDrawerOpen(false);
    onNavigate(path);
  };

  return (
    <>
      <AppBar
        position="sticky"
        elevation={0}
        sx={{
          bgcolor: NAVY,
          borderBottom: "1px solid rgba(255,255,255,0.12)",
        }}
      >
        <Toolbar sx={{ maxWidth: 1200, width: "100%", mx: "auto", px: { xs: 2, sm: 3 } }}>
          <IconButton
            color="inherit"
            edge="start"
            onClick={() => setDrawerOpen(true)}
            sx={{ display: { md: "none" }, mr: 1 }}
            aria-label="Open navigation menu"
          >
            <MenuIcon />
          </IconButton>

          <Box
            onClick={() => onNavigate("/dashboard")}
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              cursor: "pointer",
              mr: 3,
            }}
          >
            <ShoppingBagIcon sx={{ fontSize: 28, color: "#93c5fd" }} />
            <Typography variant="h5" sx={{ fontWeight: 800, color: "#ffffff", letterSpacing: "-0.02em" }}>
              eCart
            </Typography>
          </Box>

          <Box sx={{ display: { xs: "none", md: "flex" }, gap: 1, flexGrow: 1 }}>
            {navItems.map((item) => {
              const active = currentPath === item.path;
              return (
                <Button
                  key={item.path}
                  color="inherit"
                  startIcon={item.icon}
                  onClick={() => onNavigate(item.path)}
                  sx={{
                    px: 2,
                    bgcolor: active ? NAVY_LIGHT : "transparent",
                    border: active ? "1px solid rgba(147,197,253,0.45)" : "1px solid transparent",
                    "&:hover": { bgcolor: NAVY_LIGHT },
                  }}
                >
                  {item.label}
                </Button>
              );
            })}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: { xs: 1, sm: 1.5 }, ml: "auto" }}>
            <Chip
              icon={<PersonIcon sx={{ color: "#93c5fd !important" }} />}
              label={`Welcome, ${customer?.name || "Customer"}${staffUser ? ` (${customer.role})` : ""}`}
              sx={{
                display: { xs: "none", sm: "inline-flex" },
                bgcolor: "rgba(255,255,255,0.12)",
                color: "#ffffff",
                fontWeight: 600,
              }}
            />

            <Button
              color="inherit"
              onClick={() => onNavigate("/cart")}
              aria-label="Shopping Cart"
              startIcon={
                <Badge badgeContent={cartCount} color="error" showZero>
                  <ShoppingCartIcon />
                </Badge>
              }
              sx={{
                bgcolor: currentPath === "/cart" ? NAVY_LIGHT : "rgba(255,255,255,0.1)",
                "&:hover": { bgcolor: NAVY_LIGHT },
                px: 2,
              }}
            >
              <Box component="span" sx={{ display: { xs: "none", sm: "inline" }, ml: 0.5 }}>
                Cart
              </Box>
            </Button>

            <Button
              variant="outlined"
              color="inherit"
              size="small"
              startIcon={<LogoutIcon />}
              onClick={onLogout}
              sx={{
                display: { xs: "none", sm: "inline-flex" },
                borderColor: "rgba(255,255,255,0.35)",
                "&:hover": {
                  borderColor: "#ffffff",
                  bgcolor: "rgba(255,255,255,0.1)",
                },
              }}
            >
              Logout
            </Button>
          </Box>
        </Toolbar>
      </AppBar>

      <Drawer anchor="left" open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        <Box sx={{ width: 260, height: "100%", display: "flex", flexDirection: "column" }}>
          <Box sx={{ bgcolor: NAVY, color: "#fff", p: 2.5 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1 }}>
              <ShoppingBagIcon sx={{ color: "#93c5fd" }} />
              <Typography variant="h6" sx={{ fontWeight: 800 }}>
                eCart
              </Typography>
            </Box>
            <Typography variant="body2" sx={{ color: "#cbd5e1" }}>
              {customer?.name} {staffUser ? `(${customer.role})` : ""}
            </Typography>
            <Typography variant="caption" sx={{ color: "#94a3b8" }}>
              {customer?.email}
            </Typography>
          </Box>
          <List sx={{ flexGrow: 1 }}>
            {navItems.map((item) => (
              <ListItemButton
                key={item.path}
                selected={currentPath === item.path}
                onClick={() => handleNav(item.path)}
              >
                <ListItemIcon sx={{ color: NAVY }}>{item.icon}</ListItemIcon>
                <ListItemText primary={item.label} />
              </ListItemButton>
            ))}
            <ListItemButton selected={currentPath === "/cart"} onClick={() => handleNav("/cart")}>
              <ListItemIcon sx={{ color: NAVY }}>
                <Badge badgeContent={cartCount} color="error">
                  <ShoppingCartIcon fontSize="small" />
                </Badge>
              </ListItemIcon>
              <ListItemText primary="Shopping Cart" />
            </ListItemButton>
          </List>
          <Divider />
          <List>
            <ListItemButton
              onClick={() => {
                setDrawerOpen(false);
                onLogout();
              }}
            >
              <ListItemIcon sx={{ color: "error.main" }}>
                <LogoutIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary="Logout" sx={{ color: "error.main" }} />
            </ListItemButton>
          </List>
        </Box>
      </Drawer>
    </>
  );
}
