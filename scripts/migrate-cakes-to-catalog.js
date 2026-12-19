
require("dotenv").config();

const mongoose = require("mongoose");

const { Cake } = require("../models/cake");
const { Ingredient } = require("../models/ingredient");
const { Category } = require("../models/category");
const { Product } = require("../models/product");
const { Recipe } = require("../models/recipe");
const { RecipeVersion } = require("../models/recipeVersion");

// Compatibilidad con ambos nombres posibles del archivo del modelo.
let RecipeOutput;

try {
  ({ RecipeOutput } = require("../models/recipeOutput"));
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") {
    throw error;
  }

  ({ RecipeOutput } = require("../models/recipOutput"));
}

const APPLY = process.argv.includes("--apply");
const MIGRATE_RECIPES = process.argv.includes("--migrate-recipes");

const VALID_UNITS = ["kg", "g", "l", "ml", "unidad"];

const VALID_OUTPUT_UNITS = [
  "unidad",
  "porción",
  "kg",
  "g",
  "docena",
];

const VALID_STAGES = [
  "masa",
  "bizcochuelo",
  "relleno",
  "salsa",
  "cobertura",
  "decoracion",
  "terminacion",
  "otro",
  "default",
];

// --------------------------------------------------
// Utilidades
// --------------------------------------------------

function normalizeCategory(value) {
  const name =
    String(value || "Sin categoría").trim() || "Sin categoría";

  const normalizedName = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const slug =
    normalizedName
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "sin-categoria";

  return {
    name,
    normalizedName,
    slug,
  };
}

function getObjectId(value) {
  if (!value) return null;

  const id = value._id || value;

  return mongoose.Types.ObjectId.isValid(id)
    ? String(id)
    : null;
}

function isValidNumber(value) {
  return (
    value !== null &&
    value !== undefined &&
    value !== "" &&
    Number.isFinite(Number(value))
  );
}

function canConvertUnits(from, to) {
  if (from === to) return true;

  const compatiblePairs = [
    ["g", "kg"],
    ["kg", "g"],
    ["ml", "l"],
    ["l", "ml"],
  ];

  return compatiblePairs.some(
    ([source, target]) => source === from && target === to,
  );
}

// Mantiene exactamente la compatibilidad utilizada por el
// cálculo de costos anterior:
//
// - Ingrediente comprado en kg: la receta se interpreta en g.
// - Para las demás unidades: se utiliza la unidad del ingrediente.
//
// Si la receta ya tiene quantityUnit, esa unidad tiene prioridad.
function getLegacyRecipeUnit(ingredient) {
  const ingredientUnit = ingredient.unit || "kg";

  return ingredientUnit === "kg"
    ? "g"
    : ingredientUnit;
}

function getRecipeUnit(item, ingredient) {
  return item.quantityUnit || getLegacyRecipeUnit(ingredient);
}

function getCakeYield(cake) {
  return {
    quantity:
      cake.yieldQuantity !== undefined &&
      cake.yieldQuantity !== null
        ? Number(cake.yieldQuantity)
        : 1,

    unit: cake.yieldUnit || "unidad",

    name: cake.yieldName || "",
  };
}

function compareIds(a, b) {
  if (!a || !b) return false;

  return String(a) === String(b);
}

function logError(errors, message) {
  errors.push(message);
  console.error(`  [ERROR] ${message}`);
}

function logWarning(warnings, message) {
  warnings.push(message);
  console.warn(`  [AVISO] ${message}`);
}

// --------------------------------------------------
// Conexión
// --------------------------------------------------

async function connectDatabase() {
  const required = [
    "USERDATABASE",
    "PASSWORDDATABASE",
    "MONGODB_DATABASE",
  ];

  const missing = required.filter(
    (key) => !process.env[key]?.trim(),
  );

  if (missing.length) {
    throw new Error(
      `Faltan variables de entorno: ${missing.join(", ")}`,
    );
  }

  const uri =
    `mongodb+srv://${encodeURIComponent(process.env.USERDATABASE)}` +
    `:${encodeURIComponent(process.env.PASSWORDDATABASE)}` +
    `@breskitchencluster.hqmk53c.mongodb.net/${encodeURIComponent(process.env.MONGODB_DATABASE)}`;

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 15000,
  });
}

