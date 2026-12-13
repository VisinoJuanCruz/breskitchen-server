const crypto = require("crypto");

const { Ingredient } = require("../models/ingredient");
const { Cake } = require("../models/cake");
const { StockAdjustment } = require("../models/stockAdjustment");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");
const { AuditEvent } = require("../models/auditEvent");

const LOCK_MS = 30 * 1000;
const EPSILON = 1e-9;

const roundQuantity = (quantity) =>
  Number((Number(quantity) + Number.EPSILON).toFixed(6));

const nearlyEqual = (left, right) =>
  Math.abs(Number(left) - Number(right)) <= EPSILON;

const canonicalPayload = (payload) => {
  const normalized = Object.fromEntries(
    Object.entries(payload)
      .filter(([, value]) => value !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [
        key,
        typeof value === "object" && value !== null ? String(value) : value,
      ]),
  );
  return JSON.stringify(normalized);
};

const getPayloadHash = (payload) =>
  crypto.createHash("sha256").update(canonicalPayload(payload)).digest("hex");

const isDuplicateKeyError = (error) => error?.code === 11000;

const itemKeyFilter = (itemType, itemId) =>
  itemType === "INGREDIENT"
    ? { itemType: "INGREDIENT", ingredient: itemId }
    : { itemType: "PRODUCT", product: itemId };

const getBalanceForItem = (itemType, itemId) =>
  StockBalance.findOne(itemKeyFilter(itemType, itemId));

const audit = async ({
  entityType,
  entityId,
  operationId,
  action,
  actor,
  changes,
}) => {
  await AuditEvent.create({
    entityType,
    entityId,
    operationId,
    action,
    actor,
    changes,
    performedAt: new Date(),
  });
};

const validateItem = async (itemType, itemId, unit) => {
  if (itemType === "INGREDIENT") {
    const ingredient = await Ingredient.findById(itemId);
    if (!ingredient || ingredient.isActive === false) {
      const error = new Error("Ingrediente inexistente o archivado");
      error.statusCode = 404;
      throw error;
    }
    if (ingredient.unit !== unit) {
      const error = new Error(
        "La unidad no coincide con la unidad canónica del ingrediente",
      );
      error.statusCode = 400;
      throw error;
    }
    return ingredient;
  }

  if (itemType === "PRODUCT") {
    const product = await Cake.findById(itemId);
    if (!product) {
      const error = new Error("Producto inexistente");
      error.statusCode = 404;
      throw error;
    }
    if (product.yieldUnit && product.yieldUnit !== unit) {
      const error = new Error(
        "La unidad no coincide con la unidad de inventario del producto",
      );
      error.statusCode = 400;
      throw error;
    }
    return product;
  }

  const error = new Error("Tipo de artículo inválido");
  error.statusCode = 400;
  throw error;
};

const setAdjustmentState = async (adjustmentId, update) => {
  await StockAdjustment.updateOne({ _id: adjustmentId }, { $set: update });
};

const unlockBalance = async (balance, operationId) => {
  if (!balance?._id) return;
  await StockBalance.updateOne(
    { _id: balance._id, processingOperationId: operationId },
    { $set: { processingOperationId: null, processingExpiresAt: null } },
  );
};

