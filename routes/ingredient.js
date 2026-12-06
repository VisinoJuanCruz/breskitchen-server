const express = require("express");
const {
  getAll,
  createOne,
  updateOne,
  updateOnePrice,
  updateOneName,
  archiveOne,
  restoreOne,
  getPriceHistory,
  deleteOne,
} = require("../controllers/ingredient.controller");
const authMiddleware = require("../middleware/auth");
const {
  createIngredientValidators,
  updateIngredientPriceValidators,
  updateIngredientNameValidators,
  deleteIngredientValidators,
  handleValidationErrors,
} = require("../middleware/validators");

const router = express.Router();

router.get("/", authMiddleware, getAll);
router.post("/", authMiddleware, createIngredientValidators, handleValidationErrors, createOne);

router.get("/:id/price-history", authMiddleware, getPriceHistory);
router.patch("/:id/archive", authMiddleware, archiveOne);
router.patch("/:id/restore", authMiddleware, restoreOne);

router.put("/updatePrice/:id", authMiddleware, updateIngredientPriceValidators, handleValidationErrors, updateOnePrice);
router.put("/updateName/:id", authMiddleware, updateIngredientNameValidators, handleValidationErrors, updateOneName);
router.put("/:id", authMiddleware, handleValidationErrors, updateOne);
router.delete("/:id", authMiddleware, deleteIngredientValidators, handleValidationErrors, deleteOne);

module.exports = router;