// --------------------------------------------------
// Proceso principal
// --------------------------------------------------

async function main() {
  await connectDatabase();

  console.log("\n=== MIGRACIÓN CAKES → CATALOG ===");
  console.log(`Modo: ${APPLY ? "APLICAR CAMBIOS" : "SIMULACIÓN"}`);
  console.log("Conexión establecida.\n");

  // --------------------------------------------------
  // 1. Cargar datos existentes
  // --------------------------------------------------

  const allCakes = await Cake.find({}).lean();

  const existingCategories = await Category.find({}).lean();
  const existingProducts = await Product.find({}).lean();
  const existingRecipes = await Recipe.find({}).lean();

  const productsByIdForEligibility = new Map(existingProducts.map((product) => [String(product._id), product]));
  const productsByLegacyIdForEligibility = new Map(existingProducts.filter((product) => product.legacyCakeId).map((product) => [String(product.legacyCakeId), product]));
  const ambiguousCakeLinks = [];
  const cakes = allCakes.filter((cake) => {
    const id = String(cake._id);
    const byId = productsByIdForEligibility.get(id);
    const byLegacy = productsByLegacyIdForEligibility.get(id);
    if (byId && byLegacy && String(byId._id) !== String(byLegacy._id)) {
      ambiguousCakeLinks.push(`${cake.name || id} (${id})`);
      return false;
    }
    if (byId && byId.legacyCakeId && String(byId.legacyCakeId) !== id) {
      ambiguousCakeLinks.push(`${cake.name || id} (${id}): el Product con el mismo _id apunta a otro Cake`);
      return false;
    }
    return Boolean(byLegacy || byId);
  });

  const errors = [];
  const warnings = [];
  if (ambiguousCakeLinks.length) {
    throw new Error(`Hay asociaciones ambiguas entre Cake y Product: ${ambiguousCakeLinks.join("; ")}. No se aplicaron cambios.`);
  }
  console.log(`Cakes históricos sin Product asociado (se omiten): ${allCakes.length - cakes.length}`);

  const categoryMap = new Map();
  const ingredientIds = new Set();

  console.log(`Cakes encontrados: ${cakes.length}`);

  // --------------------------------------------------
  // 2. Validar Cakes y preparar categorías
  // --------------------------------------------------

  for (const cake of cakes) {
    const cakeId = String(cake._id);

    console.log(`\nProducto: ${cake.name || "(sin nombre)"}`);
    console.log(`  ID: ${cakeId}`);

    const category = normalizeCategory(cake.category);

    if (!categoryMap.has(category.normalizedName)) {
      categoryMap.set(category.normalizedName, category);
    }

    console.log(`  Categoría: ${category.name}`);

    if (!cake.name?.trim()) {
      logError(errors, `${cakeId}: nombre vacío.`);
    }

    if (
      !isValidNumber(cake.price) ||
      Number(cake.price) < 0
    ) {
      logError(errors, `${cake.name}: precio inválido.`);
    }

    if (
      !isValidNumber(cake.discountRate ?? 0) ||
      Number(cake.discountRate ?? 0) < 0 ||
      Number(cake.discountRate ?? 0) > 100
    ) {
      logError(errors, `${cake.name}: discountRate inválido.`);
    }

    if (!Array.isArray(cake.ingredients)) {
      logError(
        errors,
        `${cake.name}: ingredients no es un array.`,
      );
      continue;
    }

    const yieldData = getCakeYield(cake);

    if (
      !isValidNumber(yieldData.quantity) ||
      yieldData.quantity <= 0
    ) {
      logError(
        errors,
        `${cake.name}: yieldQuantity inválido (${yieldData.quantity}).`,
      );
    }

    if (!VALID_OUTPUT_UNITS.includes(yieldData.unit)) {
      logError(
        errors,
        `${cake.name}: yieldUnit inválida (${yieldData.unit}).`,
      );
    }

    console.log(`  Rendimiento: ${yieldData.quantity} ${yieldData.unit}`);

    if (cake.ingredients.length === 0) {
      console.log("  Ingredientes: 0 (producto sin receta)");
    } else {
      console.log(`  Ingredientes: ${cake.ingredients.length}`);
    }

    for (const [index, item] of cake.ingredients.entries()) {
      const ingredientId = getObjectId(item.ingredient);

      if (!ingredientId) {
        logError(
          errors,
          `${cake.name}: ingrediente ${index + 1} tiene una referencia inválida.`,
        );
        continue;
      }

      ingredientIds.add(ingredientId);

      if (
        !isValidNumber(item.quantity) ||
        Number(item.quantity) < 0
      ) {
        logError(
          errors,
          `${cake.name}: cantidad inválida en ingrediente ${ingredientId}.`,
        );
      }

      if (
        item.quantityUnit &&
        !VALID_UNITS.includes(item.quantityUnit)
      ) {
        logError(
          errors,
          `${cake.name}: unidad inválida (${item.quantityUnit}) en ingrediente ${ingredientId}.`,
        );
      }

      if (!item.quantityUnit) {
        logWarning(
          warnings,
          `${cake.name}: ingrediente ${ingredientId} no tiene quantityUnit. Se conservará la compatibilidad anterior.`,
        );
      }

      if (
        item.stage &&
        !VALID_STAGES.includes(item.stage)
      ) {
        logError(
          errors,
          `${cake.name}: etapa inválida (${item.stage}) en ingrediente ${ingredientId}.`,
        );
      }
    }
  }

  // --------------------------------------------------
  // 3. Validar ingredientes y unidades
  // --------------------------------------------------

  const ingredients = await Ingredient.find({
    _id: { $in: [...ingredientIds] },
  })
    .select("_id name unit isActive")
    .lean();

  const ingredientMap = new Map(
    ingredients.map((ingredient) => [
      String(ingredient._id),
      ingredient,
    ]),
  );

  for (const cake of cakes) {
    for (const item of cake.ingredients || []) {
      const ingredientId = getObjectId(item.ingredient);

      if (!ingredientId) continue;

      const ingredient = ingredientMap.get(ingredientId);

      if (!ingredient) {
        logError(
          errors,
          `${cake.name}: no existe el ingrediente ${ingredientId}.`,
        );
        continue;
      }

      const ingredientUnit = ingredient.unit || "kg";

      if (!VALID_UNITS.includes(ingredientUnit)) {
        logError(
          errors,
          `${cake.name}: ${ingredient.name} tiene una unidad de compra inválida (${ingredient.unit}).`,
        );
        continue;
      }

      if (ingredient.isActive === false) {
        logWarning(
          warnings,
          `${cake.name}: el ingrediente ${ingredient.name} está archivado.`,
        );
      }

      const recipeUnit = getRecipeUnit(item, ingredient);

      if (!VALID_UNITS.includes(recipeUnit)) {
        logError(
          errors,
          `${cake.name}: unidad de receta inválida (${recipeUnit}) para ${ingredient.name}.`,
        );
        continue;
      }

      if (!canConvertUnits(recipeUnit, ingredientUnit)) {
        logError(
          errors,
          `${cake.name}: no se puede convertir ${recipeUnit} a ${ingredientUnit} para ${ingredient.name}.`,
        );
      }
    }
  }

  // --------------------------------------------------
  // 4. Validar categorías y conflictos de slug
  // --------------------------------------------------

  const existingCategoryByName = new Map(
    existingCategories.map((category) => [
      category.normalizedName,
      category,
    ]),
  );

  const existingCategoryBySlug = new Map(
    existingCategories.map((category) => [
      category.slug,
      category,
    ]),
  );

  const plannedSlugs = new Map();

  for (const category of categoryMap.values()) {
    const previous = plannedSlugs.get(category.slug);

    if (
      previous &&
      previous.normalizedName !== category.normalizedName
    ) {
      logError(
        errors,
        `Conflicto de slug entre "${previous.name}" y "${category.name}".`,
      );
    }

    plannedSlugs.set(category.slug, category);

    const existingBySlug = existingCategoryBySlug.get(
      category.slug,
    );

    const existingByName = existingCategoryByName.get(
      category.normalizedName,
    );

    if (
      existingBySlug &&
      !existingByName &&
      existingBySlug.normalizedName !== category.normalizedName
    ) {
      logError(
        errors,
        `El slug "${category.slug}" ya pertenece a otra categoría.`,
      );
    }
  }

  // --------------------------------------------------
  // 5. Validar conflictos con productos existentes
  // --------------------------------------------------

  const productsById = new Map(
    existingProducts.map((product) => [
      String(product._id),
      product,
    ]),
  );

  const productsByLegacyId = new Map(
    existingProducts
      .filter((product) => product.legacyCakeId)
      .map((product) => [
        String(product.legacyCakeId),
        product,
      ]),
  );

  for (const cake of cakes) {
    const id = String(cake._id);

    const productById = productsById.get(id);
    const productByLegacyId = productsByLegacyId.get(id);

    if (
      productById &&
      productById.legacyCakeId &&
      !compareIds(productById.legacyCakeId, cake._id)
    ) {
      logError(
        errors,
        `${cake.name}: ya existe un Product con el mismo _id pero sin la referencia legacy esperada. Revisar manualmente.`,
      );
    }

    if (
      productByLegacyId &&
      !compareIds(productByLegacyId._id, cake._id)
    ) {
      logError(
        errors,
        `${cake.name}: legacyCakeId ya está asociado a otro Product.`,
      );
    }
  }

  // --------------------------------------------------
  // 6. Validar recetas existentes
  // --------------------------------------------------

  const recipesByLegacyId = new Map(
    existingRecipes
      .filter((recipe) => recipe.legacyCakeId)
      .map((recipe) => [
        String(recipe.legacyCakeId),
        recipe,
      ]),
  );

  // --------------------------------------------------
  // 7. Informe de simulación
  // --------------------------------------------------

  const cakesWithRecipes = cakes.filter(
    (cake) =>
      Array.isArray(cake.ingredients) &&
      cake.ingredients.length > 0,
  );

  const cakesWithoutRecipes = cakes.filter(
    (cake) =>
      !Array.isArray(cake.ingredients) ||
      cake.ingredients.length === 0,
  );

  console.log("\n\n=== RESUMEN DE VALIDACIÓN ===");

  console.log(`Cakes encontrados: ${cakes.length}`);
  console.log(`Categorías distintas: ${categoryMap.size}`);
  console.log(`Ingredientes referenciados: ${ingredientIds.size}`);
  console.log(`Ingredientes encontrados: ${ingredients.length}`);

  console.log(`Productos existentes: ${existingProducts.length}`);

  console.log(
    `Cakes vinculados a un Product: ${cakes.filter((cake) => productsById.has(String(cake._id)) || productsByLegacyId.has(String(cake._id))).length}`,
  );

  console.log(`Recetas candidatas: ${cakesWithRecipes.length}`);
  console.log(`Productos sin receta: ${cakesWithoutRecipes.length}`);

  console.log(`Errores: ${errors.length}`);
  console.log(`Advertencias: ${warnings.length}`);

  if (warnings.length) {
    console.log("\n=== ADVERTENCIAS ===");

    warnings.forEach((warning) => {
      console.log(`  [AVISO] ${warning}`);
    });
  }

  if (errors.length) {
    console.log("\n=== ERRORES ===");

    errors.forEach((error) => {
      console.log(`  [ERROR] ${error}`);
    });

    throw new Error(
      "La validación encontró errores. No se aplicaron cambios.",
    );
  }

  // --------------------------------------------------
  // 8. Finalizar si es simulación
  // --------------------------------------------------

  if (!APPLY) {
    console.log("\nValidación correcta.");
    console.log("No se modificó ninguna colección.");
    console.log("La migración de recetas queda pendiente; no ejecutar una migración de escritura en esta etapa.");

    return;
  }

  if (!MIGRATE_RECIPES) {
    console.log("\nLa migración de recetas está diferida hasta terminar la implementación del nuevo modelo.");
    console.log("No se modificó ninguna colección.");
    return;
  }

  throw new Error("La migración de recetas está deshabilitada en esta entrega. Primero debe cerrarse el modelo RecipeVariant/RecipeOutput y diseñarse la conversión histórica. No se aplicó ningún cambio.");

  // No se crean Products ni categorías durante esta migración.
  // El catálogo vigente ya está representado por Product; aquí solo se
  // preparan recetas de Cakes que tengan una asociación inequívoca.

  // --------------------------------------------------
  // 11. Migrar recetas, versiones y salidas
  // --------------------------------------------------

  console.log("\n=== MIGRANDO RECETAS ===");

  let recipesCreated = 0;
  let recipesReused = 0;

  let versionsCreated = 0;
  let versionsReused = 0;

  let outputsCreated = 0;
  let outputsReused = 0;

  for (const cake of cakes) {
    if (
      !Array.isArray(cake.ingredients) ||
      !cake.ingredients.length
    ) {
      console.log(
        `  [SIN RECETA] ${cake.name}: se conserva únicamente como Product.`,
      );

      continue;
    }

    // Buscar o crear Recipe.
    let recipe = await Recipe.findOne({
      legacyCakeId: cake._id,
    });

    if (!recipe) {
      recipe = await Recipe.create({
        name: cake.name,
        description: cake.description || "",
        currentVersion: 1,
        legacyCakeId: cake._id,
      });

      recipesCreated++;

      console.log(`  [RECETA CREADA] ${cake.name}`);
    } else {
      recipesReused++;

      console.log(`  [RECETA EXISTENTE] ${cake.name}`);
    }

    // Buscar o crear RecipeVersion.
    let version = await RecipeVersion.findOne({
      recipe: recipe._id,
      versionNumber: 1,
    });

    if (!version) {
      const versionIngredients = cake.ingredients.map(
        (item) => {
          const ingredientId = getObjectId(item.ingredient);

          const subdocumentId = getObjectId(item._id);

          return {
            ...(subdocumentId
              ? { _id: subdocumentId }
              : {}),

            ingredient: ingredientId,

            quantity: Number(item.quantity),

            // No completar unidades ausentes.
            // El servicio de costos seguirá aplicando
            // la compatibilidad de recetas antiguas.
            ...(item.quantityUnit
              ? { quantityUnit: item.quantityUnit }
              : {}),

            stage: item.stage || "default",
          };
        },
      );

      version = await RecipeVersion.create({
        recipe: recipe._id,
        versionNumber: 1,
        ingredients: versionIngredients,
        changeNote: "Migración inicial desde Cake",
      });

      versionsCreated++;

      console.log(`  [VERSIÓN CREADA] ${cake.name}`);
    } else {
      versionsReused++;

      console.log(`  [VERSIÓN EXISTENTE] ${cake.name}`);
    }

    // Buscar o crear RecipeOutput.
    const linkedProduct = await Product.findOne({
      $or: [{ legacyCakeId: cake._id }, { _id: cake._id }],
    });
    if (!linkedProduct) throw new Error(`No se pudo resolver el Product asociado a ${cake.name}.`);

    const existingOutput = await RecipeOutput.findOne({
      recipeVersion: version._id,
      product: linkedProduct._id,
    });

    if (!existingOutput) {
      const yieldData = getCakeYield(cake);

      await RecipeOutput.create({
        recipeVersion: version._id,
        product: linkedProduct._id,
        quantity: yieldData.quantity,
        unit: yieldData.unit,
        name: yieldData.name,
      });

      outputsCreated++;

      console.log(`  [SALIDA CREADA] ${cake.name}`);
    } else {
      outputsReused++;

      console.log(`  [SALIDA EXISTENTE] ${cake.name}`);
    }
  }

  // --------------------------------------------------
  // 12. Resumen final
  // --------------------------------------------------

  console.log("\n=== MIGRACIÓN FINALIZADA ===");

  console.log(`Cakes históricos omitidos: ${allCakes.length - cakes.length}`);

  console.log(`Recetas creadas: ${recipesCreated}`);
  console.log(`Recetas reutilizadas: ${recipesReused}`);

  console.log(`Versiones creadas: ${versionsCreated}`);
  console.log(`Versiones reutilizadas: ${versionsReused}`);

  console.log(`Salidas creadas: ${outputsCreated}`);
  console.log(`Salidas reutilizadas: ${outputsReused}`);

  console.log("\nLa colección Cakes no fue modificada ni eliminada.");
  console.log("No se modificó el inventario.");
  console.log("No se modificaron los ingredientes.");
}

// --------------------------------------------------
// Ejecución y cierre
// --------------------------------------------------

main()
  .catch((error) => {
    console.error("\nError en la migración:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });
