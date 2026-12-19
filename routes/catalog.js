const express = require("express");
const upload = require("../middleware/upload");
const requireImage = require("../middleware/requireImage");
const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");

const productsController = require("../controllers/catalog.products.controller");
const recipesController = require("../controllers/catalog.controller");

const router = express.Router();

const admin = [authMiddleware, requireRole("ADMIN")];

// ======================================================
// CATEGORÍAS
// ======================================================

// Lectura pública.
router.get("/categories", productsController.listCategories);

// Lectura administrativa, incluye archivadas.
router.get(
  "/categories/admin/all",
  ...admin,
  productsController.listCategoriesAdmin,
);

// Escritura administrativa.
router.post("/categories", ...admin, productsController.createCategory);

router.put("/categories/:id", ...admin, productsController.updateCategory);

router.patch(
  "/categories/:id/status",
  ...admin,
  productsController.updateCategoryStatus,
);

// ======================================================
// PRODUCTOS
// ======================================================

// Lectura pública.
router.get("/products", productsController.listProducts);

// Lectura administrativa, incluye archivados.
router.get(
  "/products/admin/all",
  ...admin,
  productsController.listProductsAdmin,
);

// Importante: esta ruta debe estar después de admin/all.
router.get("/products/:id", productsController.getProduct);

// Crear producto: requiere una imagen.
router.post(
  "/products",
  ...admin,
  upload.single("image"),
  requireImage,
  productsController.createProduct,
);

// Editar producto: la imagen es opcional.
router.put(
  "/products/:id",
  ...admin,
  upload.single("image"),
  productsController.updateProduct,
);
router.put("/products/:id/min-stock", ...admin, productsController.updateProductMinStock);
router.patch(
  "/products/:id/status",
  ...admin,
  productsController.updateProductStatus,
);

// ======================================================
// RECETAS
// Se conserva el controlador existente.
// No se modifica su implementación en esta entrega.
// ======================================================

router.get("/recipes", ...admin, recipesController.listRecipes);
router.get("/recipes/:id", ...admin, recipesController.getRecipe);

router.post("/recipes", ...admin, recipesController.createRecipe);

router.post(
  "/recipes/:id/versions",
  ...admin,
  recipesController.createRecipeVersion,
);

module.exports = router;
