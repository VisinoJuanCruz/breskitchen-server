const mongoose = require("mongoose");
const { Customer } = require("../models/customer");
const { Product } = require("../models/product");
const { resolveCustomerProductPrice } = require("./customerPricing.service");

const SOURCES = ["WHATSAPP", "IN_PERSON", "SYSTEM"];
const CONFIRMATION_STATUSES = ["CONFIRMED", "ESTIMATED"];

function isObjectId(value) {
  return mongoose.isValidObjectId(value);
}

function normalizeOptionalQuantity(value, fieldName) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`${fieldName} debe ser un número mayor que cero o quedar vacío`);
  }
  return number;
}

function calculateSubtotal(plannedQuantity, unitPrice) {
  if (plannedQuantity === null || plannedQuantity === undefined) return null;
  return Math.round((plannedQuantity * unitPrice + Number.EPSILON) * 100) / 100;
}

function normalizeDate(value, fieldName) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) throw new Error(`${fieldName} no es una fecha válida`);
  return date;
}

function normalizeItemInput(item, index) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(`El producto ${index + 1} no es válido`);
  }

  // Acepta ambos nombres en la entrada de la API.
  const productId = item.product ?? item.productId;

  if (!isObjectId(productId)) {
    throw new Error(`El producto ${index + 1} tiene un ID inválido`);
  }

  const confirmationStatus = item.confirmationStatus || "CONFIRMED";

  if (!CONFIRMATION_STATUSES.includes(confirmationStatus)) {
    throw new Error(
      `El estado de confirmación del producto ${index + 1} no es válido`,
    );
  }

  const requestedQuantity = normalizeOptionalQuantity(
    item.requestedQuantity,
    "La cantidad solicitada",
  );

  let plannedQuantity = normalizeOptionalQuantity(
    item.plannedQuantity,
    "La cantidad prevista",
  );

  if (confirmationStatus === "CONFIRMED" && requestedQuantity === null) {
    throw new Error(
      `El producto ${index + 1} está confirmado y necesita una cantidad solicitada`,
    );
  }

  if (
    confirmationStatus === "CONFIRMED" &&
    item.plannedQuantity === undefined
  ) {
    plannedQuantity = requestedQuantity;
  }

  return {
    product: String(productId),
    confirmationStatus,
    requestedQuantity,
    plannedQuantity,
    notes: String(item.notes || "").trim(),
  };
}

async function getActiveCustomer(customerId) {
  if (!isObjectId(customerId)) {
    const error = new Error("ID de cliente inválido");
    error.statusCode = 400;
    throw error;
  }
  const customer = await Customer.findOne({ _id: customerId, isActive: true }).select("_id name").lean();
  if (!customer) {
    const error = new Error("Cliente activo no encontrado");
    error.statusCode = 404;
    throw error;
  }
  return customer;
}

async function buildNewItem(customerId, input) {
  const [product, pricing] = await Promise.all([
    Product.findOne({ _id: input.product, isActive: true }).select("_id name").lean(),
    resolveCustomerProductPrice(customerId, input.product),
  ]);
  if (!product) {
    const error = new Error("Producto activo no encontrado");
    error.statusCode = 404;
    throw error;
  }

  return {
    product: product._id,
    productNameSnapshot: product.name,
    confirmationStatus: input.confirmationStatus,
    requestedQuantity: input.requestedQuantity,
    plannedQuantity: input.plannedQuantity,
    unitPrice: pricing.finalPrice,
    priceSource: pricing.source,
    subtotal: calculateSubtotal(input.plannedQuantity, pricing.finalPrice),
    notes: input.notes,
  };
}

module.exports = {
  SOURCES,
  CONFIRMATION_STATUSES,
  isObjectId,
  normalizeOptionalQuantity,
  calculateSubtotal,
  normalizeDate,
  normalizeItemInput,
  getActiveCustomer,
  buildNewItem,
};
