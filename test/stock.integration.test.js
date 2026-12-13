const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { Ingredient } = require("../models/ingredient");
const { StockAdjustment } = require("../models/stockAdjustment");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");
const { AuditEvent } = require("../models/auditEvent");
const stockService = require("../services/stock.service");

const TEST_MONGO_URI = process.env.TEST_MONGO_URI?.trim();

const getDatabaseName = (uri) => {
  const withoutQuery = uri.split("?")[0];
  const slashIndex = withoutQuery.lastIndexOf("/");
  if (slashIndex === -1) return "";
  return withoutQuery.slice(slashIndex + 1).trim();
};

const isSafeTestUri = (uri) => {
  if (!uri) return false;
  if (process.env.NODE_ENV !== "test") return false;
  if (process.env.TEST_MONGO_ALLOW_EXTERNAL_DB !== "true") return false;
  if (!uri.startsWith("mongodb://") && !uri.startsWith("mongodb+srv://")) return false;

  const databaseName = getDatabaseName(uri).toLower();
  if (!/(test|development|develop|dev|staging)/i.test(databaseName)) return false;

  const lowered = uri.toLower();
  if (/production|prod-cluster|prod\.mongodb|cluster0.*prod/i.test(lowered)) return false;

  return Boolean(databaseName);
};

if (process.env.TEST_MONGO_REQUIRED === "1" && !TEST_MONGO_URI) {
  throw new Error("TEST_MONGO_URI es obligatorio para ejecutar las pruebas de integración");
}

if (TEST_MONGO_URI && !isSafeTestUri(TEST_MONGO_URI)) {
  throw new Error("TEST_MONGO_URI no apunta a una base de desarrollo aislada segura");
}

const integrationEnabled = isSafeTestUri(TEST_MONGO_URI);

let ingredientId;
let adminId = new mongoose.Types.ObjectId();

const clearStockCollections = async () => {
  await Promise.all([
    StockAdjustment.deleteMany({}),
    StockBalance.deleteMany({}),
    StockMovement.deleteMany({}),
    AuditEvent.deleteMany({}),
  ]);
};

const createIngredient = async () => {
  await Ingredient.deleteMany({ name: /^Stock Test/ });
  const ingredient = await Ingredient.create({
    name: `Stock Test ${Date.now()}`,
    unit: "kg",
    stock: 0,
    minStock: 0,
    unitPrice: 0,
    isActive: true,
  });
  ingredientId = ingredient._id;
};

const getBalance = () => StockBalance.findOne({
  itemType: "INGREDIENT",
  ingredient: ingredientId,
});

const createAdjustment = (overrides = {}) => stockService.createAdjustment({
  operationId: `op-${Date.now()}-${Math.random()}`,
  lineKey: "line-main",
  itemType: "INGREDIENT",
  itemId: ingredientId,
  delta: 10,
  unit: "kg",
  reason: "Prueba de integración",
  isInitial: false,
  createdBy: adminId,
  ...overrides,
});

