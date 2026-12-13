
require("dotenv").config();

const mongoose = require("mongoose");

mongoose.set("autoIndex", false);

const { RecipeVersion } = require("../models/recipeVersion");
const { RecipeVariant } = require("../models/recipeVariant");
const { RecipeOutput } = require("../models/recipeOutput");

const APPLY_CHANGES = process.argv.includes("--apply");

const buildMongoUri = () => {
  const requiredVariables = [
    "USERDATABASE",
    "PASSWORDDATABASE",
    "MONGODB_DATABASE",
  ];

  const missing = requiredVariables.filter(
    (variable) => !process.env[variable]?.trim(),
  );

  if (missing.length) {
    throw new Error(
      `Faltan variables de entorno: ${missing.join(", ")}`,
    );
  }

  return (
    `mongodb+srv://${process.env.USERDATABASE}:${process.env.PASSWORDDATABASE}` +
    `@breskitchencluster.hqmk53c.mongodb.net/${process.env.MONGODB_DATABASE}`
  );
};

const id = (value) => value?.toString();

const migrate = async () => {
  try {
    await mongoose.connect(buildMongoUri(), {
      autoIndex: false,
    });

    console.log("\n========================================");
    console.log("MIGRACIÓN DE RECIPE VARIANTS");
    console.log("========================================");

    console.log(
      APPLY_CHANGES
        ? "\nMODO: APLICAR CAMBIOS"
        : "\nMODO: SIMULACIÓN (SIN ESCRITURAS)",
    );

    const versions = await RecipeVersion.find({})
      .select("_id recipe versionNumber")
      .lean();

    const variants = await RecipeVariant.find({}).lean();

    const outputs = await RecipeOutput.find({}).lean();

    const versionIds = new Set(versions.map((v) => id(v._id)));

    // Validaciones previas: no se escribe nada si hay inconsistencias.
    const invalidOutputs = outputs.filter(
      (output) =>
        !output.recipeVersion ||
        !versionIds.has(id(output.recipeVersion)),
    );

    if (invalidOutputs.length) {
      throw new Error(
        `Hay ${invalidOutputs.length} rendimientos sin una versión válida. Abortando.`,
      );
    }

    const variantsByVersion = new Map();

    for (const variant of variants) {
      const versionId = id(variant.recipeVersion);

      if (!variantsByVersion.has(versionId)) {
        variantsByVersion.set(versionId, []);
      }

      variantsByVersion.get(versionId).push(variant);
    }

    const plan = [];

    for (const version of versions) {
      const versionId = id(version._id);
      const versionVariants = variantsByVersion.get(versionId) || [];

      const defaults = versionVariants.filter(
        (variant) => variant.isDefault,
      );

      if (defaults.length > 1) {
        throw new Error(
          `La versión ${versionId} tiene múltiples variantes predeterminadas.`,
        );
      }

      const versionOutputs = outputs.filter(
        (output) => id(output.recipeVersion) === versionId,
      );

      const pendingOutputs = versionOutputs.filter(
        (output) => !output.recipeVariant,
      );

      const assignedOutputs = versionOutputs.filter(
        (output) => output.recipeVariant,
      );

      // Esta migración inicial solo contempla versiones sin variantes.
      if (!defaults.length && versionVariants.length > 0) {
        throw new Error(
          `La versión ${versionId} tiene variantes pero ninguna predeterminada. Revisar manualmente.`,
        );
      }

      if (assignedOutputs.length && !defaults.length) {
        throw new Error(
          `La versión ${versionId} tiene rendimientos asignados pero no tiene variante predeterminada.`,
        );
      }

      if (assignedOutputs.some(
        (output) => !versionVariants.some(
          (variant) => id(variant._id) === id(output.recipeVariant),
        ),
      )) {
        throw new Error(
          `La versión ${versionId} tiene rendimientos asociados a variantes de otra versión.`,
        );
      }

      if (pendingOutputs.length && defaults.length === 0) {
        plan.push({
          version,
          variant: null,
          outputs: pendingOutputs,
          createVariant: true,
        });
      } else if (pendingOutputs.length && defaults.length === 1) {
        plan.push({
          version,
          variant: defaults[0],
          outputs: pendingOutputs,
          createVariant: false,
        });
      }
    }

    const pendingCount = plan.reduce(
      (total, item) => total + item.outputs.length,
      0,
    );

    console.log("\nRESUMEN");
    console.log("------------------------------");
    console.log(`Versiones encontradas: ${versions.length}`);
    console.log(`Variantes existentes: ${variants.length}`);
    console.log(`Rendimientos encontrados: ${outputs.length}`);
    console.log(`Versiones que necesitan variante: ${plan.filter((p) => p.createVariant).length}`);
    console.log(`Rendimientos que se asociarán: ${pendingCount}`);

    console.log("\nPLAN DE MIGRACIÓN");
    console.log("------------------------------");

    for (const item of plan) {
      console.log({
        recipeVersion: id(item.version._id),
        versionNumber: item.version.versionNumber,
        variant: item.createVariant
          ? "Se creará Original"
          : item.variant.name,
        outputsToAssign: item.outputs.length,
      });
    }

    if (!APPLY_CHANGES) {
      console.log("\nSIMULACIÓN FINALIZADA.");
      console.log("No se modificó ningún documento.");
      console.log("\nPara aplicar la migración ejecutá:");
      console.log("node scripts/migrateRecipeVariants.js --apply");
      return;
    }

    if (pendingCount === 0 && plan.length === 0) {
      console.log("\nNo hay cambios pendientes.");
      return;
    }

    // La escritura se ejecuta dentro de una transacción.
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        for (const item of plan) {
          let variant = item.variant;

          if (item.createVariant) {
            const [createdVariant] = await RecipeVariant.create(
              [
                {
                  recipeVersion: item.version._id,
                  name: "Original",
                  description: "Variante original migrada automáticamente.",
                  ingredients: [],
                  isDefault: true,
                  isActive: true,
                },
              ],
              { session },
            );

            variant = createdVariant;
          }

          const outputIds = item.outputs.map((output) => output._id);

          const result = await RecipeOutput.updateMany(
            {
              _id: { $in: outputIds },
              recipeVersion: item.version._id,
              recipeVariant: { $exists: false },
            },
            {
              $set: { recipeVariant: variant._id },
            },
            { session },
          );

          if (result.modifiedCount !== outputIds.length) {
            throw new Error(
              `No se pudieron asociar todos los rendimientos de la versión ${id(item.version._id)}.`,
            );
          }
        }
      });
    } finally {
      await session.endSession();
    }

    console.log("\nDocumentos migrados correctamente.");

    // Verificación posterior a la escritura.
    const remainingOutputs = await RecipeOutput.countDocuments({
      $or: [
        { recipeVariant: { $exists: false } },
        { recipeVariant: null },
      ],
    });

    const missingDefaults = await RecipeVariant.aggregate([
      {
        $match: { isDefault: true },
      },
      {
        $group: {
          _id: "$recipeVersion",
          count: { $sum: 1 },
        },
      },
      {
        $match: { count: { $gt: 1 } },
      },
    ]);

    console.log("\nVERIFICACIÓN");
    console.log("------------------------------");
    console.log(`Rendimientos sin variante: ${remainingOutputs}`);
    console.log(`Versiones con múltiples variantes predeterminadas: ${missingDefaults.length}`);

    if (remainingOutputs !== 0 || missingDefaults.length !== 0) {
      throw new Error(
        "La verificación posterior detectó inconsistencias. No continúes con nuevas escrituras.",
      );
    }

    // Crear explícitamente el índice compuesto nuevo.
    await RecipeOutput.collection.createIndex(
      { recipeVariant: 1, product: 1 },
      {
        unique: true,
        name: "recipeVariant_1_product_1",
      },
    );

    console.log("\nÍndice compuesto nuevo verificado/creado.");
    console.log("El índice legado de recipeVersion se conserva.");
    console.log("\nMIGRACIÓN FINALIZADA CORRECTAMENTE.");
  } catch (error) {
    console.error("\nERROR EN LA MIGRACIÓN:");
    console.error(error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

migrate();
