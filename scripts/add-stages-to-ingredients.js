/**
 * Adds the default stage to legacy Cake.ingredients subdocuments.
 * Dry-run is the default. To write, pass --apply --confirm-db=<database-name>.
 * Never run this against production without a verified backup and review.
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
    const collection = mongoose.connection.db.collection("Cakes");
    const filter = { ingredients: { $elemMatch: { stage: { $exists: false } } } };
    const affected = await collection.countDocuments(filter);
    console.log(`Base conectada: ${dbName}`);
    console.log(`Recetas que requieren stage: ${affected}`);

    if (!APPLY) {
      console.log("SIMULACIÓN: no se modificaron datos.");
      console.log(`Para aplicar: node scripts/add-stages-to-ingredients.js --apply --confirm-db=${dbName}`);
      return;
    }
    if (!confirmedDatabase || confirmedDatabase !== dbName) {
      throw new Error(`Confirmación requerida: agregá --confirm-db=${dbName}. No se realizaron cambios.`);
    }
    if (!affected) {
      console.log("No hay documentos pendientes.");
      return;
    }

    const result = await collection.updateMany(filter, [{
      $set: {
        ingredients: {
          $map: {
            input: "$ingredients",
            as: "ingredient",
            in: {
              $cond: [
                { $eq: [{ $type: "$$ingredient.stage" }, "missing"] },
                { $mergeObjects: ["$$ingredient", { stage: "default" }] },
                "$$ingredient",
              ],
            },
          },
        },
      },
    }]);
    const remaining = await collection.countDocuments(filter);
    console.log(`Coincidencias: ${result.matchedCount}; modificados: ${result.modifiedCount}; pendientes: ${remaining}`);
    if (remaining) throw new Error("La verificación posterior detectó documentos pendientes.");
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main().catch((error) => {
  console.error("Migración cancelada:", error.message);
  process.exitCode = 1;
});
