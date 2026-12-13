
require("dotenv").config();

const mongoose = require("mongoose");
const app = require("./app");

const PORT = Number(process.env.PORT) || 3000;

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

const startServer = async () => {
    validateEnvironment();

    try {
        const MONGODB_URI =
            `mongodb+srv://${encodeURIComponent(process.env.USERDATABASE)}:${encodeURIComponent(process.env.PASSWORDDATABASE)}` +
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
