require("dotenv").config();

const mongoose = require("mongoose");
const { Product } = require("../models/product");
const { Cake } = require("../models/cake");

const APPLY = process.argv.includes("--apply");
const COLLECTIONS = ["StockBalances", "StockMovements", "StockAdjustments"];

function objectId(value) {
  return value ? String(value) : null;
}

async function connectDatabase() {
  if (process.env.MONGODB_URI) {
    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
    return;
  }

  const required = ["USERDATABASE", "PASSWORDDATABASE", "MONGODB_DATABASE"];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length) throw new Error(`Faltan variables de entorno: ${missing.join(", ")}`);

  const uri =
    `mongodb+srv://${encodeURIComponent(process.env.USERDATABASE)}` +
    `:${encodeURIComponent(process.env.PASSWORDDATABASE)}` +
    `@breskitchencluster.hqmk53c.mongodb.net/${encodeURIComponent(process.env.MONGODB_DATABASE)}`;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
}

async function main() {
  await connectDatabase();
  const db = mongoose.connection.db;
  const [products, ...collections] = await Promise.all([
    Product.find({}).select("_id legacyCakeId name inventoryUnit").lean(),
    ...COLLECTIONS.map((name) => db.collection(name).find({ itemType: "PRODUCT", product: { $ne: null } }, { projection: { product: 1, unit: 1 } }).toArray()),
  ]);
  const possibleCakeIds = [...new Set(products.map((product) => objectId(product.legacyCakeId || product._id)).filter(Boolean))];
  const cakes = await Cake.find({ _id: { $in: possibleCakeIds } }).select("_id yieldUnit").lean();
  const cakeById = new Map(cakes.map((cake) => [objectId(cake._id), cake]));

  const referencedIds = new Set(collections.flat().map((doc) => objectId(doc.product)).filter(Boolean));
  const productByLegacyId = new Map();
  const productById = new Map(products.map((product) => [objectId(product._id), product]));
  for (const product of products) {
    if (!product.legacyCakeId) continue;
    const key = objectId(product.legacyCakeId);
    if (productByLegacyId.has(key)) throw new Error(`Más de un Product declara legacyCakeId ${key}. Se aborta sin cambios.`);
    productByLegacyId.set(key, product);
  }

  const mapping = new Map();
  const unresolved = [];
  for (const oldId of referencedIds) {
    const byLegacy = productByLegacyId.get(oldId);
    const bySameId = productById.get(oldId);
    if (byLegacy && bySameId && objectId(byLegacy._id) !== objectId(bySameId._id)) {
      throw new Error(`Referencia ambigua para Cake ${oldId}: coincide con Product por legacyCakeId y con otro Product por _id.`);
    }
    const product = byLegacy || (bySameId && (!bySameId.legacyCakeId || objectId(bySameId.legacyCakeId) === oldId) ? bySameId : null);
    if (product) mapping.set(oldId, objectId(product._id));
    else unresolved.push(oldId);
  }

  const remaps = [...mapping].filter(([oldId, newId]) => oldId !== newId);

  // Backfill inventoryUnit only when the Cake relationship is clear and any
  // existing stock records agree with the Cake's historical yield unit.
  const unitsByReferencedId = new Map();
  for (const doc of collections.flat()) {
    const id = objectId(doc.product);
    if (!id || !doc.unit) continue;
    const values = unitsByReferencedId.get(id) || new Set();
    values.add(doc.unit);
    unitsByReferencedId.set(id, values);
  }
  const unitBackfills = [];
  const unitConflicts = [];
  for (const product of products) {
    const cakeId = objectId(product.legacyCakeId || product._id);
    const cake = cakeById.get(cakeId);
    if (!cake) continue;
    const targetUnit = cake.yieldUnit || "unidad";
    if (product.inventoryUnit && product.inventoryUnit !== targetUnit) {
      unitConflicts.push(`${product.name} (${product._id}): Product.inventoryUnit=${product.inventoryUnit}, Cake.yieldUnit=${targetUnit}`);
      continue;
    }
    if (product.inventoryUnit) continue;
    const relevantIds = new Set([objectId(product._id), cakeId]);
    const historicalUnits = [...relevantIds].flatMap((id) => [...(unitsByReferencedId.get(id) || [])]);
    if (historicalUnits.some((unit) => unit !== targetUnit)) {
      unitConflicts.push(`${product.name} (${product._id}): stock histórico usa ${[...new Set(historicalUnits)].join(", ")}, rendimiento Cake=${targetUnit}`);
      continue;
    }
    unitBackfills.push({ productId: objectId(product._id), name: product.name, unit: targetUnit });
  }

  const balanceDocs = collections[0];
  const projectedBalanceKeys = new Set();
  const duplicateBalanceTargets = [];
  for (const doc of balanceDocs) {
    const oldId = objectId(doc.product);
    const targetId = mapping.get(oldId) || oldId;
    if (!targetId) continue;
    if (projectedBalanceKeys.has(targetId)) duplicateBalanceTargets.push(targetId);
    projectedBalanceKeys.add(targetId);
  }
  if (duplicateBalanceTargets.length) {
    throw new Error(`La remapificación produciría saldos duplicados para: ${[...new Set(duplicateBalanceTargets)].join(", ")}. No se aplicó ningún cambio.`);
  }

  console.log("\n=== MIGRACIÓN DE REFERENCIAS DE STOCK Cake → Product ===");
  console.log(`Modo: ${APPLY ? "APLICAR" : "SIMULACIÓN"}`);
  console.log(`Products disponibles: ${products.length}`);
  console.log(`Referencias distintas encontradas: ${referencedIds.size}`);
  console.log(`Referencias que cambian de ID: ${remaps.length}`);
  console.log(`Referencias que ya usan el mismo ID: ${[...mapping].filter(([a,b]) => a === b).length}`);
  console.log(`Referencias sin Product asociado (se conservan sin tocar): ${unresolved.length}`);
  console.log(`Unidades de inventario que pueden completarse sin conflicto: ${unitBackfills.length}`);
  console.log(`Conflictos de unidad (se dejan sin modificar): ${unitConflicts.length}`);
  if (unresolved.length) console.log(`Sin correspondencia: ${unresolved.join(", ")}`);
  if (unitConflicts.length) unitConflicts.forEach((item) => console.warn(`  [UNIDAD A REVISAR] ${item}`));
  for (const [from, to] of remaps) console.log(`  ${from} → ${to}`);
  for (const item of unitBackfills) console.log(`  [UNIDAD] ${item.name}: ${item.unit}`);

  if (!APPLY) {
    console.log("\nSimulación finalizada. No se modificó ninguna colección.");
    console.log("Para aplicar después de revisar el resultado: npm run migrate:stock-product-refs:apply");
    return;
  }

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      for (const [from, to] of remaps) {
        const oldObjectId = new mongoose.Types.ObjectId(from);
        const newObjectId = new mongoose.Types.ObjectId(to);
        for (const name of COLLECTIONS) {
          await db.collection(name).updateMany(
            { itemType: "PRODUCT", product: oldObjectId },
            { $set: { product: newObjectId } },
            { session },
          );
        }
      }
      for (const item of unitBackfills) {
        await db.collection("Products").updateOne(
          { _id: new mongoose.Types.ObjectId(item.productId), inventoryUnit: { $exists: false } },
          { $set: { inventoryUnit: item.unit } },
          { session },
        );
      }
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  } finally {
    await session.endSession();
  }

  console.log("\nMigración de referencias completada.");
  console.log("No se modificaron cantidades, versiones, snapshots ni documentos Cake.");
  console.log("Las unidades de Product solo se completaron cuando el stock histórico coincidía con el rendimiento Cake.");
  if (unresolved.length) console.warn("ATENCIÓN: quedaron referencias históricas sin Product asociado; permanecen intactas y requieren revisión posterior.");
}

main()
  .catch((error) => {
    console.error("\nMigración cancelada:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });
