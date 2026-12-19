const test = require("node:test");
const assert = require("node:assert/strict");

const stockService = require("../services/stock.service");

test("payloadHash es estable ante claves en distinto orden", () => {
  const first = stockService.getPayloadHash({ delta: 5, itemId: "a", reason: "ajuste" });
  const second = stockService.getPayloadHash({ reason: "ajuste", itemId: "a", delta: 5 });
  assert.equal(first, second);
});

test("payloadHash cambia ante payload distinto", () => {
  const first = stockService.getPayloadHash({ operationId: "op-1", delta: 5 });
  const second = stockService.getPayloadHash({ operationId: "op-1", delta: 6 });
  assert.notEqual(first, second);
});

test("ajuste positivo calcula cantidad y conserva precisión redondeada", () => {
  const result = stockService.calculateStockResult(10, 2.5);
  assert.equal(result.quantityBefore, 10);
  assert.equal(result.quantityAfter, 12.5);
});

test("ajuste negativo rechaza stock negativo", () => {
  assert.throws(
    () => stockService.calculateStockResult(2, -3),
    /stock negativo/,
  );
});

test("caída antes de aplicar reconoce NOT_APPLIED", () => {
  const state = stockService.getRecoveryState(10, 10, 12);
  assert.equal(state, "NOT_APPLIED");
});

test("caída después de aplicar reconoce ALREADY_APPLIED", () => {
  const state = stockService.getRecoveryState(12, 10, 12);
  assert.equal(state, "ALREADY_APPLIED");
});

test("caída con saldo inesperado reconoce INCONSISTENT", () => {
  const state = stockService.getRecoveryState(11, 10, 12);
  assert.equal(state, "INCONSISTENT");
});

test("concurrencia bloquea otra operación activa", () => {
  const now = new Date("2026-01-01T00:00:30.000Z");
  const balance = {
    processingOperationId: "op-a",
    processingExpiresAt: new Date("2026-01-01T00:01:00.000Z"),
  };
  assert.equal(stockService.canAcquireLock(balance, "op-b", now), "BUSY");
});

test("una segunda ejecución no puede apropiarse de un lock activo de la misma operación", () => {
  const now = new Date("2026-01-01T00:00:30.000Z");
  const balance = {
    processingOperationId: "op-a",
    processingExpiresAt: new Date("2026-01-01T00:01:00.000Z"),
  };
  assert.equal(stockService.canAcquireLock(balance, "op-a", now), "SAME_OPERATION_BUSY");
});

test("bloqueo vencido exige reconciliación", () => {
  const now = new Date("2026-01-01T00:00:30.000Z");
  const balance = {
    processingOperationId: "op-a",
    processingExpiresAt: new Date("2026-01-01T00:00:10.000Z"),
  };
  assert.equal(stockService.canAcquireLock(balance, "op-b", now), "EXPIRED");
});

test("normalizePayload conserva lineKey y createdBy", () => {
  const normalized = stockService.normalizePayload({
    operationId: " op-1 ",
    lineKey: " line-a ",
    itemType: "INGREDIENT",
    ingredientId: "507f1f77bcf86cd799439011",
    delta: 5,
    unit: "kg",
    reason: " Ajuste inicial ",
    isInitial: true,
    createdBy: "507f1f77bcf86cd799439012",
  });

  assert.equal(normalized.operationId, "op-1");
  assert.equal(normalized.lineKey, "line-a");
  assert.equal(normalized.createdBy, "507f1f77bcf86cd799439012");
  assert.equal(normalized.reason, "Ajuste inicial");
});

test("payload cambia si cambia el responsable", () => {
  const first = stockService.getPayloadHash({
    operationId: "op-1", lineKey: "line-a", createdBy: "actor-a",
  });
  const second = stockService.getPayloadHash({
    operationId: "op-1", lineKey: "line-a", createdBy: "actor-b",
  });
  assert.notEqual(first, second);
});

test("normalizePayload selecciona el ID según itemType normalizado", () => {
  const normalized = stockService.normalizePayload({
    operationId: "op-trim",
    itemType: " INGREDIENT ",
    ingredientId: "ingredient-id",
    productId: "product-id",
    delta: 1,
    unit: "kg",
    reason: "test",
    createdBy: "actor",
  });
  assert.equal(normalized.itemType, "INGREDIENT");
  assert.equal(normalized.itemId, "ingredient-id");
});
