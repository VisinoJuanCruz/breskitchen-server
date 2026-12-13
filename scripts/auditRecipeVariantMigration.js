
require("dotenv").config();

const mongoose = require("mongoose");

// Evita que Mongoose intente crear índices automáticamente.
mongoose.set("autoIndex", false);

const { RecipeVersion } = require("../models/recipeVersion");
const { RecipeVariant } = require("../models/recipeVariant");
const { RecipeOutput } = require("../models/recipeOutput");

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

const id = (value) => (value ? value.toString() : null);

const auditMigration = async () => {
  try {
    await mongoose.connect(buildMongoUri(), {
      autoIndex: false,
    });

    console.log("\n========================================");
    console.log("AUDITORÍA DE MIGRACIÓN DE RECIPE VARIANTS");
    console.log("========================================\n");

    const [versions, variants, outputs] = await Promise.all([
      RecipeVersion.find({})
        .select("_id recipe versionNumber")
        .lean(),

      RecipeVariant.find({})
        .select("_id recipeVersion name isDefault isActive")
        .lean(),

      RecipeOutput.find({})
        .select("_id recipeVariant recipeVersion product quantity unit")
        .lean(),
    ]);

    const versionIds = new Set(versions.map((v) => id(v._id)));
    const variantIds = new Set(variants.map((v) => id(v._id)));

    const variantsByVersion = new Map();
    const outputsByVersion = new Map();

    for (const variant of variants) {
      const versionId = id(variant.recipeVersion);

      if (!variantsByVersion.has(versionId)) {
        variantsByVersion.set(versionId, []);
      }

      variantsByVersion.get(versionId).push(variant);
    }

    for (const output of outputs) {
      const versionId = id(output.recipeVersion);

      if (versionId) {
        if (!outputsByVersion.has(versionId)) {
          outputsByVersion.set(versionId, []);
        }

        outputsByVersion.get(versionId).push(output);
      }
    }

    const versionsWithoutDefault = [];
    const versionsWithMultipleDefaults = [];

    for (const version of versions) {
      const versionId = id(version._id);
      const versionVariants = variantsByVersion.get(versionId) || [];
      const defaults = versionVariants.filter((v) => v.isDefault);

      if (defaults.length === 0) {
        versionsWithoutDefault.push(versionId);
      }

      if (defaults.length > 1) {
        versionsWithMultipleDefaults.push(versionId);
      }
    }

    const legacyOutputs = outputs.filter(
      (output) => !output.recipeVariant && output.recipeVersion,
    );

    const outputsWithoutReferences = outputs.filter(
      (output) => !output.recipeVariant && !output.recipeVersion,
    );

    const outputsWithUnknownVersion = outputs.filter(
      (output) =>
        output.recipeVersion &&
        !versionIds.has(id(output.recipeVersion)),
    );

    const outputsWithUnknownVariant = outputs.filter(
      (output) =>
        output.recipeVariant &&
        !variantIds.has(id(output.recipeVariant)),
    );

    const outputsWithMismatchedReferences = outputs.filter((output) => {
      if (!output.recipeVariant || !output.recipeVersion) {
        return false;
      }

      const variant = variants.find(
        (v) => id(v._id) === id(output.recipeVariant),
      );

      return (
        variant &&
        id(variant.recipeVersion) !== id(output.recipeVersion)
      );
    });

    const versionsWithoutOutputs = versions.filter(
      (version) => !outputsByVersion.has(id(version._id)),
    );

    console.log("RESUMEN GENERAL");
    console.log("------------------------------");
    console.log(`Versiones de recetas: ${versions.length}`);
    console.log(`Variantes existentes: ${variants.length}`);
    console.log(`Rendimientos existentes: ${outputs.length}`);

    console.log("\nESTADO DE LA MIGRACIÓN");
    console.log("------------------------------");
    console.log(`Rendimientos pendientes de asignar: ${legacyOutputs.length}`);
    console.log(`Rendimientos sin referencias: ${outputsWithoutReferences.length}`);
    console.log(`Versiones sin variante predeterminada: ${versionsWithoutDefault.length}`);
    console.log(`Versiones con múltiples variantes predeterminadas: ${versionsWithMultipleDefaults.length}`);
    console.log(`Rendimientos con versión inexistente: ${outputsWithUnknownVersion.length}`);
    console.log(`Rendimientos con variante inexistente: ${outputsWithUnknownVariant.length}`);
    console.log(`Rendimientos con referencias inconsistentes: ${outputsWithMismatchedReferences.length}`);
    console.log(`Versiones sin rendimientos: ${versionsWithoutOutputs.length}`);

    console.log("\nDETALLE POR VERSIÓN");
    console.log("------------------------------");

    for (const version of versions) {
      const versionId = id(version._id);
      const versionVariants = variantsByVersion.get(versionId) || [];
      const versionOutputs = outputsByVersion.get(versionId) || [];

      console.log({
        versionId,
        recipeId: id(version.recipe),
        versionNumber: version.versionNumber,
        variants: versionVariants.length,
        defaultVariants: versionVariants.filter((v) => v.isDefault).length,
        outputs: versionOutputs.length,
        pendingOutputs: versionOutputs.filter(
          (o) => !o.recipeVariant,
        ).length,
      });
    }

    console.log("\nDETALLES DE POSIBLES PROBLEMAS");
    console.log("------------------------------");

    console.log("Versiones sin variante predeterminada:");
    console.log(versionsWithoutDefault);

    console.log("\nRendimientos sin referencias:");
    console.log(outputsWithoutReferences.map((o) => id(o._id)));

    console.log("\nRendimientos con versión inexistente:");
    console.log(outputsWithUnknownVersion.map((o) => id(o._id)));

    console.log("\nRendimientos con variante inexistente:");
    console.log(outputsWithUnknownVariant.map((o) => id(o._id)));

    console.log("\nRendimientos con referencias inconsistentes:");
    console.log(outputsWithMismatchedReferences.map((o) => id(o._id)));

    console.log("\n========================================");
    console.log("AUDITORÍA FINALIZADA. NO SE MODIFICARON DATOS.");
    console.log("========================================\n");
  } catch (error) {
    console.error("Error durante la auditoría:", error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

auditMigration();
