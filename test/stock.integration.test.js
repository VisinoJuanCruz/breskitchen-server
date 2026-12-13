const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const { Ingredient } = require("../models/ingredient");
const { StockAdjustment } = require("../models/stockAdjustment");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");
const { AuditEvent } = require("../models/auditEvent");
const stockService = require("../services/stock.service");

// ============================================================
// CONFIGURACIÓN DE TESTS
// ============================================================

const TEST_RUN_ID = randomUUID();
const TEST_OPERATION_PREFIX = `stock-test-${TEST_RUN_ID}-`;

const testOperationId = (label) =>
  `${TEST_OPERATION_PREFIX}${label}-${randomUUID()}`;

const buildTestMongoUri = () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("La conexión de integración requiere NODE_ENV=test");
  }

  if (process.env.TEST_MONGO_ALLOW_EXTERNAL_DB !== "true") {
    throw new Error("La conexión externa de tests no está habilitada");
  }

  const { USERDATABASE, PASSWORDDATABASE, MONGODB_DATABASE } = process.env;

  if (!USERDATABASE || !PASSWORDDATABASE || !MONGODB_DATABASE) {
    throw new Error("Faltan variables de conexión en .env.test");
  }

  if (MONGODB_DATABASE !== "develop") {
    throw new Error(
      "Los tests solamente pueden ejecutarse contra la base develop",
    );
  }

  const username = encodeURIComponent(USERDATABASE);
  const password = encodeURIComponent(PASSWORDDATABASE);

  return (
    `mongodb+srv://${username}:${password}` +
    `@breskitchencluster.hqmk53c.mongodb.net/${MONGODB_DATABASE}`
  );
};

const TEST_MONGO_URI = buildTestMongoUri();

const integrationEnabled = true;

let ingredientId;
const adminId = new mongoose.Types.ObjectId();

// ============================================================
// LIMPIEZA DE DATOS DE TEST
// ============================================================

const clearStockCollections = async () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Limpieza bloqueada: NODE_ENV debe ser test");
  }

  if (mongoose.connection.name !== "develop") {
    throw new Error("Limpieza bloqueada: la base debe ser develop");
  }

  const operationFilter = {
    operationId: {
      $regex: `^${TEST_OPERATION_PREFIX}`,
    },
  };

  const cleanupTasks = [
    StockAdjustment.deleteMany(operationFilter),

    StockMovement.collection.deleteMany(operationFilter),

    AuditEvent.deleteMany(operationFilter),
  ];

  // Solo elimina el saldo asociado al ingrediente creado por este test.
  if (ingredientId) {
    cleanupTasks.push(
      StockBalance.deleteMany({
        itemType: "INGREDIENT",
        ingredient: ingredientId,
      }),
    );
  }

  await Promise.all(cleanupTasks);

  // Elimina exclusivamente el ingrediente creado por esta ejecución.
  if (ingredientId) {
    await Ingredient.deleteOne({
      _id: ingredientId,
      name: {
        $regex: `^Stock Test ${TEST_RUN_ID}`,
      },
    });

    ingredientId = null;
  }
};

// ============================================================
// HELPERS
// ============================================================

const createIngredient = async () => {
  const ingredient = await Ingredient.create({
    name: `Stock Test ${TEST_RUN_ID} ${Date.now()}`,
    unit: "kg",
    stock: 0,
    minStock: 0,
    unitPrice: 0,
    isActive: true,
  });

  ingredientId = ingredient._id;
};

const getBalance = () =>
  StockBalance.findOne({
    itemType: "INGREDIENT",
    ingredient: ingredientId,
  });

const createAdjustment = (overrides = {}) =>
  stockService.createAdjustment({
    operationId: testOperationId("adjustment"),
    lineKey: "line-main",
    itemType: "INGREDIENT",
    ingredientId: ingredientId,
    delta: 10,
    unit: "kg",
    reason: "Prueba de integración",
    isInitial: false,
    createdBy: adminId,
    ...overrides,
  });

// ============================================================
// TESTS DE INTEGRACIÓN
// ============================================================

