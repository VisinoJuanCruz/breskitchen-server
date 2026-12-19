
require("dotenv").config();

const mongoose = require("mongoose");
const mongoosePerformancePlugin = require("./utils/mongoosePerformance");
mongoose.plugin(mongoosePerformancePlugin);
const app = require("./app");

const PORT = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);

const validateEnvironment = () => {
    const requiredVariables = ["JWT_SECRET"];
    if (!process.env.MONGODB_URI?.trim()) {
        requiredVariables.push("USERDATABASE", "PASSWORDDATABASE", "MONGODB_DATABASE");
    }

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

const startServer = async () => {
    validateEnvironment();

    try {
        const mongoUri = process.env.MONGODB_URI?.trim() ||
            `mongodb+srv://${encodeURIComponent(process.env.USERDATABASE)}:${encodeURIComponent(process.env.PASSWORDDATABASE)}` +
            `@breskitchencluster.hqmk53c.mongodb.net/${encodeURIComponent(process.env.MONGODB_DATABASE)}`;

        const isLocalMongo = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(mongoUri);
        const autoIndex = process.env.MONGODB_AUTO_INDEX === "true" ||
            (process.env.MONGODB_AUTO_INDEX !== "false" && isLocalMongo);

        await mongoose.connect(mongoUri, {
            maxPoolSize: Number(process.env.MONGODB_MAX_POOL_SIZE) || 20,
            minPoolSize: Number(process.env.MONGODB_MIN_POOL_SIZE) || 1,
            maxIdleTimeMS: 30000,
            serverSelectionTimeoutMS: 8000,
            socketTimeoutMS: 45000,
            autoIndex,
        });

        console.log(`Connected to MongoDB (${mongoose.connection.host}/${mongoose.connection.name})`);
      
        app.listen(PORT, () => {
            console.log(`Servidor escuchando en el puerto ${PORT}`);
        });

    } catch (error) {
        console.error("Error al iniciar el servidor:", error.message);
        process.exit(1);
    }
};

startServer();
