
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { randomUUID } = require("node:crypto");

const app = require("../app");

const { User } = require("../models/user");
const { Customer } = require("../models/customer");
const { Category } = require("../models/category");
const { Product } = require("../models/product");
const { CustomerProductPrice } = require("../models/customerProductPrice");

const TEST_RUN_ID = randomUUID();
const TEST_PREFIX = `customer-pricing-test-${TEST_RUN_ID}`;

const buildTestMongoUri = () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("La conexión requiere NODE_ENV=test");
  }

  if (process.env.TEST_MONGO_ALLOW_EXTERNAL_DB !== "true") {
    throw new Error("La conexión externa de tests no está habilitada");
  }

  const {
    USERDATABASE,
    PASSWORDDATABASE,
    MONGODB_DATABASE,
    JWT_SECRET,
  } = process.env;

  if (!USERDATABASE || !PASSWORDDATABASE || !MONGODB_DATABASE) {
    throw new Error("Faltan variables de conexión en .env.test");
  }

  if (!JWT_SECRET || JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET inválido o demasiado corto");
  }

  if (MONGODB_DATABASE !== "develop") {
    throw new Error("Los tests solamente pueden ejecutarse contra develop");
  }

  return (
    `mongodb+srv://${encodeURIComponent(USERDATABASE)}` +
    `:${encodeURIComponent(PASSWORDDATABASE)}` +
    `@breskitchencluster.hqmk53c.mongodb.net/${MONGODB_DATABASE}`
  );
};

const TEST_MONGO_URI = buildTestMongoUri();

const userIds = [];
const customerIds = [];
const categoryIds = [];
const productIds = [];

let server;
let baseUrl;

let admin;
let regularUser;
let customer;
let inactiveCustomer;
let category;
let products;

const createFixtures = async () => {
  admin = await User.create({
    username: `${TEST_PREFIX}-admin`,
    password: "test-only-not-a-real-password",
    role: "ADMIN",
    isActive: true,
    authVersion: 0,
  });

  userIds.push(admin._id);

  regularUser = await User.create({
    username: `${TEST_PREFIX}-user`,
    password: "test-only-not-a-real-password",
    role: "USER",
    isActive: true,
    authVersion: 0,
  });

  userIds.push(regularUser._id);

  customer = await Customer.create({
    name: `${TEST_PREFIX} Cliente`,
    type: "FINAL",
    isActive: true,
    pricing: { tier: "RETAIL", adjustmentPercent: 0 },
  });

  customerIds.push(customer._id);

  inactiveCustomer = await Customer.create({
    name: `${TEST_PREFIX} Cliente inactivo`,
    type: "FINAL",
    isActive: false,
  });

  customerIds.push(inactiveCustomer._id);

  category = await Category.create({
    name: `${TEST_PREFIX} Categoría`,
    description: "Categoría exclusiva de integración",
    isActive: true,
    sortOrder: 999,
  });

  categoryIds.push(category._id);

  products = await Product.create([
    {
      name: `${TEST_PREFIX} Producto A`,
      category: category._id,
      price: 100,
      wholesalePrice: 80,
      isActive: true,
    },
    {
      name: `${TEST_PREFIX} Producto B`,
      category: category._id,
      price: 200,
      isActive: true,
    },
    {
      name: `${TEST_PREFIX} Producto inactivo`,
      category: category._id,
      price: 300,
      isActive: false,
    },
  ]);

  productIds.push(...products.map((product) => product._id));
};

const createToken = (user) =>
  jwt.sign(
    {
      sub: String(user._id),
      authVersion: user.authVersion,
    },
    process.env.JWT_SECRET,
    { expiresIn: "15m" },
  );

const request = async (path, options = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });

  const text = await response.text();

  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  return { status: response.status, data };
};

const adminRequest = (path, options = {}) =>
  request(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Cookie: `authToken=${createToken(admin)}`,
    },
  });

const userRequest = (path, options = {}) =>
  request(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Cookie: `authToken=${createToken(regularUser)}`,
    },
  });

const jsonBody = (data) => JSON.stringify(data);

const cleanup = async () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Limpieza bloqueada: NODE_ENV debe ser test");
  }

  if (mongoose.connection.name !== "develop") {
    throw new Error("Limpieza bloqueada: la base debe ser develop");
  }

  if (customerIds.length) {
    await CustomerProductPrice.deleteMany({
      customer: { $in: customerIds },
    });

    await Customer.deleteMany({
      _id: { $in: customerIds },
      name: { $regex: `^${TEST_PREFIX}` },
    });
  }

  if (productIds.length) {
    await Product.deleteMany({
      _id: { $in: productIds },
      name: { $regex: `^${TEST_PREFIX}` },
    });
  }

  if (categoryIds.length) {
    await Category.deleteMany({
      _id: { $in: categoryIds },
      name: { $regex: `^${TEST_PREFIX}` },
    });
  }

  if (userIds.length) {
    await User.deleteMany({
      _id: { $in: userIds },
      username: { $regex: `^${TEST_PREFIX}` },
    });
  }
};

