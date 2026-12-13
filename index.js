require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const cookieParser = require("cookie-parser");

const ingredientRoutes = require("./routes/ingredient");
const cakeRoutes = require("./routes/cake");
const authRoutes = require("./routes/auth");
const stockRoutes = require("./routes/stock");
const catalogRoutes = require("./routes/catalog");
const customerRoutes = require("./routes/customers");

const app = express();

const PORT = Number(process.env.PORT) || 3000;

// --------------------------------------------------
// VALIDACIÓN DE VARIABLES DE ENTORNO
// --------------------------------------------------

const validateEnvironment = () => {
    const requiredVariables = [
        "USERDATABASE",
        "PASSWORDDATABASE",
        "JWT_SECRET"
    ];

    const missingVariables = requiredVariables.filter(
        (variable) => !process.env[variable]?.trim()
    );

    if (missingVariables.length > 0) {
        console.error(
            "Error: faltan variables de entorno obligatorias:",
            missingVariables.join(", ")
        );

        process.exit(1);
    }

    if (process.env.JWT_SECRET.length < 32) {
        console.error("Error: JWT_SECRET debe tener al menos 32 caracteres.");
        process.exit(1);
    }

    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        console.error("Error: PORT tiene un valor inválido.");
        process.exit(1);
    }

    console.log("Variables de entorno validadas correctamente.");
};

// --------------------------------------------------
// MIDDLEWARES Y CONFIGURACIÓN DE ORIGEN
// --------------------------------------------------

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

// Cabeceras básicas de seguridad sin agregar una dependencia adicional.
app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
});

app.use(
    cors({
        origin(origin, callback) {
            // Las solicitudes sin Origin (curl/servicios internos) no necesitan CORS.
            if (!origin || allowedOrigins.has(origin.replace(/\/$/, ""))) {
                return callback(null, true);
            }
            return callback(null, false);
        },
        credentials: true,
    }),
);

// Defensa CSRF basada en Origin para solicitudes de escritura desde navegadores.
app.use((req, res, next) => {
    const methodsWithSideEffects = new Set(["POST", "PUT", "PATCH", "DELETE"]);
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

// --------------------------------------------------
// RUTAS
// --------------------------------------------------

app.use("/api", authRoutes);
app.use("/api/ingredients", ingredientRoutes);
app.use("/api/cakes", cakeRoutes);
app.use("/api/stock", stockRoutes);
app.use("/api/catalog", catalogRoutes);
app.use("/api/customers", customerRoutes);

// --------------------------------------------------
// INICIO DEL SERVIDOR
// --------------------------------------------------

const startServer = async () => {
    validateEnvironment();

    try {
        const MONGODB_URI =
            `mongodb+srv://${process.env.USERDATABASE}:${process.env.PASSWORDDATABASE}` +
            `@breskitchencluster.hqmk53c.mongodb.net/${process.env.MONGODB_DATABASE}`;

        await mongoose.connect(MONGODB_URI);

        console.log("Connected to MongoDB");

        app.listen(PORT, () => {
            console.log(`Servidor escuchando en el puerto ${PORT}`);
        });

    } catch (error) {
        console.error("Error al iniciar el servidor:", error.message);
        process.exit(1);
    }
};

startServer();
