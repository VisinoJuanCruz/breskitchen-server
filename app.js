
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const performanceMiddleware = require("./middleware/performance");

const ingredientRoutes = require("./routes/ingredient");
const cakeRoutes = require("./routes/cake");
const authRoutes = require("./routes/auth");
const stockRoutes = require("./routes/stock");
const catalogRoutes = require("./routes/catalog");
const customerRoutes = require("./routes/customers");
const customerOrderRoutes = require("./routes/customerOrders");
const productionRoutes = require("./routes/production");

const app = express();

const allowedOrigins = new Set(
    [
        "http://localhost:5173",
        "https://rosybrown-lyrebird-865308.hostingersite.com",
        ...(process.env.FRONTEND_URLS || "").split(","),
        process.env.FRONTEND_URL || "",
    ]
        .map((origin) => origin.trim().replace(/\/$/, ""))
        .filter(Boolean),
);

app.disable("x-powered-by");
app.use(performanceMiddleware);

app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=()"
    );
    next();
});

app.use(
    cors({
        origin(origin, callback) {
            if (!origin || allowedOrigins.has(origin.replace(/\/$/, ""))) {
                return callback(null, true);
            }
            return callback(null, false);
        },
        credentials: true,
    }),
);

app.use((req, res, next) => {
    const methodsWithSideEffects = new Set([
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
    ]);

    const origin = req.get("Origin");

    if (
        methodsWithSideEffects.has(req.method) &&
        origin &&
        !allowedOrigins.has(origin.replace(/\/$/, ""))
    ) {
        return res.status(403).json({
            success: false,
            error: "Origen no autorizado.",
        });
    }

    next();
});
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(cookieParser());
app.use(express.static("public"));

app.use("/api", authRoutes);
app.use("/api/ingredients", ingredientRoutes);
app.use("/api/cakes", cakeRoutes);
app.use("/api/stock", stockRoutes);
app.use("/api/catalog", catalogRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/customer-orders", customerOrderRoutes);
app.use("/api/production", productionRoutes);

module.exports = app;