test(
  "stock integration setup",
  {
    skip: !integrationEnabled,
  },
  async (t) => {
    await mongoose.connect(TEST_MONGO_URI);

    t.after(async () => {
      try {
        await clearStockCollections();
      } finally {
        await mongoose.disconnect();
      }
    });

    // --------------------------------------------------------
    // 1. Carga inicial, reintento y operación distinta
    // --------------------------------------------------------

    await t.test("carga inicial, reintento y operación distinta", async () => {
      await clearStockCollections();
      await createIngredient();

      const initialId = testOperationId("initial");

      const initial = await createAdjustment({
        operationId: initialId,
        lineKey: `initial-${ingredientId}`,
        delta: 100,
        isInitial: true,
      });

      assert.equal(initial.status, "CONFIRMED");

      // Reintento con el mismo operationId y payload.
      const repeated = await createAdjustment({
        operationId: initialId,
        lineKey: `initial-${ingredientId}`,
        delta: 100,
        isInitial: true,
      });

      assert.equal(repeated.status, "CONFIRMED");

      const balance = await getBalance();

      assert.equal(balance.quantity, 100);

      const movements = await StockMovement.find({
        operationId: initialId,
      });

      assert.equal(movements.length, 1);
    });

    // --------------------------------------------------------
    // 2. Dos ajustes negativos simultáneos
    // --------------------------------------------------------

    await t.test(
      "dos ajustes negativos simultáneos no dejan stock negativo",
      async () => {
        await clearStockCollections();
        await createIngredient();

        await createAdjustment({
          operationId: testOperationId("initial"),
          lineKey: "initial",
          delta: 10,
          isInitial: true,
        });

        const results = await Promise.allSettled([
          createAdjustment({
            operationId: testOperationId("negative-a"),
            lineKey: "line-a",
            delta: -7,
          }),

          createAdjustment({
            operationId: testOperationId("negative-b"),
            lineKey: "line-b",
            delta: -7,
          }),
        ]);

        assert.equal(
          results.filter((result) => result.status === "fulfilled").length,
          1,
        );

        const balance = await getBalance();

        assert.equal(balance.quantity, 3);
        assert.ok(balance.quantity >= 0);
      },
    );

    // --------------------------------------------------------
    // 3. operationId con payload distinto
    // --------------------------------------------------------

    await t.test("operationId con payload distinto se rechaza", async () => {
      await clearStockCollections();
      await createIngredient();

      const operationId = testOperationId("conflict");

      await createAdjustment({
        operationId,
        delta: 5,
        isInitial: true,
      });

      await assert.rejects(
        () =>
          createAdjustment({
            operationId,
            delta: 6,
            isInitial: true,
          }),
        (error) => error.code === "OPERATION_ID_CONFLICT",
      );
    });

    // --------------------------------------------------------
    // 4. Caída después de crear movimiento
    // --------------------------------------------------------

    await t.test("caída después de crear movimiento se recupera", async () => {
      await clearStockCollections();
      await createIngredient();

      const operationId = testOperationId("crash-pending");

      await createAdjustment({
        operationId,
        delta: 20,
        isInitial: true,
      });

      const movement = await StockMovement.findOne({
        operationId,
      });

      assert.equal(movement.status, "CONFIRMED");

      // Simula una caída después de crear el movimiento,
      // pero antes de aplicar el saldo.
      await StockMovement.collection.updateOne(
        { _id: movement._id },
        {
          $set: {
            status: "PENDING",
          },
        },
      );

      await StockAdjustment.collection.updateOne(
        { operationId },
        {
          $set: {
            status: "CONFIRMING",
          },
        },
      );

      const balance = await getBalance();

      await StockBalance.collection.updateOne(
        { _id: balance._id },
        {
          $set: {
            quantity: movement.quantityBefore,
            version: movement.balanceVersion,
            processingOperationId: operationId,
            processingExpiresAt: new Date(Date.now() + 60000),
          },
        },
      );

      const recovered = await stockService.recoverAdjustment(operationId);

      assert.equal(recovered.status, "CONFIRMED");
    });

    // --------------------------------------------------------
    // 5. Unidad incompatible
    // --------------------------------------------------------

    await t.test("unidad incompatible se rechaza", async () => {
      await clearStockCollections();
      await createIngredient();

      await assert.rejects(
        () =>
          createAdjustment({
            delta: 5,
            unit: "g",
            isInitial: true,
          }),
        (error) => error.statusCode === 400,
      );
    });

    // --------------------------------------------------------
    // 6. Stock inicial duplicado
    // --------------------------------------------------------

    await t.test("stock inicial duplicado se rechaza", async () => {
      await clearStockCollections();
      await createIngredient();

      await createAdjustment({
        operationId: testOperationId("initial-only"),
        delta: 15,
        isInitial: true,
      });

      await assert.rejects(
        () =>
          createAdjustment({
            operationId: testOperationId("initial-duplicate"),
            delta: 5,
            isInitial: true,
          }),
        (error) => error.statusCode === 409,
      );
    });

    // --------------------------------------------------------
    // 7. Saldo aplicado sin confirmación
    // --------------------------------------------------------

    await t.test("saldo aplicado sin confirmación se recupera", async () => {
      await clearStockCollections();
      await createIngredient();

      const operationId = testOperationId("balance-applied");

      await createAdjustment({
        operationId,
        delta: 12,
        isInitial: true,
      });

      const movement = await StockMovement.findOne({
        operationId,
      });

      assert.equal(movement.status, "CONFIRMED");

      // Simula una caída después de aplicar el saldo,
      // pero antes de confirmar el movimiento y el ajuste.
      await StockMovement.collection.updateOne(
        { _id: movement._id },
        {
          $set: {
            status: "BALANCE_APPLIED",
          },
        },
      );

      await StockAdjustment.collection.updateOne(
        { operationId },
        {
          $set: {
            status: "CONFIRMING",
          },
        },
      );

      const balance = await getBalance();

      await StockBalance.collection.updateOne(
        { _id: balance._id },
        {
          $set: {
            quantity: movement.quantityAfter,
            version: movement.balanceVersion + 1,
            processingOperationId: operationId,
            processingExpiresAt: new Date(Date.now() + 60000),
          },
        },
      );

      const recovered = await stockService.recoverAdjustment(operationId);

      assert.equal(recovered.status, "CONFIRMED");

      const confirmedMovement = await StockMovement.findById(movement._id);

      assert.equal(confirmedMovement.status, "CONFIRMED");
    });

    // --------------------------------------------------------
    // 8. Movimiento confirmado con saldo inconsistente
    // --------------------------------------------------------

    await t.test(
      "movimiento confirmado con saldo inconsistente queda bloqueado",
      async () => {
        await clearStockCollections();
        await createIngredient();

        const operationId = testOperationId("confirmed-inconsistent");

        await createAdjustment({
          operationId,
          delta: 8,
          isInitial: true,
        });

        const movement = await StockMovement.findOne({
          operationId,
        });

        const balance = await getBalance();

        // Guarda el saldo original para restaurarlo después.
        const originalQuantity = balance.quantity;

        await StockBalance.collection.updateOne(
          { _id: balance._id },
          {
            $set: {
              quantity: originalQuantity - 1,
            },
          },
        );

        await assert.rejects(
          () => stockService.recoverAdjustment(operationId),
          (error) => error.code === "STOCK_CONFIRMED_INCONSISTENT",
        );

        // Restaura el saldo original.
        await StockBalance.collection.updateOne(
          { _id: balance._id },
          {
            $set: {
              quantity: originalQuantity,
            },
          },
        );

        assert.equal(movement.status, "CONFIRMED");
      },
    );

    // --------------------------------------------------------
    // 9. Movimiento PENDING se aplica una sola vez
    // --------------------------------------------------------

    await t.test(
      "movimiento PENDING se aplica y confirma una sola vez",
      async () => {
        await clearStockCollections();
        await createIngredient();

        const operationId = testOperationId("pending-recovery");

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

        const movements = await StockMovement.find({
          operationId,
        });

        assert.equal(movements.length, 1);
      },
    );

    // --------------------------------------------------------
    // 10. Unidad incompatible deja operación fallida
    // --------------------------------------------------------

    await t.test(
      "unidad incompatible deja la operación en estado fallido",
      async () => {
        await clearStockCollections();
        await createIngredient();

        const operationId = testOperationId("unit-error");

        const adjustment = await StockAdjustment.create({
          operationId,
          lineKey: "line-unit",
          itemType: "INGREDIENT",
          ingredient: ingredientId,
          delta: 2,
          unit: "g",
          reason: "Unidad incompatible",
          isInitial: false,
          payloadHash: stockService.getPayloadHash({
            operationId,
            lineKey: "line-unit",
            unit: "g",
          }),
          status: "PENDING",
          createdBy: adminId,
        });

        await assert.rejects(
          () => stockService.recoverAdjustment(operationId),
          (error) => error.statusCode === 400,
        );

        const failed = await StockAdjustment.findById(adjustment._id);

        assert.equal(failed.status, "FAILED");
      },
    );
  },
);
