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
const { CustomerOrder } = require("../models/customerOrder");
const { CustomerProductPrice } = require("../models/customerProductPrice");

// ============================================================
// CONFIGURACIÓN
// ============================================================

const TEST_RUN_ID = randomUUID();
const TEST_PREFIX = `customer-order-test-${TEST_RUN_ID}`;

const buildTestMongoUri = () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("La conexión requiere NODE_ENV=test");
  }

  if (process.env.TEST_MONGO_ALLOW_EXTERNAL_DB !== "true") {
    throw new Error("La conexión externa de tests no está habilitada");
  }

  const { USERDATABASE, PASSWORDDATABASE, MONGODB_DATABASE, JWT_SECRET } =
    process.env;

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
let products = [];
let order;
let orderId;
let itemIds = [];

// ============================================================
// FIXTURES
// ============================================================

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
    pricing: {
      tier: "RETAIL",
      adjustmentPercent: 0,
    },
  });

  customerIds.push(customer._id);

  const category = await Category.create({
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
      isActive: true,
    },
    {
      name: `${TEST_PREFIX} Producto B`,
      category: category._id,
      price: 200,
      isActive: true,
    },
  ]);

  productIds.push(...products.map((product) => product._id));
};

// ============================================================
// AUTENTICACIÓN
// ============================================================

const createToken = (user) =>
  jwt.sign(
    {
      sub: String(user._id),
      authVersion: user.authVersion,
    },
    process.env.JWT_SECRET,
    { expiresIn: "15m" },
  );

const adminCookie = () => `authToken=${createToken(admin)}`;
const userCookie = () => `authToken=${createToken(regularUser)}`;

// ============================================================
// HTTP
// ============================================================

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

  return {
    status: response.status,
    data,
  };
};

const adminRequest = (path, options = {}) =>
  request(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Cookie: adminCookie(),
    },
  });

const userRequest = (path, options = {}) =>
  request(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Cookie: userCookie(),
    },
  });

const jsonBody = (data) => JSON.stringify(data);

// ============================================================
// LIMPIEZA SELECTIVA
// ============================================================