const acquireBalanceLock = async ({ itemType, itemId, operationId, unit }) => {
  const baseFilter = itemKeyFilter(itemType, itemId);
  let balance = await getBalanceForItem(itemType, itemId);

  if (!balance) {
    try {
      balance = await StockBalance.findOneAndUpdate(
        baseFilter,
        {
          $setOnInsert: {
            itemType,
            ...(itemType === "INGREDIENT"
              ? { ingredient: itemId, product: null }
              : { product: itemId, ingredient: null }),
            quantity: 0,
            unit,
            version: 0,
          },
          $set: {
            processingOperationId: operationId,
            processingExpiresAt: new Date(Date.now() + LOCK_MS),
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      balance = await getBalanceForItem(itemType, itemId);

      if (!balance) {
        throw Object.assign(
          new Error("No se pudo recuperar el saldo creado concurrentemente"),
          {
            statusCode: 409,
            code: "STOCK_BALANCE_RACE",
          },
        );
      }

      if (balance.unit !== unit) {
        throw Object.assign(
          new Error(
            "La unidad no coincide con la unidad de inventario del artículo",
          ),
          {
            statusCode: 400,
          },
        );
      }

      const now = new Date();
      if (
        balance.processingOperationId &&
        balance.processingOperationId !== operationId &&
        balance.processingExpiresAt &&
        balance.processingExpiresAt > now
      ) {
        throw Object.assign(
          new Error("El artículo está siendo procesado por otra operación"),
          {
            statusCode: 409,
            code: "STOCK_ITEM_BUSY",
          },
        );
      }

      balance = await StockBalance.findOneAndUpdate(
        {
          ...baseFilter,
          version: balance.version,
          $or: [
            { processingOperationId: null },
            { processingOperationId: operationId },
            { processingExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            processingOperationId: operationId,
            processingExpiresAt: new Date(Date.now() + LOCK_MS),
          },
        },
        { new: true },
      );

      if (!balance) {
        throw Object.assign(
          new Error("No se pudo bloquear el saldo creado concurrentemente"),
          {
            statusCode: 409,
            code: "STOCK_CONFLICT",
          },
        );
      }
    }
  } else {
    if (balance.unit !== unit) {
      const error = new Error(
        "La unidad no coincide con la unidad de inventario del artículo",
      );
      error.statusCode = 400;
      throw error;
    }

    const now = new Date();
    const lockOwner = balance.processingOperationId;
    const lockExpired =
      !balance.processingExpiresAt || balance.processingExpiresAt <= now;

    if (lockOwner && lockOwner !== operationId && !lockExpired) {
      const error = new Error(
        "El artículo está siendo procesado por otra operación",
      );
      error.statusCode = 409;
      error.code = "STOCK_ITEM_BUSY";
      throw error;
    }

    if (lockOwner && lockOwner !== operationId && lockExpired) {
      await reconcileExpiredLock(balance);
      balance = await getBalanceForItem(itemType, itemId);
      if (
        balance?.processingOperationId &&
        balance.processingOperationId !== operationId
      ) {
        const error = new Error("El bloqueo vencido no pudo reconciliarse");
        error.statusCode = 409;
        error.code = "STOCK_LOCK_NOT_RECONCILED";
        throw error;
      }
    }

    balance = await StockBalance.findOneAndUpdate(
      {
        ...baseFilter,
        version: balance.version,
        $or: [
          { processingOperationId: null },
          { processingOperationId: operationId },
          { processingExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          processingOperationId: operationId,
          processingExpiresAt: new Date(Date.now() + LOCK_MS),
        },
      },
      { new: true },
    );

    if (!balance) {
      const error = new Error(
        "No se pudo bloquear el artículo por concurrencia",
      );
      error.statusCode = 409;
      error.code = "STOCK_CONFLICT";
      throw error;
    }
  }

  if (!balance) {
    const error = new Error("No se pudo inicializar o bloquear el saldo");
    error.statusCode = 409;
    throw error;
  }

  return balance;
};

const movementMatchesAdjustment = (movement, adjustment, payloadHash) => {
  if (!movement) return false;
  if (movement.operationId !== adjustment.operationId) return false;
  if (movement.lineKey !== adjustment.lineKey) return false;
  if (!movement.payloadHash || movement.payloadHash !== payloadHash)
    return false;
  if (movement.itemType !== adjustment.itemType) return false;
  if (movement.delta !== adjustment.delta) return false;
  if (movement.unit !== adjustment.unit) return false;
  if (String(movement.createdBy) !== String(adjustment.createdBy)) return false;

  if (adjustment.itemType === "INGREDIENT") {
    return String(movement.ingredient) === String(adjustment.ingredient);
  }
  return String(movement.product) === String(adjustment.product);
};

const createPendingMovement = async ({ adjustment, payloadHash, balance }) => {
  const existing = await StockMovement.findOne({
    operationId: adjustment.operationId,
    lineKey: adjustment.lineKey,
  });

  if (existing) {
    if (!movementMatchesAdjustment(existing, adjustment, payloadHash)) {
      const error = new Error(
        "El movimiento existente no coincide con la operación original",
      );
      error.statusCode = 409;
      error.code = "MOVEMENT_CONFLICT";
      throw error;
    }
    return existing;
  }

  const quantityBefore = roundQuantity(balance.quantity);
  const quantityAfter = roundQuantity(quantityBefore + adjustment.delta);

  if (quantityAfter < -EPSILON) {
    const error = new Error("El ajuste produciría stock negativo");
    error.statusCode = 409;
    error.code = "NEGATIVE_STOCK";
    throw error;
  }

  try {
    return await StockMovement.create({
      operationId: adjustment.operationId,
      lineKey: adjustment.lineKey,
      payloadHash,
      itemType: adjustment.itemType,
      ...(adjustment.itemType === "INGREDIENT"
        ? { ingredient: adjustment.ingredient, product: null }
        : { product: adjustment.product, ingredient: null }),
      delta: adjustment.delta,
      quantityBefore,
      quantityAfter,
      balanceVersion: balance.version,
      unit: adjustment.unit,
      movementType: adjustment.isInitial ? "INITIAL_ADJUSTMENT" : "ADJUSTMENT",
      referenceType: "STOCK_ADJUSTMENT",
      referenceId: adjustment._id,
      reason: adjustment.reason,
      status: "PENDING",
      createdBy: adjustment.createdBy,
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const duplicate = await StockMovement.findOne({
      operationId: adjustment.operationId,
      lineKey: adjustment.lineKey,
    });
    if (
      !duplicate ||
      !movementMatchesAdjustment(duplicate, adjustment, payloadHash)
    ) {
      throw Object.assign(
        new Error(
          "El movimiento existente no coincide con la operación original",
        ),
        {
          statusCode: 409,
          code: "MOVEMENT_CONFLICT",
        },
      );
    }
    return duplicate;
  }
};

const applyBalanceAtomically = async ({ adjustment, movement, balance }) => {
  const itemFilter = itemKeyFilter(
    adjustment.itemType,
    adjustment.itemType === "INGREDIENT"
      ? adjustment.ingredient
      : adjustment.product,
  );

  const filter = {
    _id: balance._id,
    processingOperationId: adjustment.operationId,
    version: movement.balanceVersion,
    unit: movement.unit,
    ...itemFilter,
  };

  filter.$expr = {
    $eq: ["$quantity", movement.quantityBefore],
  };

  if (movement.delta < 0) {
    filter.$expr = {
      $and: [
        { $eq: ["$quantity", movement.quantityBefore] },
        { $gte: ["$quantity", -movement.delta] },
      ],
    };
  }

  const updated = await StockBalance.findOneAndUpdate(
    filter,
    {
      $set: { quantity: movement.quantityAfter },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) {
    const latest = await StockBalance.findById(balance._id);
    if (
      latest &&
      nearlyEqual(latest.quantity, movement.quantityAfter) &&
      latest.version === movement.balanceVersion + 1 &&
      latest.unit === movement.unit &&
      (!latest.processingOperationId ||
        latest.processingOperationId === adjustment.operationId)
    ) {
      return { applied: true, balance: latest, alreadyApplied: true };
    }

    if (
      latest &&
      nearlyEqual(latest.quantity, movement.quantityBefore) &&
      latest.version === movement.balanceVersion
    ) {
      return { applied: false, balance: latest, alreadyApplied: false };
    }

    const error = new Error(
      "El saldo cambió o la versión no coincide con el movimiento",
    );
    error.statusCode = 409;
    error.code = "STOCK_CONFLICT";
    throw error;
  }

  return { applied: true, balance: updated, alreadyApplied: false };
};

const markMovementStatus = async (movementId, fromStatus, toStatus) => {
  const allowed = {
    PENDING: ["BALANCE_APPLIED", "FAILED", "REVERSED"],
    BALANCE_APPLIED: ["CONFIRMED", "FAILED", "REVERSED"],
  };

  if (!allowed[fromStatus]?.includes(toStatus)) {
    const error = new Error(
      `Transición inválida de movimiento: ${fromStatus} -> ${toStatus}`,
    );
    error.statusCode = 409;
    throw error;
  }

  const updated = await StockMovement.findOneAndUpdate(
    { _id: movementId, status: fromStatus },
    { $set: { status: toStatus } },
    { new: true },
  );

  if (!updated) {
    const latest = await StockMovement.findById(movementId);
    if (latest?.status === toStatus) return latest;
    throw new Error("No se pudo aplicar la transición del movimiento");
  }

  return updated;
};

const verifyConfirmedState = async ({ adjustment, balance, movement }) => {
  if (!movement) return false;
  if (movement.status !== "CONFIRMED") return false;

  const latestBalance = await StockBalance.findById(balance._id);
  if (!latestBalance) return false;
  if (latestBalance.version !== movement.balanceVersion + 1) return false;
  if (!nearlyEqual(latestBalance.quantity, movement.quantityAfter))
    return false;
  if (latestBalance.processingOperationId === adjustment.operationId)
    return false;
  if (latestBalance.unit !== movement.unit) return false;

  return true;
};

const reconcileMovement = async ({
  adjustment,
  payloadHash,
  balance,
  movement,
}) => {
  if (!movementMatchesAdjustment(movement, adjustment, payloadHash)) {
    await setAdjustmentState(adjustment._id, { status: "FAILED" });
    throw Object.assign(
      new Error(
        "El movimiento existente no coincide con la operación original",
      ),
      {
        statusCode: 409,
        code: "MOVEMENT_CONFLICT",
      },
    );
  }

  if (movement.status === "CONFIRMED") {
    const valid = await verifyConfirmedState({ adjustment, balance, movement });
    if (!valid) {
      await setAdjustmentState(adjustment._id, { status: "FAILED" });
      throw Object.assign(
        new Error("Movimiento confirmado con saldo o versión inconsistente"),
        {
          statusCode: 409,
          code: "STOCK_CONFIRMED_INCONSISTENT",
        },
      );
    }

    await setAdjustmentState(adjustment._id, {
      status: "CONFIRMED",
      confirmedAt: adjustment.confirmedAt || new Date(),
    });
    await unlockBalance(balance, adjustment.operationId);
    return await StockAdjustment.findById(adjustment._id);
  }

  if (movement.status === "FAILED" || movement.status === "REVERSED") {
    await setAdjustmentState(adjustment._id, { status: "FAILED" });
    await unlockBalance(balance, adjustment.operationId);
    return await StockAdjustment.findById(adjustment._id);
  }

  const latestBalance = await StockBalance.findById(balance._id);
  if (!latestBalance) {
    await setAdjustmentState(adjustment._id, { status: "FAILED" });
    throw Object.assign(
      new Error("Saldo desaparecido durante la recuperación"),
      {
        statusCode: 409,
        code: "STOCK_INCONSISTENT",
      },
    );
  }

  if (
    nearlyEqual(latestBalance.quantity, movement.quantityBefore) &&
    latestBalance.version === movement.balanceVersion &&
    latestBalance.processingOperationId === adjustment.operationId
  ) {
    const result = await applyBalanceAtomically({
      adjustment,
      movement,
      balance: latestBalance,
    });

    if (!result.applied) {
      await setAdjustmentState(adjustment._id, { status: "FAILED" });
      throw Object.assign(
        new Error("El saldo no pudo aplicarse de forma segura"),
        {
          statusCode: 409,
          code: "STOCK_CONFLICT",
        },
      );
    }

    await markMovementStatus(movement._id, movement.status, "BALANCE_APPLIED");
    movement.status = "BALANCE_APPLIED";
  }

  const reconciledBalance = await StockBalance.findById(balance._id);

  if (
    movement.status === "PENDING" &&
    reconciledBalance &&
    nearlyEqual(reconciledBalance.quantity, movement.quantityAfter) &&
    reconciledBalance.version === movement.balanceVersion + 1 &&
    reconciledBalance.unit === movement.unit &&
    reconciledBalance.processingOperationId === adjustment.operationId
  ) {
    await markMovementStatus(movement._id, "PENDING", "BALANCE_APPLIED");
    movement.status = "BALANCE_APPLIED";
  }

  if (movement.status === "BALANCE_APPLIED") {
    if (
      !reconciledBalance ||
      !nearlyEqual(reconciledBalance.quantity, movement.quantityAfter) ||
      reconciledBalance.version !== movement.balanceVersion + 1 ||
      reconciledBalance.unit !== movement.unit ||
      reconciledBalance.processingOperationId !== adjustment.operationId
    ) {
      await markMovementStatus(movement._id, "BALANCE_APPLIED", "FAILED");
      await setAdjustmentState(adjustment._id, { status: "FAILED" });
      await unlockBalance(reconciledBalance || balance, adjustment.operationId);
      throw Object.assign(
        new Error("Movimiento aplicado con saldo o versión inconsistente"),
        {
          statusCode: 409,
          code: "STOCK_INCONSISTENT",
        },
      );
    }

    await markMovementStatus(movement._id, "BALANCE_APPLIED", "CONFIRMED");
    await setAdjustmentState(adjustment._id, {
      status: "CONFIRMED",
      confirmedAt: new Date(),
    });
    await unlockBalance(reconciledBalance, adjustment.operationId);

    await audit({
      entityType: "StockAdjustment",
      entityId: adjustment._id,
      operationId: adjustment.operationId,
      action: "CONFIRM",
      actor: adjustment.createdBy,
      changes: {
        movementId: movement._id,
        quantityBefore: movement.quantityBefore,
        quantityAfter: movement.quantityAfter,
        balanceVersion: reconciledBalance.version,
      },
    });

    return await StockAdjustment.findById(adjustment._id);
  }

  await setAdjustmentState(adjustment._id, { status: "FAILED" });
  await unlockBalance(reconciledBalance || balance, adjustment.operationId);
  throw Object.assign(new Error("Estado de movimiento no recuperable"), {
    statusCode: 409,
    code: "STOCK_RECOVERY_FAILED",
  });
};

async function reconcileExpiredLock(balance) {
  if (!balance?.processingOperationId) return;
  const adjustment = await StockAdjustment.findOne({
    operationId: balance.processingOperationId,
  });
  if (!adjustment) {
    throw Object.assign(new Error("Bloqueo vencido sin operación asociada"), {
      statusCode: 409,
      code: "STOCK_LOCK_WITHOUT_OPERATION",
    });
  }
  await processAdjustment(adjustment);
}

async function processAdjustment(adjustment) {
  let balance = null;

  try {
    if (!adjustment.ingredient && !adjustment.product) {
      throw Object.assign(
        new Error("La operación no contiene un artículo válido"),
        { statusCode: 400 },
      );
    }

    const itemId =
      adjustment.itemType === "INGREDIENT"
        ? adjustment.ingredient
        : adjustment.product;

    await validateItem(adjustment.itemType, itemId, adjustment.unit);

    // Una operación confirmada solamente se verifica.
    // No debe adquirir nuevamente el bloqueo.
    if (adjustment.status === "CONFIRMED") {
      const confirmedBalance = await getBalanceForItem(
        adjustment.itemType,
        itemId,
      );

      const movement = await StockMovement.findOne({
        operationId: adjustment.operationId,
        lineKey: adjustment.lineKey,
      });

      if (!confirmedBalance || !movement) {
        throw Object.assign(
          new Error("Movimiento confirmado con saldo o versión inconsistente"),
          {
            statusCode: 409,
            code: "STOCK_CONFIRMED_INCONSISTENT",
          },
        );
      }

      const valid = await verifyConfirmedState({
        adjustment,
        balance: confirmedBalance,
        movement,
      });

      if (!valid) {
        throw Object.assign(
          new Error("Movimiento confirmado con saldo o versión inconsistente"),
          {
            statusCode: 409,
            code: "STOCK_CONFIRMED_INCONSISTENT",
          },
        );
      }

      return adjustment;
    }

    // Para operaciones no confirmadas, adquirir el bloqueo una sola vez.
    balance = await acquireBalanceLock({
      itemType: adjustment.itemType,
      itemId,
      operationId: adjustment.operationId,
      unit: adjustment.unit,
    });

    await setAdjustmentState(adjustment._id, { status: "CONFIRMING" });

    const payloadHash = adjustment.payloadHash;

    const movement = await createPendingMovement({
      adjustment,
      payloadHash,
      balance,
    });

    return await reconcileMovement({
      adjustment,
      payloadHash,
      balance,
      movement,
    });
  } catch (error) {
    if (balance) {
      await unlockBalance(balance, adjustment.operationId);

      try {
        const movement = await StockMovement.findOne({
          operationId: adjustment.operationId,
          lineKey: adjustment.lineKey,
        });

        if (movement?.status === "PENDING") {
          const reconciled = await StockBalance.findById(balance._id);

          if (
            reconciled &&
            nearlyEqual(reconciled.quantity, movement.quantityAfter) &&
            reconciled.version === movement.balanceVersion + 1 &&
            reconciled.unit === movement.unit &&
            (!reconciled.processingOperationId ||
              reconciled.processingOperationId === adjustment.operationId)
          ) {
            await markMovementStatus(
              movement._id,
              "PENDING",
              "BALANCE_APPLIED",
            );
          }
        }
      } catch (recoveryError) {
        await setAdjustmentState(adjustment._id, { status: "FAILED" });
      }

      if (
        [
          "NEGATIVE_STOCK",
          "MOVEMENT_CONFLICT",
          "STOCK_CONFIRMED_INCONSISTENT",
          "STOCK_INCONSISTENT",
        ].includes(error.code)
      ) {
        await setAdjustmentState(adjustment._id, { status: "FAILED" });
      } else if (adjustment.status !== "CONFIRMED") {
        await setAdjustmentState(adjustment._id, { status: "CONFIRMING" });
      }
    } else if (adjustment.status !== "CONFIRMED") {
      await setAdjustmentState(adjustment._id, { status: "FAILED" });
    }

    throw error;
  }
}

const normalizePayload = (input) => {
  const operationId =
    typeof input.operationId === "string" ? input.operationId.trim() : "";
  const lineKey =
    typeof input.lineKey === "string"
      ? input.lineKey.trim()
      : "stock-adjustment";
  const itemType =
    typeof input.itemType === "string" ? input.itemType.trim() : "";
  const itemId =
    input.itemType === "INGREDIENT" ? input.ingredientId : input.productId;
  const delta = roundQuantity(input.delta);
  const unit = typeof input.unit === "string" ? input.unit.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const isInitial = input.isInitial === true;
  const createdBy = input.createdBy ? String(input.createdBy) : "";

  return {
    operationId,
    lineKey,
    itemType,
    itemId: itemId ? String(itemId) : "",
    delta,
    unit,
    reason,
    isInitial,
    createdBy,
  };
};

const createAdjustment = async (input) => {
  const payload = normalizePayload(input);

  if (
    !payload.operationId ||
    !payload.lineKey ||
    !payload.itemId ||
    !payload.reason ||
    !payload.createdBy
  ) {
    const error = new Error(
      "operationId, lineKey, artículo, motivo y createdBy son obligatorios",
    );
    error.statusCode = 400;
    throw error;
  }

  if (!Number.isFinite(payload.delta) || nearlyEqual(payload.delta, 0)) {
    const error = new Error("El ajuste debe ser un número distinto de cero");
    error.statusCode = 400;
    throw error;
  }

  await validateItem(payload.itemType, payload.itemId, payload.unit);

  const payloadHash = getPayloadHash(payload);
  let adjustment = await StockAdjustment.findOne({
    operationId: payload.operationId,
  });

  if (adjustment) {
    if (adjustment.payloadHash !== payloadHash) {
      const error = new Error(
        "El operationId ya fue utilizado con un payload distinto",
      );
      error.statusCode = 409;
      error.code = "OPERATION_ID_CONFLICT";
      throw error;
    }
    adjustment.ingredient =
      adjustment.ingredient ||
      (payload.itemType === "INGREDIENT" ? payload.itemId : null);
    adjustment.product =
      adjustment.product ||
      (payload.itemType === "PRODUCT" ? payload.itemId : null);
    adjustment.lineKey = adjustment.lineKey || payload.lineKey;
    return processAdjustment(adjustment);
  }

  const balance = await getBalanceForItem(payload.itemType, payload.itemId);
  const existingMovement = await StockMovement.findOne({
    itemType: payload.itemType,
    ...(payload.itemType === "INGREDIENT"
      ? { ingredient: payload.itemId }
      : { product: payload.itemId }),
  });

  if (payload.isInitial) {
    if (payload.delta < 0) {
      const error = new Error("El stock inicial no puede ser negativo");
      error.statusCode = 400;
      throw error;
    }
    if (balance || existingMovement) {
      const error = new Error(
        "El stock inicial ya fue registrado para este artículo",
      );
      error.statusCode = 409;
      throw error;
    }
  }

  try {
    adjustment = await StockAdjustment.create({
      operationId: payload.operationId,
      lineKey: payload.lineKey,
      itemType: payload.itemType,
      ...(payload.itemType === "INGREDIENT"
        ? { ingredient: payload.itemId, product: null }
        : { product: payload.itemId, ingredient: null }),
      delta: payload.delta,
      unit: payload.unit,
      reason: payload.reason,
      isInitial: payload.isInitial,
      payloadHash,
      status: "PENDING",
      createdBy: payload.createdBy,
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    adjustment = await StockAdjustment.findOne({
      operationId: payload.operationId,
    });
    if (!adjustment || adjustment.payloadHash !== payloadHash) {
      throw Object.assign(
        new Error("El operationId ya fue utilizado con un payload distinto"),
        {
          statusCode: 409,
          code: "OPERATION_ID_CONFLICT",
        },
      );
    }
  }

  return processAdjustment(adjustment);
};

const recoverAdjustment = async (operationId) => {
  const normalizedOperationId =
    typeof operationId === "string" ? operationId.trim() : "";
  if (!normalizedOperationId) {
    const error = new Error("operationId es obligatorio");
    error.statusCode = 400;
    throw error;
  }

  const adjustment = await StockAdjustment.findOne({
    operationId: normalizedOperationId,
  });
  if (!adjustment) {
    const error = new Error("Operación de ajuste inexistente");
    error.statusCode = 404;
    throw error;
  }

  return processAdjustment(adjustment);
};

const calculateStockResult = (quantityBefore, delta) => {
  const quantityAfter = roundQuantity(Number(quantityBefore) + Number(delta));
  if (quantityAfter < -EPSILON) {
    throw Object.assign(new Error("El ajuste produciría stock negativo"), {
      statusCode: 409,
    });
  }
  return { quantityBefore: roundQuantity(quantityBefore), quantityAfter };
};

const getRecoveryState = (currentQuantity, quantityBefore, quantityAfter) => {
  if (nearlyEqual(currentQuantity, quantityAfter)) return "ALREADY_APPLIED";
  if (nearlyEqual(currentQuantity, quantityBefore)) return "NOT_APPLIED";
  return "INCONSISTENT";
};

const canAcquireLock = (balance, operationId, now = new Date()) => {
  if (!balance?.processingOperationId) return "AVAILABLE";
  if (balance.processingOperationId === operationId) return "SAME_OPERATION";
  if (!balance.processingExpiresAt || balance.processingExpiresAt <= now)
    return "EXPIRED";
  return "BUSY";
};

module.exports = {
  createAdjustment,
  recoverAdjustment,
  getPayloadHash,
  canonicalPayload,
  normalizePayload,
  roundQuantity,
  nearlyEqual,
  LOCK_MS,
  calculateStockResult,
  getRecoveryState,
  canAcquireLock,
};
