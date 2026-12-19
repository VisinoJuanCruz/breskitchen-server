/**
 * Migrates Ingredients.priceKg to Ingredients.unitPrice.
 * Dry-run is the default. To write, pass --apply --confirm-db=<database-name>.
 * Existing unitPrice values are never overwritten unless missing or null.
 */
require("dotenv").config();
const mongoose = require("mongoose");
const APPLY = process.argv.includes("--apply");
const confirmationArg = process.argv.find((arg) => arg.startsWith("--confirm-db="));
const confirmedDatabase = confirmationArg?.split("=")[1];

function getMongoUri() {
  if (process.env.MONGO_URI?.trim()) return process.env.MONGO_URI.trim();
  const required = ["USERDATABASE", "PASSWORDDATABASE", "MONGODB_DATABASE"];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length) throw new Error(`Faltan variables: ${missing.join(", ")}`);
  return `mongodb+srv://${encodeURIComponent(process.env.USERDATABASE)}:${encodeURIComponent(process.env.PASSWORDDATABASE)}@breskitchencluster.hqmk53c.mongodb.net/${encodeURIComponent(process.env.MONGODB_DATABASE)}`;
}

async function main() {
  try {
    await mongoose.connect(getMongoUri(), { serverSelectionTimeoutMS: 15000 });
    const dbName = mongoose.connection.name;
    const collection = mongoose.connection.db.collection("Ingredients");
    const filter = { priceKg: { $exists: true }, $or: [{ unitPrice: { $exists: false } }, { unitPrice: null }] };
    const totalLegacy = await collection.countDocuments({ priceKg: { $exists: true } });
    const pending = await collection.countDocuments(filter);
    console.log(`Base conectada: ${dbName}`);
    console.log(`Documentos con priceKg: ${totalLegacy}`);
    console.log(`Documentos a migrar sin unitPrice: ${pending}`);

    if (!APPLY) {
      console.log("SIMULACIÓN: no se modificaron datos.");
      console.log(`Para aplicar: node scripts/migrate-price-to-unit-price.js --apply --confirm-db=${dbName}`);
      return;
    }
    if (!confirmedDatabase || confirmedDatabase !== dbName) {
      throw new Error(`Confirmación requerida: agregá --confirm-db=${dbName}. No se realizaron cambios.`);
    }

    const result = await collection.updateMany(filter, [{ $set: { unitPrice: "$priceKg" } }]);
    const remaining = await collection.countDocuments(filter);
    console.log(`Coincidencias: ${result.matchedCount}; modificados: ${result.modifiedCount}; pendientes: ${remaining}`);
    if (remaining) throw new Error("La verificación posterior detectó documentos pendientes.");
    console.log("Migración completada. priceKg se conserva; no se eliminó ningún campo.");
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main().catch((error) => {
  console.error("Migración cancelada:", error.message);
  process.exitCode = 1;
});