test("customer pricing HTTP integration", async (t) => {
  await mongoose.connect(TEST_MONGO_URI);

  assert.equal(mongoose.connection.name, "develop");

  t.after(async () => {
    try {
      if (server) {
        await new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }

      await cleanup();
    } finally {
      await mongoose.disconnect();
    }
  });

  await createFixtures();

  server = app.listen(0);

  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const customerPath = `/api/customers/${customer._id}`;
  const productAId = String(products[0]._id);
  const productBId = String(products[1]._id);
  const inactiveProductId = String(products[2]._id);

  let specialPriceId;

  // AUTENTICACIÓN

  await t.test("rechaza usuarios no autenticados", async () => {
    const response = await request("/api/customers");

    assert.equal(response.status, 401);
  });

  await t.test("rechaza usuarios sin rol ADMIN", async () => {
    const response = await userRequest("/api/customers");

    assert.equal(response.status, 403);
  });

  await t.test("permite acceso al administrador", async () => {
    const response = await adminRequest("/api/customers");

    assert.equal(response.status, 200);
  });

  // PREVISUALIZACIÓN

  await t.test("calcula el precio minorista", async () => {
    const response = await adminRequest(
      `${customerPath}/price/${productAId}`,
    );

    assert.equal(response.status, 200);
    assert.equal(response.data.finalPrice, 100);
    assert.equal(response.data.source, "BASE_PRICE");
  });

  await t.test("rechaza IDs inválidos", async () => {
    const response = await adminRequest(
      `/api/customers/invalid/price/${productAId}`,
    );

    assert.equal(response.status, 400);
  });

  await t.test("rechaza clientes inactivos", async () => {
    const response = await adminRequest(
      `/api/customers/${inactiveCustomer._id}/price/${productAId}`,
    );

    assert.equal(response.status, 404);
  });

  await t.test("rechaza productos inactivos", async () => {
    const response = await adminRequest(
      `${customerPath}/price/${inactiveProductId}`,
    );

    assert.equal(response.status, 404);
  });

  // CREACIÓN Y ACTUALIZACIÓN

  await t.test("rechaza precios negativos", async () => {
    const response = await adminRequest(
      `${customerPath}/prices/${productAId}`,
      {
        method: "PUT",
        body: jsonBody({ price: -10 }),
      },
    );

    assert.equal(response.status, 400);
  });

  await t.test("crea un precio especial", async () => {
    const response = await adminRequest(
      `${customerPath}/prices/${productAId}`,
      {
        method: "PUT",
        body: jsonBody({
          price: 75,
          note: "Precio especial de integración",
        }),
      },
    );

    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.price, 75);
    assert.equal(response.data.isActive, true);

    specialPriceId = String(response.data._id);
  });

  await t.test("el precio especial tiene prioridad", async () => {
    const response = await adminRequest(
      `${customerPath}/price/${productAId}`,
    );

    assert.equal(response.status, 200);
    assert.equal(response.data.finalPrice, 75);
    assert.equal(response.data.source, "CUSTOMER_PRODUCT_PRICE");
  });

  await t.test("actualiza el precio especial sin duplicar registros", async () => {
    const response = await adminRequest(
      `${customerPath}/prices/${productAId}`,
      {
        method: "PUT",
        body: jsonBody({ price: 70 }),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(response.data.price, 70);
    assert.equal(String(response.data._id), specialPriceId);

    const count = await CustomerProductPrice.countDocuments({
      customer: customer._id,
      product: products[0]._id,
    });

    assert.equal(count, 1);
  });

  // LISTADO

  await t.test("lista los precios especiales activos", async () => {
    const response = await adminRequest(`${customerPath}/prices`);

    assert.equal(response.status, 200);
    assert.equal(response.data.length, 1);
    assert.equal(response.data[0].price, 70);
  });

  // DESACTIVACIÓN

  await t.test("desactiva el precio especial", async () => {
    const response = await adminRequest(
      `${customerPath}/prices/${productAId}`,
      { method: "DELETE" },
    );

    assert.equal(response.status, 200);
    assert.equal(response.data.price.isActive, false);
  });

  await t.test("deja de aplicar el precio especial desactivado", async () => {
    const response = await adminRequest(
      `${customerPath}/price/${productAId}`,
    );

    assert.equal(response.status, 200);
    assert.equal(response.data.finalPrice, 100);
    assert.equal(response.data.source, "BASE_PRICE");
  });

  await t.test("reactiva el mismo registro al guardar nuevamente", async () => {
    const response = await adminRequest(
      `${customerPath}/prices/${productAId}`,
      {
        method: "PUT",
        body: jsonBody({ price: 65 }),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(response.data.price, 65);
    assert.equal(response.data.isActive, true);
    assert.equal(String(response.data._id), specialPriceId);

    const count = await CustomerProductPrice.countDocuments({
      customer: customer._id,
      product: products[0]._id,
    });

    assert.equal(count, 1);
  });

  await t.test("rechaza eliminar un precio especial inexistente", async () => {
    const response = await adminRequest(
      `${customerPath}/prices/${productBId}`,
      { method: "DELETE" },
    );

    assert.equal(response.status, 404);
  });
});