test("stock integration setup", {
  skip: !integrationEnabled,
}, async (t) => {
  await mongoose.connect(TEST_MONGO_URI);

  t.after(async () => {
    await clearStockCollections();
    await Ingredient.deleteMany({ name: /^Stock Test/ });
    await mongoose.disconnect();
  });

  await t.test("carga inicial, reintento y operación distinta", async () => {
    await clearStockCollections();
    await createIngredient();

    const initialId = `initial-${Date.now()}`;
    const initial = await createAdjustment({
      operationId: initialId,
      lineKey: `initial-${ingredientId}`,
      delta: 100,
      isInitial: true,
    });
    assert.equal(initial.status, "CONFIRMED");

    const repeated = await createAdjustment({
      operationId: initialId,
      lineKey: `initial-${ingredientId}`,
      delta: 100,
      isInitial: true,
    });
    assert.equal(repeated.status, "CONFIRMED");

    const balance = await getBalance();
    assert.equal(balance.quantity, 100);

    const movements = await StockMovement.find({ operationId: initialId });
    assert.equal(movements.length, 1);
  });

  await t.test("dos ajustes negativos simultáneos no dejan stock negativo", async () => {
    await clearStockCollections();
    await createIngredient();

    await createAdjustment({
      operationId: `initial-${Date.now()}`,
      lineKey: "initial",
      delta: 10,
      isInitial: true,
    });

    const results = await Promise.allSettled([
      createAdjustment({ operationId: `negative-a-${Date.now()}`, lineKey: "line-a", delta: -7 }),
      createAdjustment({ operationId: `negative-b-${Date.now()}`, lineKey: "line-b", delta: -7 }),
    ]);

    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);

    const balance = await getBalance();
    assert.equal(balance.quantity, 3);
    assert.ok(balance.quantity >= 0);
  });

  await t.test("operationId con payload distinto se rechaza", async () => {
    await clearStockCollections();
    await createIngredient();

    const operationId = `conflict-${Date.now()}`;
    await createAdjustment({ operationId, delta: 5, isInitial: true });

    await assert.rejects(
      () => createAdjustment({ operationId, delta: 6, isInitial: true }),
      (error) => error.code === "OPERATION_ID_CONFLICT",
    );
  });

  await t.test("caída después de crear movimiento se recupera", async () => {
    await clearStockCollections();
    await createIngredient();

    const operationId = `crash-pending-${Date.now()}`;

    await createAdjustment({
      operationId,
      delta: 20,
      isInitial: true,
    });

    const movement = await StockMovement.findOne({ operationId });
    assert.equal(movement.status, "CONFIRMED");

    await StockMovement.collection.updateOne(
      { _id: movement._id },
      { $set: { status: "PENDING" } },
    );

    const recovered = await stockService.recoverAdjustment(operationId);
    assert.equal(recovered.status, "CONFIRMED");
  });

  await t.test("unidad incompatible se rechaza", async () => {
    await clearStockCollections();
    await createIngredient();

    await assert.rejects(
      () => createAdjustment({ delta: 5, unit: "g", isInitial: true }),
      (error) => error.statusCode === 400,
    );
  });

  await t.test("stock inicial duplicado se rechaza", async () => {
    await clearStockCollections();
    await createIngredient();

    await createAdjustment({
      operationId: `initial-only-${Date.now()}`,
      delta: 15,
      isInitial: true,
    });

    await assert.rejects(
      () => createAdjustment({
        operationId: `initial-duplicate-${Date.now()}`,
        delta: 5,
        isInitial: true,
      }),
      (error) => error.statusCode === 409,
    );
  });

  await t.test("saldo aplicado sin confirmación se recupera", async () => {
    await clearStockCollections();
    await createIngredient();

    const operationId = `balance-applied-${Date.now()}`;
    await createAdjustment({ operationId, delta: 12, isInitial: true });

    const movement = await StockMovement.findOne({ operationId });
    assert.equal(movement.status, "CONFIRMED");

    await StockMovement.collection.updateOne(
      { _id: movement._id },
      { $set: { status: "BALANCE_APPLIED" } },
    );

    const recovered = await stockService.recoverAdjustment(operationId);
    assert.equal(recovered.status, "CONFIRMED");

    const confirmedMovement = await StockMovement.findById(movement._id);
    assert.equal(confirmedMovement.status, "CONFIRMED");
  });

  await t.test("movimiento confirmado con saldo inconsistente queda bloqueado", async () => {
    await clearStockCollections();
    await createIngredient();

    const operationId = `confirmed-inconsistent-${Date.now()}`;
    await createAdjustment({ operationId, delta: 8, isInitial: true });

    const movement = await StockMovement.findOne({ operationId });
    const balance = await getBalance();

    await StockBalance.collection.updateOne(
      { _id: balance._id },
      { $set: { quantity: balance.quantity - 1 } },
    );

    await assert.rejects(
      () => stockService.recoverAdjustment(operationId),
      (error) => error.code === "STOCK_CONFIRMED_INCONSISTENT",
    );

    await StockBalance.collection.updateOne(
      { _id: balance._id },
      { $set: { quantity: balance.quantity } },
    );

    assert.equal(movement.status, "CONFIRMED");
  });

  await t.test("movimiento PENDING se aplica y confirma una sola vez", async () => {
    await clearStockCollections();
    await createIngredient();

    const operationId = `pending-recovery-${Date.now()}`;
    const payload = {
      operationId,
      lineKey: "line-pending",
      itemType: "INGREDIENT",
      itemId: String(ingredientId),
      delta: 3,
      unit: "kg",
      reason: "Recuperación PENDING",
      isInitial: false,
      createdBy: String(adminId),
    };
    const payloadHash = stockService.getPayloadHash(payload);

    const adjustment = await StockAdjustment.create({
      operationId,
      lineKey: "line-pending",
      itemType: "INGREDIENT",
      ingredient: ingredientId,
      delta: 3,
      unit: "kg",
      reason: payload.reason,
      isInitial: false,
      payloadHash,
      status: "PENDING",
      createdBy: adminId,
    });

    await StockBalance.create({
      itemType: "INGREDIENT",
      ingredient: ingredientId,
      quantity: 5,
      unit: "kg",
      version: 0,
      processingOperationId: operationId,
      processingExpiresAt: new Date(Date.now() + 30000),
    });

    await StockMovement.create({
      operationId,
      lineKey: "line-pending",
      payloadHash,
      itemType: "INGREDIENT",
      ingredient: ingredientId,
      delta: 3,
      quantityBefore: 5,
      quantityAfter: 8,
      balanceVersion: 0,
      unit: "kg",
      movementType: "ADJUSTMENT",
      referenceType: "STOCK_ADJUSTMENT",
      referenceId: adjustment._id,
      reason: payload.reason,
      status: "PENDING",
      createdBy: adminId,
    });

    const recovered = await stockService.recoverAdjustment(operationId);
    assert.equal(recovered.status, "CONFIRMED");

    const balance = await getBalance();
    assert.equal(balance.quantity, 8);

    const repeated = await stockService.recoverAdjustment(operationId);
    assert.equal(repeated.status, "CONFIRMED");

    const movements = await StockMovement.find({ operationId });
    assert.equal(movements.length, 1);
  });

  await t.test("unidad incompatible deja la operación en estado fallido", async () => {
    await clearStockCollections();
    await createIngredient();

    const operationId = `unit-error-${Date.now()}`;
    const adjustment = await StockAdjustment.create({
      operationId,
      lineKey: "line-unit",
      itemType: "INGREDIENT",
      ingredient: ingredientId,
      delta: 2,
      unit: "g",
      reason: "Unidad incompatible",
      isInitial: false,
      payloadHash: stockService.getPayloadHash({ operationId, lineKey: "line-unit", unit: "g" }),
      status: "PENDING",
      createdBy: adminId,
    });

    await assert.rejects(
      () => stockService.recoverAdjustment(operationId),
      (error) => error.statusCode === 400,
    );

    const failed = await StockAdjustment.findById(adjustment._id);
    assert.equal(failed.status, "FAILED");
  });
});
