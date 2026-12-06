const express = require("express");
const upload = require("../middleware/upload");

const {
  getAll,
  getAllAdmin,
  getAllOfer,
  updateOne,
  updateOnePrice,
  getOne,
  deleteOne,
  createOne,
} = require("../controllers/cake.controller");
const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");
const {
  createCakeValidators,
  updateCakeValidators,
  updateCakePriceValidators,
  getCakeByIdValidators,
  deleteCakeValidators,
  handleValidationErrors,
} = require("../middleware/validators");
const router = express.Router();
const requireImage = require("../middleware/requireImage");
const parseRecipeData = require("../middleware/parseRecipeData");
const requireAdmin = requireRole("ADMIN");

// Rutas públicas.
router.get("/", getAll);
router.get("/ofer", getAllOfer);

// Rutas administrativas.
router.get("/admin/all", authMiddleware, requireAdmin, getAllAdmin);

router.post(
  "/",
  authMiddleware,
  requireAdmin,
  upload.single("image"),
  parseRecipeData,
  requireImage,
  createCakeValidators,
  handleValidationErrors,
  createOne,
);

// Rutas específicas primero para evitar ambigüedades de resolución.
router.put(
  "/updatePrice/:id",
  authMiddleware,
  requireAdmin,
  updateCakePriceValidators,
  handleValidationErrors,
  updateOnePrice,
);

// Ruta para actualizar una receta por su ID.
router.put(
  "/:id",
  authMiddleware,
  requireAdmin,
  upload.single("image"),
  parseRecipeData,
  updateCakeValidators,
  handleValidationErrors,
  updateOne,
);

// En tu archivo de rutas en el backend (puede variar según tu estructura de archivos)
router.get("/:id", authMiddleware, requireAdmin, getCakeByIdValidators, handleValidationErrors, getOne);

// Ruta para eliminar una receta por su ID
router.delete(
  "/:id",
  authMiddleware,
  requireAdmin,
  deleteCakeValidators,
  handleValidationErrors,
  deleteOne,
);

module.exports = router;