const cleanup = async () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Limpieza bloqueada: NODE_ENV debe ser test");
  }

  if (mongoose.connection.name !== "develop") {
    throw new Error("Limpieza bloqueada: la base debe ser develop");
  }

  if (customerIds.length) {
    await CustomerOrder.deleteMany({
      customer: { $in: customerIds },
    });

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

// ============================================================
// TESTS
// ============================================================

test("customer orders HTTP integration", async (t) => {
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

  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;

  // ----------------------------------------------------------
  // 1. AUTENTICACIÓN
  // ----------------------------------------------------------

  await t.test("rechaza usuarios no autenticados", async () => {
    const response = await request("/api/customer-orders");

    assert.equal(response.status, 401);
  });

  await t.test("rechaza usuarios sin rol ADMIN", async () => {
    const response = await userRequest("/api/customer-orders");

    assert.equal(response.status, 403);
  });

  await t.test("permite acceso al administrador", async () => {
    const response = await adminRequest("/api/customer-orders");

    assert.equal(response.status, 200);
  });

  // ----------------------------------------------------------
  // 2. CREACIÓN
  // ----------------------------------------------------------

  await t.test("crea un pedido con dos productos", async () => {
    const response = await adminRequest("/api/customer-orders", {
      method: "POST",
      body: jsonBody({
        customer: String(customer._id),
        deliveryDate: "2030-01-15T12:00:00.000Z",
        source: "WHATSAPP",
        items: [
          {
            productId: String(products[0]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 2,
          },
          {
            productId: String(products[1]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 3,
          },
        ],
        notes: "Pedido de integración",
      }),
    });

    assert.equal(response.status, 201, JSON.stringify(response.data));

    order = response.data;
    orderId = String(order._id);

    assert.ok(orderId);
    assert.equal(order.items.length, 2);

    assert.equal(order.items[0].unitPrice, 100);
    assert.equal(order.items[0].subtotal, 200);

    assert.equal(order.items[1].unitPrice, 200);
    assert.equal(order.items[1].subtotal, 600);

    itemIds = order.items.map((item) => String(item._id));
  });

  await t.test("rechaza productos duplicados en un pedido", async () => {
    const response = await adminRequest("/api/customer-orders", {
      method: "POST",
      body: jsonBody({
        customer: String(customer._id),
        source: "WHATSAPP",
        items: [
          {
            productId: String(products[0]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 1,
          },
          {
            productId: String(products[0]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 2,
          },
        ],
      }),
    });

    assert.equal(response.status, 400);
  });

  // ----------------------------------------------------------
  // 3. CONSULTA
  // ----------------------------------------------------------

  await t.test("lista los pedidos", async () => {
    const response = await adminRequest("/api/customer-orders");

    assert.equal(response.status, 200);
  });

  await t.test("rechaza un estado inválido en el listado", async () => {
    const response = await adminRequest("/api/customer-orders?status=INVALID");

    assert.equal(response.status, 400);
  });

  await t.test("consulta el detalle del pedido", async () => {
    const response = await adminRequest(`/api/customer-orders/${orderId}`);

    assert.equal(response.status, 200);
    assert.equal(String(response.data._id), orderId);
    assert.equal(response.data.items.length, 2);
  });

  // ----------------------------------------------------------
  // 4. ACTUALIZACIÓN DE CANTIDADES
  // ----------------------------------------------------------

  await t.test("rechaza omitir productos existentes", async () => {
    const response = await adminRequest(`/api/customer-orders/${orderId}`, {
      method: "PUT",
      body: jsonBody({
        items: [
          {
            _id: itemIds[0],
            productId: String(products[0]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 2,
            plannedQuantity: 2,
          },
        ],
      }),
    });

    assert.equal(response.status, 409);
  });

  await t.test("actualiza cantidades y registra el historial", async () => {
    const response = await adminRequest(`/api/customer-orders/${orderId}`, {
      method: "PUT",
      body: jsonBody({
        items: [
          {
            _id: itemIds[0],
            productId: String(products[0]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 4,
            plannedQuantity: 4,
          },
          {
            _id: itemIds[1],
            productId: String(products[1]._id),
            confirmationStatus: "CONFIRMED",
            requestedQuantity: 3,
            plannedQuantity: 3,
          },
        ],
      }),
    });

    assert.equal(response.status, 200, JSON.stringify(response.data));

    const updatedItem = response.data.items.find(
      (item) => String(item._id) === itemIds[0],
    );

    assert.equal(updatedItem.requestedQuantity, 4);
    assert.equal(updatedItem.plannedQuantity, 4);

    assert.ok(
      response.data.quantityHistory.some(
        (entry) =>
          String(entry.itemId) === itemIds[0] &&
          entry.field === "requestedQuantity",
      ),
    );
  });

  // ----------------------------------------------------------
  // 5. CAMBIO MANUAL DE PRECIO
  // ----------------------------------------------------------

  await t.test("actualiza precio y registra el historial", async () => {
    const response = await adminRequest(
      `/api/customer-orders/${orderId}/items/${itemIds[0]}/price`,
      {
        method: "PATCH",
        body: jsonBody({
          unitPrice: 150,
          reason: "Ajuste manual de prueba",
        }),
      },
    );

    assert.equal(response.status, 200, JSON.stringify(response.data));

    const updatedItem = response.data.items.find(
      (item) => String(item._id) === itemIds[0],
    );

    assert.equal(updatedItem.unitPrice, 150);
    assert.equal(updatedItem.subtotal, 600);
    assert.equal(updatedItem.priceSource, "MANUAL");
    assert.ok(updatedItem.priceHistory.length > 0);
  });

  // ----------------------------------------------------------
  // 6. ELIMINACIÓN DE PRODUCTOS
  // ----------------------------------------------------------

  await t.test("elimina un producto y conserva su auditoría", async () => {
    const response = await adminRequest(
      `/api/customer-orders/${orderId}/items/${itemIds[1]}`,
      {
        method: "DELETE",
      },
    );

    assert.equal(response.status, 200, JSON.stringify(response.data));

    assert.equal(response.data.items.length, 1);

    assert.ok(
      response.data.removedItemsHistory.some(
        (entry) => String(entry.itemId) === itemIds[1],
      ),
    );
  });

  await t.test("impide eliminar el último producto", async () => {
    const response = await adminRequest(
      `/api/customer-orders/${orderId}/items/${itemIds[0]}`,
      {
        method: "DELETE",
      },
    );

    assert.equal(response.status, 409);
  });

  // ----------------------------------------------------------
  // 7. CANCELACIÓN
  // ----------------------------------------------------------

  await t.test("cancela el pedido", async () => {
    const response = await adminRequest(
      `/api/customer-orders/${orderId}/cancel`,
      {
        method: "PATCH",
        body: jsonBody({
          reason: "Cancelación de integración",
        }),
      },
    );

    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.status, "CANCELLED");
  });

  await t.test("impide modificar un pedido cancelado", async () => {
    const response = await adminRequest(`/api/customer-orders/${orderId}`, {
      method: "PUT",
      body: jsonBody({
        notes: "Intento de modificación posterior",
      }),
    });

    assert.equal(response.status, 409);
  });
});
