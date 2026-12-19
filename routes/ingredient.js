const express = require("express");
const {
  getAll,
  createOne,
  updateOne,
  updateMinStock,
  updateOnePrice,
  updateOneName,
  archiveOne,
  restoreOne,
  getPriceHistory,
  deleteOne,
} = require("../controllers/ingredient.controller");
const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");
const {
  createIngredientValidators,
  updateIngredientPriceValidators,
  updateIngredientNameValidators,
  deleteIngredientValidators,
  handleValidationErrors,
} = require("../middleware/validators");

const router = express.Router();
const requireAdmin = requireRole("ADMIN");

router.get("/", authMiddleware, requireAdmin, getAll);
router.post("/", authMiddleware, requireAdmin, createIngredientValidators, handleValidationErrors, createOne);

router.put("/:id/min-stock", authMiddleware, requireAdmin, updateMinStock);

router.get("/:id/price-history", authMiddleware, requireAdmin, getPriceHistory);
router.patch("/:id/archive", authMiddleware, requireAdmin, archiveOne);
router.patch("/:id/restore", authMiddleware, requireAdmin, restoreOne);

router.put("/updatePrice/:id", authMiddleware, requireAdmin, updateIngredientPriceValidators, handleValidationErrors, updateOnePrice);
router.put("/updateName/:id", authMiddleware, requireAdmin, updateIngredientNameValidators, handleValidationErrors, updateOneName);
router.put("/:id", authMiddleware, requireAdmin, handleValidationErrors, updateOne);
router.delete("/:id", authMiddleware, requireAdmin, deleteIngredientValidators, handleValidationErrors, deleteOne);

module.exports = router;
