
const mongoose = require("mongoose");

const TEST_DATABASE = "breskitchen_test";
const TEST_CLUSTER = "breskitchencluster.hqmk53c.mongodb.net";

const buildTestMongoUri = () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("La conexión requiere NODE_ENV=test");
  }

  if (process.env.MONGODB_DATABASE !== TEST_DATABASE) {
    throw new Error(
      `Conexión bloqueada: solamente se permite ${TEST_DATABASE}`,
    );
  }

  const { USERDATABASE, PASSWORDDATABASE, JWT_SECRET } = process.env;

  if (!USERDATABASE || !PASSWORDDATABASE) {
    throw new Error("Faltan credenciales de testing");
  }

  if (!JWT_SECRET || JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET de testing inválido o demasiado corto");
  }

  return (
    `mongodb+srv://${encodeURIComponent(USERDATABASE)}` +
    `:${encodeURIComponent(PASSWORDDATABASE)}` +
    `@${TEST_CLUSTER}/${TEST_DATABASE}`
  );
};

const assertTestDatabase = () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Operación bloqueada: NODE_ENV debe ser test");
  }

  if (process.env.MONGODB_DATABASE !== TEST_DATABASE) {
    throw new Error("Operación bloqueada: base de testing incorrecta");
  }

  if (mongoose.connection.readyState !== 1) {
    throw new Error("Operación bloqueada: MongoDB no está conectado");
  }

  if (mongoose.connection.name !== TEST_DATABASE) {
    throw new Error(
      `Operación bloqueada: conexión activa a ${mongoose.connection.name}`,
    );
  }
};

const connectTestDatabase = async () => {
  const uri = buildTestMongoUri();

  if (mongoose.connection.readyState !== 0) {
    throw new Error(
      "No se permite reutilizar una conexión MongoDB preexistente en los tests",
    );
  }

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10000,
    });

    assertTestDatabase();
  } catch (error) {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    throw error;
  }
};

module.exports = {
  connectTestDatabase,
  assertTestDatabase,
};
