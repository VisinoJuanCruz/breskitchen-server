const mongoose = require("mongoose");

const stockService = require("../services/stock.service");
const { StockAdjustment } = require("../models/stockAdjustment");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");

const adjust = async (req, res) => {
  try {
    const adjustment = await stockService.createAdjustment({
      operationId: req.body.operationId,
      lineKey: req.body.lineKey,
      itemType: req.body.itemType,
      itemId: req.body.itemType === "INGREDIENT"
        ? req.body.ingredientId
        : req.body.productId,
      delta: Number(req.body.delta),
      unit: req.body.unit,
      reason: req.body.reason,
      isInitial: req.body.isInitial === true,
      createdBy: req.user._id,
    });

    return res.status(adjustment.status === "CONFIRMED" ? 200 : 202).json({
      success: true,
      adjustment,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode ? error.message : "Error al procesar el ajuste de stock",
      code: error.code,
    });
  }
};

const recover = async (req, res) => {
  try {
    const adjustment = await stockService.recoverAdjustment(req.params.operationId);
    return res.json({ success: true, adjustment });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.statusCode ? error.message : "Error al recuperar el ajuste",
      code: error.code,
    });
  }
};

const getAdjustments = async (req, res) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    const adjustments = await StockAdjustment.find(filter)
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(Number(req.query.limit) || 50, 1), 100))
      .populate("ingredient", "name unit")
      .populate("product", "name inventoryUnit")
      .lean();
    return res.json(adjustments);
  } catch (error) {
    return res.status(500).json({ error: "Error al consultar ajustes" });
  }
};

const getBalances = async (req, res) => {
  try {
    const filter = {};
    if (["INGREDIENT", "PRODUCT"].includes(req.query.itemType)) {
      filter.itemType = req.query.itemType;
    }
    const balances = await StockBalance.find(filter)
      .sort({ updatedAt: -1 })
      .limit(1000)
      .populate("ingredient", "name unit isActive")
      .populate("product", "name inventoryUnit isActive")
      .lean();
    return res.json(balances);
  } catch (error) {
    return res.status(500).json({ error: "Error al consultar saldos" });
  }
};

const getBalance = async (req, res) => {
  try {
    const { itemType, itemId } = req.params;
    if (!["INGREDIENT", "PRODUCT"].includes(itemType)) {
      return res.status(400).json({ error: "Tipo de artículo inválido" });
    }
    if (!mongoose.isValidObjectId(itemId)) {
      return res.status(400).json({ error: "Identificador de artículo inválido" });
    }

    const filter = itemType === "INGREDIENT"
      ? { itemType, ingredient: itemId }
      : { itemType, product: itemId };

    const balance = await StockBalance.findOne(filter)
      .populate("ingredient", "name unit isActive")
      .populate("product", "name inventoryUnit isActive")
      .lean();
    return res.json(balance || null);
  } catch (error) {
    return res.status(500).json({ error: "Error al consultar el saldo" });
  }
};

const getMovements = async (req, res) => {
  try {
    const filter = {};
    if (req.query.operationId) filter.operationId = req.query.operationId;
    if (["INGREDIENT", "PRODUCT"].includes(req.query.itemType)) {
      filter.itemType = req.query.itemType;
    }

    const movements = await StockMovement.find(filter)
      .sort({ effectiveAt: -1, createdAt: -1 })
      .limit(Math.min(Math.max(Number(req.query.limit) || 100, 1), 200))
      .populate("ingredient", "name unit")
      .populate("product", "name inventoryUnit")
      .populate("createdBy", "username")
      .lean();
    return res.json(movements);
  } catch (error) {
    return res.status(500).json({ error: "Error al consultar movimientos" });
  }
};


const getAlerts = async (req, res) => {
  try {
    const { Ingredient } = require("../models/ingredient");
    const { Product } = require("../models/product");
    const [ingredients, products] = await Promise.all([
      Ingredient.find({ isActive: { $ne: false }, minStock: { $gt: 0 } }).select("name unit minStock category").lean(),
      Product.find({ isActive: { $ne: false }, minStock: { $gt: 0 } }).select("name inventoryUnit minStock").lean(),
    ]);
    const balanceConditions = [];
    if (ingredients.length) {
      balanceConditions.push({ itemType: "INGREDIENT", ingredient: { $in: ingredients.map(item => item._id) } });
    }
    if (products.length) {
      balanceConditions.push({ itemType: "PRODUCT", product: { $in: products.map(item => item._id) } });
    }
    const balances = balanceConditions.length
      ? await StockBalance.find({ $or: balanceConditions }).select("itemType ingredient product quantity unit").lean()
      : [];
    const balanceByKey = new Map();
    for (const balance of balances) {
      const id = balance.itemType === "INGREDIENT" ? balance.ingredient : balance.product;
      if (id) balanceByKey.set(`${balance.itemType}:${String(id)}`, balance);
    }
    const alerts = [];
    for (const item of ingredients) {
      const balance = balanceByKey.get(`INGREDIENT:${String(item._id)}`);
      const quantity = Number(balance?.quantity || 0);
      if (quantity <= Number(item.minStock)) alerts.push({
        itemType: "INGREDIENT", itemId: item._id, name: item.name,
        category: item.category || "RAW_MATERIAL", quantity, minStock: item.minStock,
        unit: item.unit, missingBalance: !balance,
      });
    }
    for (const item of products) {
      const balance = balanceByKey.get(`PRODUCT:${String(item._id)}`);
      const quantity = Number(balance?.quantity || 0);
      if (quantity <= Number(item.minStock)) alerts.push({
        itemType: "PRODUCT", itemId: item._id, name: item.name,
        quantity, minStock: item.minStock, unit: item.inventoryUnit || "unidad",
        missingBalance: !balance,
      });
    }
    alerts.sort((a, b) => (a.quantity - a.minStock) - (b.quantity - b.minStock));
    return res.json({ count: alerts.length, alerts });
  } catch (error) {
    console.error("getStockAlerts:", error);
    return res.status(500).json({ error: "Error al consultar alertas de stock" });
  }
};

module.exports = {
  adjust,
  recover,
  getAdjustments,
  getBalances,
  getBalance,
  getMovements,
  getAlerts,
};
