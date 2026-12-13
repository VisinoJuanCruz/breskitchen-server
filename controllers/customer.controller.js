const mongoose = require("mongoose");
const { Customer } = require("../models/customer");
const { CustomerProductPrice } = require("../models/customerProductPrice");
const { Product } = require("../models/product");
const { resolveCustomerProductPrice } = require("../services/customerPricing.service");

const isObjectId = (value) => mongoose.isValidObjectId(value);
const allowedTypes = ["FINAL", "RESELLER"];
const allowedTiers = ["RETAIL", "WHOLESALE"];
const allowedSaleModes = ["DIRECT", "CONSIGNMENT"];
const allowedPaymentTerms = ["IMMEDIATE", "DEFERRED"];
const allowedDeteriorationPolicies = ["REPLACEMENT", "CREDIT", "CUSTOM"];

const normalizeCustomerInput = (body, partial = false) => {
  const data = {};
  const stringFields = ["name", "address", "whatsapp", "description", "businessType"];

  for (const field of stringFields) {
    if (body[field] !== undefined) data[field] = String(body[field] ?? "").trim();
  }

  if (body.type !== undefined) data.type = body.type;
  if (body.isActive !== undefined) data.isActive = body.isActive;
  if (body.trackHistory !== undefined) data.trackHistory = body.trackHistory;

  if (body.pricing !== undefined) {
    if (!body.pricing || typeof body.pricing !== "object" || Array.isArray(body.pricing)) {
      throw new Error("La configuración de precios no es válida");
    }
    data.pricing = {};
    if (body.pricing.tier !== undefined) data.pricing.tier = body.pricing.tier;
    if (body.pricing.adjustmentPercent !== undefined) {
      data.pricing.adjustmentPercent = Number(body.pricing.adjustmentPercent);
    }
  }

  if (body.commercialDefaults !== undefined) {
    if (!body.commercialDefaults || typeof body.commercialDefaults !== "object" || Array.isArray(body.commercialDefaults)) {
      throw new Error("La configuración comercial no es válida");
    }
    data.commercialDefaults = {};
    for (const field of ["saleMode", "paymentTerm", "deteriorationPolicy"]) {
      if (body.commercialDefaults[field] !== undefined) {
        data.commercialDefaults[field] = body.commercialDefaults[field];
      }
    }
  }

  if (body.preferredDeliveryDays !== undefined) {
    data.preferredDeliveryDays = body.preferredDeliveryDays;
  }

  if (!partial && !data.name) throw new Error("El nombre del cliente es obligatorio");
  if (data.name !== undefined && !data.name) throw new Error("El nombre del cliente es obligatorio");
  if (data.type !== undefined && !allowedTypes.includes(data.type)) throw new Error("Tipo de cliente inválido");
  if (data.isActive !== undefined && typeof data.isActive !== "boolean") throw new Error("isActive debe ser booleano");
  if (data.trackHistory !== undefined && typeof data.trackHistory !== "boolean") throw new Error("trackHistory debe ser booleano");

  if (data.pricing) {
    if (data.pricing.tier !== undefined && !allowedTiers.includes(data.pricing.tier)) {
      throw new Error("Nivel de precios inválido");
    }
    if (data.pricing.adjustmentPercent !== undefined &&
      (!Number.isFinite(data.pricing.adjustmentPercent) ||
       data.pricing.adjustmentPercent < -100 ||
       data.pricing.adjustmentPercent > 500)) {
      throw new Error("El ajuste porcentual debe estar entre -100 y 500");
    }
  }

  if (data.commercialDefaults) {
    const c = data.commercialDefaults;
    if (c.saleMode !== undefined && !allowedSaleModes.includes(c.saleMode)) throw new Error("Modalidad de venta inválida");
    if (c.paymentTerm !== undefined && !allowedPaymentTerms.includes(c.paymentTerm)) throw new Error("Condición de pago inválida");
    if (c.deteriorationPolicy !== undefined && !allowedDeteriorationPolicies.includes(c.deteriorationPolicy)) {
      throw new Error("Política de deterioro inválida");
    }
  }

  if (data.preferredDeliveryDays !== undefined) {
    if (!Array.isArray(data.preferredDeliveryDays) ||
      data.preferredDeliveryDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new Error("Los días de reparto deben ser números entre 0 y 6");
    }
    data.preferredDeliveryDays = [...new Set(data.preferredDeliveryDays)];
  }

  return data;
};

