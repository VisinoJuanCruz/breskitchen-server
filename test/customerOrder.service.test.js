const test = require("node:test");
const assert = require("node:assert/strict");
const {
  calculateSubtotal,
  normalizeOptionalQuantity,
  normalizeItemInput,
} = require("../services/customerOrder.service");

test("subtotal queda null cuando no hay cantidad prevista", () => {
  assert.equal(calculateSubtotal(null, 125.5), null);
  assert.equal(calculateSubtotal(undefined, 125.5), null);
});

test("subtotal se calcula con cantidad prevista y precio snapshot", () => {
  assert.equal(calculateSubtotal(12, 125.5), 1506);
});

test("cantidad opcional acepta null y valida números positivos", () => {
  assert.equal(normalizeOptionalQuantity(null, "Cantidad"), null);
  assert.equal(normalizeOptionalQuantity("2.5", "Cantidad"), 2.5);
  assert.throws(() => normalizeOptionalQuantity(0, "Cantidad"), /mayor que cero/);
  assert.throws(() => normalizeOptionalQuantity(-1, "Cantidad"), /mayor que cero/);
  assert.throws(() => normalizeOptionalQuantity("abc", "Cantidad"), /mayor que cero/);
});

test("un item estimado puede no tener cantidad solicitada ni prevista", () => {
  const item = normalizeItemInput({
    product: "507f1f77bcf86cd799439011",
    confirmationStatus: "ESTIMATED",
  }, 0);
  assert.equal(item.requestedQuantity, null);
  assert.equal(item.plannedQuantity, null);
});

test("un item confirmado requiere cantidad solicitada y la usa como plan por defecto", () => {
  const item = normalizeItemInput({
    product: "507f1f77bcf86cd799439011",
    confirmationStatus: "CONFIRMED",
    requestedQuantity: 24,
  }, 0);
  assert.equal(item.requestedQuantity, 24);
  assert.equal(item.plannedQuantity, 24);
  assert.throws(() => normalizeItemInput({
    product: "507f1f77bcf86cd799439011",
    confirmationStatus: "CONFIRMED",
  }, 0), /cantidad solicitada/);
});
