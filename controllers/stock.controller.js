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
      .limit(200);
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
    const balances = await StockBalance.find(filter).sort({ updatedAt: -1 });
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

    const balance = await StockBalance.findOne(filter);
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
      .limit(500);
    return res.json(movements);
  } catch (error) {
    return res.status(500).json({ error: "Error al consultar movimientos" });
  }
};

module.exports = {
  adjust,
  recover,
  getAdjustments,
  getBalances,
  getBalance,
  getMovements,
};
