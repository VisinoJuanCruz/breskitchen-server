const crypto = require("crypto");

const { Ingredient } = require("../models/ingredient");
const { Product } = require("../models/product");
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

const canonicalize = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    if (typeof value.toHexString === "function") return value.toHexString();
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
};

const canonicalPayload = (payload) => JSON.stringify(canonicalize(payload));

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
  const eventKey = `${entityType}:${entityId}:${operationId}:${action}`;

  try {
    return await AuditEvent.create({
      eventKey,
      entityType,
      entityId,
      operationId,
      action,
      actor,
      changes,
      performedAt: new Date(),
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const existingEvent = await AuditEvent.findOne({ eventKey });

    if (existingEvent) return existingEvent;

    throw error;
  }
};

const auditConfirmedAdjustment = async ({ adjustment, movement }) => {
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
      balanceVersion: movement.balanceVersion + 1,
    },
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
    const product = await Product.findOne({ _id: itemId, isActive: true });
    if (!product) {
      const error = new Error("Producto inexistente");
      error.statusCode = 404;
      throw error;
    }
    if ((product.inventoryUnit || "unidad") !== unit) {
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
  const nextStatus = update.status;
  const transitions = {
    PENDING: ["CONFIRMING", "FAILED", "CANCELLED"],
    CONFIRMING: ["CONFIRMED", "FAILED"],
    CONFIRMED: [],
    FAILED: [],
    CANCELLED: [],
  };

  const current = await StockAdjustment.findById(adjustmentId);
  if (!current) throw new Error("No existe el ajuste de stock");

  if (!nextStatus || nextStatus === current.status) {
    if (["CONFIRMED", "FAILED", "CANCELLED"].includes(current.status))
      return current;
    const sameStateUpdated = await StockAdjustment.findOneAndUpdate(
      { _id: adjustmentId, status: current.status },
      { $set: update },
      { new: true },
    );
    return sameStateUpdated || current;
  }

  // Los estados terminales nunca se degradan ni se reabren automáticamente.
  if (!transitions[current.status]?.includes(nextStatus)) {
    if (["CONFIRMED", "FAILED", "CANCELLED"].includes(current.status))
      return current;
    throw Object.assign(
      new Error(
        `Transición inválida de ajuste: ${current.status} -> ${nextStatus}`,
      ),
      { statusCode: 409, code: "ADJUSTMENT_STATE_CONFLICT" },
    );
  }

  const updated = await StockAdjustment.findOneAndUpdate(
    { _id: adjustmentId, status: current.status },
    { $set: update },
    { new: true },
  );
  if (updated) return updated;

  const latest = await StockAdjustment.findById(adjustmentId);
  if (latest?.status === nextStatus) return latest;
  if (["CONFIRMED", "FAILED", "CANCELLED"].includes(latest?.status))
    return latest;
  throw Object.assign(
    new Error("Conflicto concurrente al actualizar el ajuste"),
    {
      statusCode: 409,
      code: "ADJUSTMENT_STATE_CONFLICT",
    },
  );
};

const unlockBalance = async (balance, operationId) => {
  if (!balance?._id) return;
  const filter = {
    _id: balance._id,
    processingOperationId: operationId,
    processingAttemptId: balance.processingAttemptId || null,
  };
  await StockBalance.updateOne(filter, {
    $set: {
      processingOperationId: null,
      processingAttemptId: null,
      processingExpiresAt: null,
    },
  });
};

const acquireBalanceLock = async ({
  itemType,
  itemId,
  operationId,
  attemptId,
  unit,
  recovery = false,
}) => {
  const baseFilter = itemKeyFilter(itemType, itemId);
  let balance = await getBalanceForItem(itemType, itemId);

  if (!balance) {
    try {
      balance = await StockBalance.create({
        itemType,
        ...(itemType === "INGREDIENT"
          ? { ingredient: itemId, product: null }
          : { product: itemId, ingredient: null }),
        quantity: 0,
        unit,
        version: 0,
        processingOperationId: operationId,
        processingAttemptId: attemptId,
        processingExpiresAt: new Date(Date.now() + LOCK_MS),
      });
      return balance;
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
    }
  }

  if (balance.unit !== unit) {
    throw Object.assign(
      new Error(
        "La unidad no coincide con la unidad de inventario del artículo",
      ),
      { statusCode: 400, code: "STOCK_UNIT_MISMATCH" },
    );
  }

  const now = new Date();
  const lockOwner = balance.processingOperationId;
  const lockExpired =
    !balance.processingExpiresAt || balance.processingExpiresAt <= now;

  if (lockOwner && lockOwner !== operationId && !lockExpired) {
    throw Object.assign(
      new Error("El artículo está siendo procesado por otra operación"),
      {
        statusCode: 409,
        code: "STOCK_ITEM_BUSY",
      },
    );
  }

  if (lockOwner && lockOwner !== operationId && lockExpired) {
    await reconcileExpiredLock(balance);
    balance = await getBalanceForItem(itemType, itemId);
    if (balance?.processingOperationId) {
      throw Object.assign(
        new Error("El bloqueo vencido no pudo reconciliarse"),
        {
          statusCode: 409,
          code: "STOCK_LOCK_NOT_RECONCILED",
        },
      );
    }
  } else if (lockOwner === operationId) {
    if (!recovery) {
      throw Object.assign(new Error("La operación ya está siendo procesada"), {
        statusCode: 409,
        code: "STOCK_ITEM_BUSY",
      });
    }

    // La recuperación conserva el attemptId original.
    // El movimiento puede depender de ese identificador para validar
    // que el saldo ya fue aplicado por esta operación.
    const recoveredLock = await StockBalance.findOneAndUpdate(
      {
        _id: balance._id,
        version: balance.version,
        processingOperationId: operationId,
        processingAttemptId: balance.processingAttemptId ?? null,
      },
      {
        $set: {
          processingOperationId: operationId,
          processingAttemptId: balance.processingAttemptId || attemptId,
          processingExpiresAt: new Date(Date.now() + LOCK_MS),
        },
      },
      { new: true },
    );

    if (!recoveredLock) {
      throw Object.assign(
        new Error("No se pudo recuperar el bloqueo de la operación"),
        { statusCode: 409, code: "STOCK_LOCK_LOST" },
      );
    }

    return recoveredLock;
  }

  const lockTime = new Date();
  const locked = await StockBalance.findOneAndUpdate(
    {
      ...baseFilter,
      version: balance.version,
      $or: [
        { processingOperationId: null },
        { processingOperationId: { $exists: false } },
        { processingExpiresAt: null },
        { processingExpiresAt: { $lte: lockTime } },
      ],
    },
    {
      $set: {
        processingOperationId: operationId,
        processingAttemptId: attemptId,
        processingExpiresAt: new Date(Date.now() + LOCK_MS),
      },
    },
    { new: true },
  );

  if (!locked) {
    throw Object.assign(
      new Error("No se pudo bloquear el artículo por concurrencia"),
      {
        statusCode: 409,
        code: "STOCK_CONFLICT",
      },
    );
  }
  return locked;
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
  if (movement.reason !== adjustment.reason) return false;
  if (
    movement.movementType !==
    (adjustment.isInitial ? "INITIAL_ADJUSTMENT" : "ADJUSTMENT")
  )
    return false;
  if (movement.referenceType !== "STOCK_ADJUSTMENT") return false;
  if (String(movement.referenceId) !== String(adjustment._id)) return false;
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
    processingAttemptId: balance.processingAttemptId,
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
      latest.processingOperationId === adjustment.operationId &&
      latest.processingAttemptId === balance.processingAttemptId
    ) {
      return { applied: true, balance: latest, alreadyApplied: true };
    }

    if (
      latest &&
      nearlyEqual(latest.quantity, movement.quantityBefore) &&
      latest.version === movement.balanceVersion &&
      latest.processingOperationId === adjustment.operationId &&
      latest.processingAttemptId === balance.processingAttemptId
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
  if (!movement || movement.status !== "CONFIRMED") return false;
  if (!movementMatchesAdjustment(movement, adjustment, adjustment.payloadHash))
    return false;
  if (
    !Number.isFinite(movement.quantityBefore) ||
    !Number.isFinite(movement.quantityAfter) ||
    !Number.isFinite(movement.balanceVersion) ||
    movement.balanceVersion < 0 ||
    !Number.isFinite(movement.delta)
  )
    return false;
  if (
    !nearlyEqual(
      roundQuantity(movement.quantityBefore + movement.delta),
      movement.quantityAfter,
    )
  )
    return false;
  if (movement.unit !== adjustment.unit) return false;

  const latestBalance = await StockBalance.findById(balance._id).lean();
  if (!latestBalance || latestBalance.unit !== movement.unit) return false;

  const itemFilter = itemKeyFilter(
    movement.itemType,
    movement.itemType === "INGREDIENT" ? movement.ingredient : movement.product,
  );
  const history = await StockMovement.find({
    ...itemFilter,
    status: "CONFIRMED",
    balanceVersion: { $gte: movement.balanceVersion },
  })
    .sort({ balanceVersion: 1, createdAt: 1, _id: 1 })
    .lean();

  let expectedVersion = movement.balanceVersion;
  let expectedQuantity = movement.quantityBefore;
  let foundCurrentMovement = false;

  for (const entry of history) {
    if (entry.balanceVersion !== expectedVersion) return false;
    if (!nearlyEqual(entry.quantityBefore, expectedQuantity)) return false;
    if (
      !nearlyEqual(
        roundQuantity(entry.quantityBefore + entry.delta),
        entry.quantityAfter,
      )
    )
      return false;
    if (entry.unit !== movement.unit) return false;

    if (String(entry._id) === String(movement._id)) foundCurrentMovement = true;
    expectedQuantity = entry.quantityAfter;
    expectedVersion += 1;
  }

  return (
    foundCurrentMovement &&
    expectedVersion === latestBalance.version &&
    nearlyEqual(expectedQuantity, latestBalance.quantity)
  );
};

const reconcileMovement = async ({
  adjustment,
  payloadHash,
  balance,
  movement,
}) => {
  if (!movementMatchesAdjustment(movement, adjustment, payloadHash)) {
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
    const valid = await verifyConfirmedState({
      adjustment,
      balance,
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

    await setAdjustmentState(adjustment._id, {
      status: "CONFIRMED",
      confirmedAt: adjustment.confirmedAt || new Date(),
    });

    // Garantizar que la auditoría exista incluso durante una recuperación.
    await auditConfirmedAdjustment({ adjustment, movement });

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
    throw Object.assign(
      new Error("Saldo desaparecido durante la recuperación"),
      {
        statusCode: 409,
        code: "STOCK_INCONSISTENT",
      },
    );
  }
  if (
    latestBalance.processingOperationId !== adjustment.operationId ||
    latestBalance.processingAttemptId !== balance.processingAttemptId
  ) {
    throw Object.assign(
      new Error(
        "El intento perdió la propiedad del lock durante la recuperación",
      ),
      { statusCode: 409, code: "STOCK_LOCK_LOST" },
    );
  }

  if (
    nearlyEqual(latestBalance.quantity, movement.quantityBefore) &&
    latestBalance.version === movement.balanceVersion &&
    latestBalance.processingOperationId === adjustment.operationId &&
    latestBalance.processingAttemptId === balance.processingAttemptId
  ) {
    const result = await applyBalanceAtomically({
      adjustment,
      movement,
      balance: latestBalance,
    });

    if (!result.applied) {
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
    reconciledBalance.processingOperationId === adjustment.operationId &&
    reconciledBalance.processingAttemptId === balance.processingAttemptId
  ) {
    await markMovementStatus(movement._id, "PENDING", "BALANCE_APPLIED");
    movement.status = "BALANCE_APPLIED";
  }

  if (movement.status === "BALANCE_APPLIED") {
    const finalBalance = await StockBalance.findById(balance._id);
    const validAppliedState =
      finalBalance &&
      nearlyEqual(finalBalance.quantity, movement.quantityAfter) &&
      finalBalance.version === movement.balanceVersion + 1 &&
      finalBalance.unit === movement.unit &&
      finalBalance.processingOperationId === adjustment.operationId &&
      finalBalance.processingAttemptId === balance.processingAttemptId;

    if (!validAppliedState) {
      throw Object.assign(
        new Error(
          "No se puede confirmar: el saldo no coincide con el movimiento aplicado",
        ),
        { statusCode: 409, code: "STOCK_APPLIED_STATE_INCONSISTENT" },
      );
    }

    await markMovementStatus(movement._id, "BALANCE_APPLIED", "CONFIRMED");
    await setAdjustmentState(adjustment._id, {
      status: "CONFIRMED",
      confirmedAt: new Date(),
    });
    await auditConfirmedAdjustment({ adjustment, movement });
    await unlockBalance(finalBalance, adjustment.operationId);
    return await StockAdjustment.findById(adjustment._id);
  }

  await unlockBalance(balance, adjustment.operationId);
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
  await processAdjustment(adjustment, { recovery: true });
}

const waitForAdjustmentCompletion = async (adjustmentId) => {
  const timeoutMs = LOCK_MS;
  const intervalMs = 50;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const latest = await StockAdjustment.findById(adjustmentId);

    if (!latest) {
      throw Object.assign(
        new Error("La operación desapareció durante su procesamiento"),
        { statusCode: 404, code: "ADJUSTMENT_NOT_FOUND" },
      );
    }

    if (latest.status === "CONFIRMED") {
      return latest;
    }

    if (["FAILED", "CANCELLED"].includes(latest.status)) {
      throw Object.assign(
        new Error("La operación terminó con estado " + latest.status),
        { statusCode: 409, code: "ADJUSTMENT_TERMINAL" },
      );
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw Object.assign(new Error("La operación continúa siendo procesada"), {
    statusCode: 409,
    code: "STOCK_ITEM_BUSY",
  });
};

async function processAdjustment(adjustment, { recovery = false } = {}) {
  let balance = null;
  const attemptId = crypto.randomUUID();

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

    if (adjustment.status === "FAILED" || adjustment.status === "CANCELLED") {
      throw Object.assign(
        new Error(
          "La operación está en un estado terminal y no puede reintentarse automáticamente",
        ),
        { statusCode: 409, code: "ADJUSTMENT_TERMINAL" },
      );
    }

    // Una operación confirmada solamente se verifica. El artículo puede
    // haberse archivado posteriormente: su historia no depende de que siga activo.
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

      // Si faltó la auditoría, se genera en esta recuperación.
      await auditConfirmedAdjustment({ adjustment, movement });

      // Sólo libera el bloqueo si todavía pertenece a esta operación.
      await unlockBalance(confirmedBalance, adjustment.operationId);

      return adjustment;
    }

    await validateItem(adjustment.itemType, itemId, adjustment.unit);

    // Para operaciones no confirmadas, adquirir el bloqueo una sola vez.
    try {
      balance = await acquireBalanceLock({
        itemType: adjustment.itemType,
        itemId,
        operationId: adjustment.operationId,
        attemptId,
        unit: adjustment.unit,
        recovery,
      });
    } catch (error) {
      // Una ejecución normal no debe apropiarse del bloqueo de otra
      // ejecución del mismo operationId.
      // Espera el resultado de la primera ejecución.
      if (
        !recovery &&
        ["STOCK_ITEM_BUSY", "STOCK_CONFLICT"].includes(error.code)
      ) {
        return waitForAdjustmentCompletion(adjustment._id);
      }

      throw error;
    }

    if (adjustment.isInitial) {
      const itemFilter = itemKeyFilter(adjustment.itemType, itemId);
      const ownMovement = await StockMovement.findOne({
        operationId: adjustment.operationId,
        lineKey: adjustment.lineKey,
      });
      const previousMovement = ownMovement
        ? null
        : await StockMovement.findOne({
            ...itemFilter,
            operationId: { $ne: adjustment.operationId },
          });
      if (
        !ownMovement &&
        (previousMovement ||
          Number(balance.version) !== 0 ||
          !nearlyEqual(balance.quantity, 0))
      ) {
        await setAdjustmentState(adjustment._id, { status: "FAILED" });
        await unlockBalance(balance, adjustment.operationId);
        throw Object.assign(
          new Error(
            "El stock inicial ya fue registrado o el artículo tiene movimientos previos",
          ),
          { statusCode: 409, code: "INITIAL_STOCK_ALREADY_SET" },
        );
      }
    }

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
    if (!balance) {
      // Si no se adquirió el bloqueo, no hay que modificar el saldo.
      // Los errores transitorios o de concurrencia deben poder recuperarse.
      if (
        ["NEGATIVE_STOCK", "INITIAL_STOCK_ALREADY_SET"].includes(error.code) ||
        [400, 404].includes(error.statusCode)
      ) {
        await setAdjustmentState(adjustment._id, { status: "FAILED" });
      }

      throw error;
    }

    let movement;
    let latestBalance;

    try {
      movement = await StockMovement.findOne({
        operationId: adjustment.operationId,
        lineKey: adjustment.lineKey,
      });

      latestBalance = await StockBalance.findById(balance._id);
    } catch (recoveryError) {
      // No liberar el bloqueo si ni siquiera pudimos determinar
      // si el movimiento ya modificó el saldo.
      throw error;
    }

    // Caso 1: el movimiento ya fue confirmado.
    // Nunca degradar el ajuste por un error posterior, por ejemplo,
    // un fallo al guardar la auditoría.
    if (movement?.status === "CONFIRMED") {
      const isConsistent =
        latestBalance &&
        (await verifyConfirmedState({
          adjustment,
          balance: latestBalance,
          movement,
        }));

      if (!isConsistent) {
        throw Object.assign(
          new Error(
            "El movimiento está confirmado, pero su estado no es consistente.",
          ),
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

      await auditConfirmedAdjustment({ adjustment, movement });

      await unlockBalance(balance, adjustment.operationId);

      return await StockAdjustment.findById(adjustment._id);
    }

    // Caso 2: el saldo ya fue aplicado, pero el movimiento todavía
    // no llegó a CONFIRMED. Hay que conservar el bloqueo para recuperar.
    const balanceWasApplied =
      movement &&
      latestBalance &&
      nearlyEqual(latestBalance.quantity, movement.quantityAfter) &&
      latestBalance.version === movement.balanceVersion + 1 &&
      latestBalance.unit === movement.unit &&
      latestBalance.processingOperationId === adjustment.operationId &&
      latestBalance.processingAttemptId === balance.processingAttemptId;

    if (
      movement &&
      (movement.status === "BALANCE_APPLIED" ||
        (movement.status === "PENDING" && balanceWasApplied))
    ) {
      if (movement.status === "PENDING" && balanceWasApplied) {
        await markMovementStatus(movement._id, "PENDING", "BALANCE_APPLIED");
      }

      await setAdjustmentState(adjustment._id, {
        status: "CONFIRMING",
      });

      // No liberar el bloqueo: la operación todavía necesita reconciliarse.
      throw error;
    }

    // Caso 3: movimiento fallido o reversado.
    if (movement?.status === "FAILED" || movement?.status === "REVERSED") {
      await setAdjustmentState(adjustment._id, { status: "FAILED" });
      await unlockBalance(balance, adjustment.operationId);
      throw error;
    }

    // Caso 4: el saldo no fue aplicado. Es seguro liberar el bloqueo.
    await unlockBalance(balance, adjustment.operationId);

    if (
      ["NEGATIVE_STOCK", "INITIAL_STOCK_ALREADY_SET"].includes(error.code) ||
      [400, 404].includes(error.statusCode)
    ) {
      await setAdjustmentState(adjustment._id, { status: "FAILED" });
    } else {
      await setAdjustmentState(adjustment._id, {
        status: "CONFIRMING",
      });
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
    itemType === "INGREDIENT"
      ? input.ingredientId
      : itemType === "PRODUCT"
        ? input.productId
        : null;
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

  await validateItem(payload.itemType, payload.itemId, payload.unit);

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

  return processAdjustment(adjustment, { recovery: true });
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
  if (!balance.processingExpiresAt || balance.processingExpiresAt <= now)
    return "EXPIRED";
  if (balance.processingOperationId === operationId)
    return "SAME_OPERATION_BUSY";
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
