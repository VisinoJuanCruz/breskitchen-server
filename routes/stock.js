const express = require("express");

const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");
const {
  stockAdjustValidators,
  getStockBalanceValidators,
  recoverStockAdjustmentValidators,
  handleValidationErrors,
} = require("../middleware/validators");
const {
  adjust,
  recover,
  getAdjustments,
  getBalances,
  getBalance,
  getMovements,
  getAlerts,
} = require("../controllers/stock.controller");

const router = express.Router();
const requireAdmin = requireRole("ADMIN");

router.post(
  "/adjustments",
  authMiddleware,
  requireAdmin,
  stockAdjustValidators,
  handleValidationErrors,
  adjust,
);

router.post(
  "/adjustments/:operationId/recover",
  authMiddleware,
  requireAdmin,
  recoverStockAdjustmentValidators,
  handleValidationErrors,
  recover,
);

router.get("/adjustments", authMiddleware, requireAdmin, getAdjustments);
router.get("/balances", authMiddleware, requireAdmin, getBalances);
router.get("/alerts", authMiddleware, requireAdmin, getAlerts);
router.get(
  "/balances/:itemType/:itemId",
  authMiddleware,
  requireAdmin,
  getStockBalanceValidators,
  handleValidationErrors,
  getBalance,
);
router.get("/movements", authMiddleware, requireAdmin, getMovements);

module.exports = router;