const listCustomers = async (req, res) => {
  try {
    const filter = {};
    if (req.query.active === "true") filter.isActive = true;
    if (req.query.active === "false") filter.isActive = false;
    if (req.query.type && allowedTypes.includes(req.query.type)) filter.type = req.query.type;
    if (req.query.search) {
      const escaped = String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { name: { $regex: escaped, $options: "i" } },
        { whatsapp: { $regex: escaped, $options: "i" } },
        { address: { $regex: escaped, $options: "i" } },
      ];
    }
    const customers = await Customer.find(filter).sort({ isActive: -1, name: 1 }).lean();
    return res.json(customers);
  } catch (error) {
    console.error("listCustomers:", error);
    return res.status(500).json({ error: "No se pudieron obtener los clientes" });
  }
};

const getCustomer = async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ error: "ID de cliente inválido" });
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) return res.status(404).json({ error: "Cliente no encontrado" });
    return res.json(customer);
  } catch (error) {
    console.error("getCustomer:", error);
    return res.status(500).json({ error: "No se pudo obtener el cliente" });
  }
};

const createCustomer = async (req, res) => {
  try {
    const data = normalizeCustomerInput(req.body);
    const customer = await Customer.create(data);
    return res.status(201).json(customer);
  } catch (error) {
    return res.status(400).json({ error: error.message || "No se pudo crear el cliente" });
  }
};

const updateCustomer = async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ error: "ID de cliente inválido" });
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) return res.status(404).json({ error: "Cliente no encontrado" });
    const data = normalizeCustomerInput(req.body, true);

    for (const [key, value] of Object.entries(data)) {
      if (key === "pricing" || key === "commercialDefaults") {
        for (const [nestedKey, nestedValue] of Object.entries(value)) {
          customer.set(`${key}.${nestedKey}`, nestedValue);
        }
      } else {
        customer[key] = value;
      }
    }
    if (data.isActive === false && customer.isActive) customer.deactivatedAt = new Date();
    if (data.isActive === true) customer.deactivatedAt = null;

    await customer.save();
    return res.json(customer);
  } catch (error) {
    return res.status(400).json({ error: error.message || "No se pudo actualizar el cliente" });
  }
};

const listCustomerPrices = async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ error: "ID de cliente inválido" });
  try {
    const customer = await Customer.findById(req.params.id).select("_id");
    if (!customer) return res.status(404).json({ error: "Cliente no encontrado" });
    const prices = await CustomerProductPrice.find({ customer: customer._id, isActive: true })
      .populate("product", "name price wholesalePrice isActive")
      .sort({ "product.name": 1 })
      .lean();
    return res.json(prices);
  } catch (error) {
    console.error("listCustomerPrices:", error);
    return res.status(500).json({ error: "No se pudieron obtener los precios especiales" });
  }
};

const upsertCustomerPrice = async (req, res) => {
  const { id, productId } = req.params;
  if (!isObjectId(id) || !isObjectId(productId)) {
    return res.status(400).json({ error: "ID de cliente o producto inválido" });
  }
  const price = Number(req.body.price);
  if (!Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: "El precio debe ser un número mayor o igual a cero" });
  }
  try {
    const [customer, product] = await Promise.all([
      Customer.findOne({ _id: id, isActive: true }).select("_id"),
      Product.findOne({ _id: productId, isActive: true }).select("_id"),
    ]);
    if (!customer) return res.status(404).json({ error: "Cliente activo no encontrado" });
    if (!product) return res.status(404).json({ error: "Producto activo no encontrado" });

    const result = await CustomerProductPrice.findOneAndUpdate(
      { customer: id, product: productId },
      { $set: { price, note: String(req.body.note || "").trim(), isActive: true } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    ).populate("product", "name price wholesalePrice isActive");
    return res.json(result);
  } catch (error) {
    console.error("upsertCustomerPrice:", error);
    return res.status(400).json({ error: error.message || "No se pudo guardar el precio especial" });
  }
};


const previewCustomerPrice = async (req, res) => {
  const { id, productId } = req.params;
  if (!isObjectId(id) || !isObjectId(productId)) {
    return res.status(400).json({ error: "ID de cliente o producto inválido" });
  }
  try {
    const result = await resolveCustomerProductPrice(id, productId);
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      error: error.message || "No se pudo calcular el precio",
    });
  }
};

const deleteCustomerPrice = async (req, res) => {
  const { id, productId } = req.params;
  if (!isObjectId(id) || !isObjectId(productId)) {
    return res.status(400).json({ error: "ID de cliente o producto inválido" });
  }
  try {
    const result = await CustomerProductPrice.findOneAndUpdate(
      { customer: id, product: productId, isActive: true },
      { $set: { isActive: false } },
      { new: true },
    );
    if (!result) return res.status(404).json({ error: "No existe un precio especial activo" });
    return res.json({ message: "Precio especial desactivado", price: result });
  } catch (error) {
    console.error("deleteCustomerPrice:", error);
    return res.status(500).json({ error: "No se pudo quitar el precio especial" });
  }
};

module.exports = {
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  listCustomerPrices,
  previewCustomerPrice,
  upsertCustomerPrice,
  deleteCustomerPrice,
};
