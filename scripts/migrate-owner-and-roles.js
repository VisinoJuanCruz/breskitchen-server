/**
 * Migración segura de roles de usuario.
 *
 * Por defecto realiza únicamente una simulación (dry-run).
 * Para aplicar cambios:
 *   OWNER_USERNAME="nombre-del-propietario" node scripts/migrate-owner-and-roles.js --apply
 */

require("dotenv").config();

const mongoose = require("mongoose");

const applyChanges = process.argv.includes("--apply");
const ownerUsername = process.env.OWNER_USERNAME?.trim();

const buildMongoUri = () => {
  const {
    USERDATABASE,
    PASSWORDDATABASE,
    MONGODB_DATABASE,
  } = process.env;

  if (!USERDATABASE || !PASSWORDDATABASE || !MONGODB_DATABASE) {
    return null;
  }

  return `mongodb+srv://${USERDATABASE}:${PASSWORDDATABASE}@breskitchencluster.hqmk53c.mongodb.net/${MONGODB_DATABASE}`;
};

async function runMigration() {
  if (!ownerUsername) {
    console.error("Falta OWNER_USERNAME. No se modificaron datos.");
    process.exitCode = 1;
    return;
  }

  const mongoUri = buildMongoUri();

  if (!mongoUri) {
    console.error("Falta una configuración válida de MongoDB. No se modificaron datos.");
    process.exitCode = 1;
    return;
  }

  try {
    await mongoose.connect(mongoUri);

    const usersCollection = mongoose.connection.db.collection("Users");
    const totalUsers = await usersCollection.countDocuments({});

    const ownerMatches = await usersCollection
      .find({ username: ownerUsername })
      .toArray();

    if (ownerMatches.length !== 1) {
      console.error(
        `El propietario debe coincidir exactamente con un usuario. Coincidencias encontradas: ${ownerMatches.length}. No se modificaron datos.`,
      );
      process.exitCode = 1;
      return;
    }

    const missingRole = await usersCollection.countDocuments({
      $or: [{ role: { $exists: false } }, { role: null }],
    });

    const missingActiveState = await usersCollection.countDocuments({
      $or: [{ isActive: { $exists: false } }, { isActive: null }],
    });

    const missingAuthVersion = await usersCollection.countDocuments({
      $or: [{ authVersion: { $exists: false } }, { authVersion: null }],
    });

    console.log(`Usuarios encontrados: ${totalUsers}`);
    console.log(`Usuarios sin rol: ${missingRole}`);
    console.log(`Usuarios sin estado activo: ${missingActiveState}`);
    console.log(`Usuarios sin authVersion: ${missingAuthVersion}`);
    console.log(`Propietario identificado por nombre exacto: ${ownerUsername}`);

    if (!applyChanges) {
      console.log("Modo dry-run: no se modificaron datos. Usá --apply para continuar.");
      return;
    }

    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        await usersCollection.updateMany(
          {},
          [
            {
              $set: {
                role: { $cond: [{ $in: ["$role", ["ADMIN", "USER"]] }, "$role", "USER"] },
                isActive: { $ifNull: ["$isActive", true] },
                authVersion: { $ifNull: ["$authVersion", 0] },
              },
            },
          ],
          { session },
        );

        const ownerUpdate = await usersCollection.updateOne(
          { username: ownerUsername },
          {
            $set: {
              role: "ADMIN",
              isActive: true,
            },
          },
          { session },
        );

        if (ownerUpdate.matchedCount !== 1) {
          throw new Error("No se pudo asignar el rol propietario de forma inequívoca.");
        }
      });
    } finally {
      await session.endSession();
    }

    console.log("Migración aplicada: usuarios normalizados y propietario asignado como ADMIN.");
  } catch (error) {
    console.error("La migración falló:", error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

runMigration();
