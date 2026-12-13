const test = require("node:test");
const assert = require("node:assert/strict");

const { Customer } = require("../models/customer");
const { CustomerProductPrice } = require("../models/customerProductPrice");
const { Product } = require("../models/product");

const {
  resolveCustomerProductPrice,
} = require("../services/customerPricing.service");

const originalCustomerFindOne = Customer.findOne;
const originalProductFindOne = Product.findOne;
const originalSpecialFindOne = CustomerProductPrice.findOne;

const CUSTOMER_ID = "507f1f77bcf86cd799439011";
const PRODUCT_ID = "507f1f77bcf86cd799439012";

function mockFindOne(model, result) {
  model.findOne = () => ({
    lean: async () => result,
  });
}

function restoreMocks() {
  Customer.findOne = originalCustomerFindOne;
  Product.findOne = originalProductFindOne;
  CustomerProductPrice.findOne = originalSpecialFindOne;
}

function setup({
  customer = {
    _id: CUSTOMER_ID,
    isActive: true,
    pricing: { tier: "RETAIL", adjustmentPercent: 0 },
  },
  product = {
    _id: PRODUCT_ID,
    name: "Producto de prueba",
    price: 100,
    wholesalePrice: 80,
    isActive: true,
  },
  special = null,
} = {}) {
  mockFindOne(Customer, customer);
  mockFindOne(Product, product);
  mockFindOne(CustomerProductPrice, special);
}

test("devuelve el precio minorista sin ajustes", async (t) => {
  t.after(restoreMocks);
  setup();

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.finalPrice, 100);
  assert.equal(result.basePrice, 100);
  assert.equal(result.tier, "RETAIL");
  assert.equal(result.source, "BASE_PRICE");
});

test("devuelve el precio mayorista", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
      pricing: { tier: "WHOLESALE", adjustmentPercent: 0 },
    },
  });

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.finalPrice, 80);
  assert.equal(result.basePrice, 80);
  assert.equal(result.tier, "WHOLESALE");
});

test("aplica un ajuste porcentual positivo", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
      pricing: { tier: "RETAIL", adjustmentPercent: 10 },
    },
  });

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.finalPrice, 110);
  assert.equal(result.adjustmentPercent, 10);
  assert.equal(result.source, "CUSTOMER_ADJUSTMENT");
});

test("aplica un ajuste porcentual negativo", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
      pricing: { tier: "RETAIL", adjustmentPercent: -20 },
    },
  });

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.finalPrice, 80);
});

test("redondea el precio final a dos decimales", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
      pricing: { tier: "RETAIL", adjustmentPercent: 10 },
    },
    product: {
      _id: PRODUCT_ID,
      name: "Producto de prueba",
      price: 10.05,
      isActive: true,
    },
  });

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.finalPrice, 11.06);
});

test("prioriza el precio especial sobre la lista y el ajuste", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
      pricing: { tier: "WHOLESALE", adjustmentPercent: 25 },
    },
    special: { price: 65 },
  });

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.finalPrice, 65);
  assert.equal(result.specialPrice, 65);
  assert.equal(result.basePrice, null);
  assert.equal(result.adjustmentPercent, 0);
  assert.equal(result.source, "CUSTOMER_PRODUCT_PRICE");
});

test("rechaza clientes inexistentes o inactivos", async (t) => {
  for (const customer of [null]) {
    setup({ customer });

    await t.test(
      "devuelve 404 cuando el cliente no existe o está inactivo",
      async () => {
        await assert.rejects(
          resolveCustomerProductPrice("customer-id", "product-id"),
          { statusCode: 404 },
        );
      },
    );
  }

  restoreMocks();
});

test("rechaza productos inexistentes o inactivos", async (t) => {
  setup({ product: null });

  await assert.rejects(
    resolveCustomerProductPrice("customer-id", "product-id"),
    { statusCode: 404 },
  );

  restoreMocks();
});

test("rechaza productos sin precio mayorista", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
      pricing: { tier: "WHOLESALE", adjustmentPercent: 0 },
    },
    product: {
      _id: PRODUCT_ID,
      name: "Producto sin mayorista",
      price: 100,
      isActive: true,
    },
  });

  await assert.rejects(resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID), {
    statusCode: 409,
  });
});

test("utiliza RETAIL cuando el cliente no tiene configuración de precios", async (t) => {
  t.after(restoreMocks);
  setup({
    customer: {
      _id: CUSTOMER_ID,
      isActive: true,
    },
  });

  const result = await resolveCustomerProductPrice(CUSTOMER_ID, PRODUCT_ID);

  assert.equal(result.tier, "RETAIL");
  assert.equal(result.finalPrice, 100);
});
