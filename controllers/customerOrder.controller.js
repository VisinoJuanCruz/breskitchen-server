const mongoose = require("mongoose");
const { CustomerOrder } = require("../models/customerOrder");
const {
  SOURCES,
  isObjectId,
  calculateSubtotal,
  normalizeDate,
  normalizeItemInput,
  getActiveCustomer,
  buildNewItem,
} = require("../services/customerOrder.service");
const {
  resolveCustomerProductPrice,
} = require("../services/customerPricing.service");

const populateOrder = (query) =>
  query
    .populate("customer", "name whatsapp address isActive")
    .populate("items.product", "name isActive")
    .populate("createdBy", "username")
    .populate("updatedBy", "username")
    .populate("cancelledBy", "username");

function getActorId(req) {
  return req.user?._id;
}

function validateUniqueProducts(items) {
  const ids = items.map((item) => String(item.product));
  if (new Set(ids).size !== ids.length) {
    throw new Error(
      "No se puede repetir un producto en el mismo encargo; modificá la cantidad del item existente",
    );
  }
}

function validateSource(source) {
  if (!SOURCES.includes(source))
    throw new Error("El origen del encargo no es válido");
}

const listCustomerOrders = async (req, res) => {
  try {
    const filter = {};

    // Validar estado independientemente de los filtros de fecha.
    const allowedStatuses = ["ACTIVE", "CANCELLED", "ALL"];
    const status = req.query.status || "ACTIVE";

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        error: "Estado de encargo inválido",
      });
    }

    if (status !== "ALL") {
      filter.status = status;
    }

    if (req.query.customerId) {
      if (!isObjectId(req.query.customerId)) {
        return res.status(400).json({
          error: "ID de cliente inválido",
        });
      }

      filter.customer = req.query.customerId;
    }

    if (req.query.from || req.query.to) {
      filter.deliveryDate = {};

      if (req.query.from) {
        const from = new Date(req.query.from);

        if (Number.isNaN(from.getTime())) {
          return res.status(400).json({
            error: "Fecha inicial inválida",
          });
        }

        filter.deliveryDate.$gte = from;
      }

      if (req.query.to) {
        const to = new Date(req.query.to);

        if (Number.isNaN(to.getTime())) {
          return res.status(400).json({
            error: "Fecha final inválida",
          });
        }

        to.setHours(23, 59, 59, 999);
        filter.deliveryDate.$lte = to;
      }

      if (
        filter.deliveryDate.$gte &&
        filter.deliveryDate.$lte &&
        filter.deliveryDate.$gte > filter.deliveryDate.$lte
      ) {
        return res.status(400).json({
          error: "El rango de fechas es inválido",
        });
      }
    }

    const orders = await populateOrder(CustomerOrder.find(filter))
      .sort({ deliveryDate: 1, createdAt: -1 })
      .limit(300)
      .lean();

    return res.json(orders);
  } catch (error) {
    console.error("listCustomerOrders:", error);

    return res.status(500).json({
      error: "No se pudieron obtener los encargues",
    });
  }
};

const getCustomerOrder = async (req, res) => {
  if (!isObjectId(req.params.id))
    return res.status(400).json({ error: "ID de encargo inválido" });
  try {
    const order = await populateOrder(
      CustomerOrder.findById(req.params.id),
    ).lean();
    if (!order) return res.status(404).json({ error: "Encargo no encontrado" });
    return res.json(order);
  } catch (error) {
    console.error("getCustomerOrder:", error);
    return res.status(500).json({ error: "No se pudo obtener el encargo" });
  }
};

const createCustomerOrder = async (req, res) => {
  try {
    const customer = await getActiveCustomer(req.body.customer);
    const source = req.body.source || "WHATSAPP";
    validateSource(source);
    if (!Array.isArray(req.body.items) || req.body.items.length === 0) {
      return res
        .status(400)
        .json({ error: "El encargo debe contener al menos un producto" });
    }

    const normalizedItems = req.body.items.map(normalizeItemInput);
    validateUniqueProducts(normalizedItems);
    const items = await Promise.all(
      normalizedItems.map((item) => buildNewItem(customer._id, item)),
    );
    const actorId = getActorId(req);

    const order = await CustomerOrder.create({
      customer: customer._id,
      customerNameSnapshot: customer.name,
      orderDate: req.body.orderDate
        ? normalizeDate(req.body.orderDate, "La fecha del pedido")
        : new Date(),
      deliveryDate: normalizeDate(req.body.deliveryDate, "La fecha de entrega"),
      source,
      status: "ACTIVE",
      items,
      notes: String(req.body.notes || "").trim(),
      createdBy: actorId,
      updatedBy: actorId,
    });

    const populated = await populateOrder(
      CustomerOrder.findById(order._id),
    ).lean();
    return res.status(201).json(populated);
  } catch (error) {
    const status =
      error.statusCode ||
      (error instanceof mongoose.Error.ValidationError ? 400 : 400);
    return res
      .status(status)
      .json({ error: error.message || "No se pudo crear el encargo" });
  }
};

const updateCustomerOrder = async (req, res) => {
  if (!isObjectId(req.params.id))
    return res.status(400).json({ error: "ID de encargo inválido" });
  try {
    const order = await CustomerOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Encargo no encontrado" });
    if (order.status !== "ACTIVE")
      return res
        .status(409)
        .json({ error: "No se puede modificar un encargo cancelado" });

    const actorId = getActorId(req);
    if (
      req.body.customer !== undefined &&
      String(req.body.customer) !== String(order.customer)
    ) {
      return res.status(409).json({
        error:
          "No se puede cambiar el cliente de un encargo existente. Creá un nuevo encargo para otro cliente.",
      });
    }

    if (req.body.orderDate !== undefined)
      order.orderDate = normalizeDate(
        req.body.orderDate,
        "La fecha del pedido",
      );
    if (req.body.deliveryDate !== undefined)
      order.deliveryDate = normalizeDate(
        req.body.deliveryDate,
        "La fecha de entrega",
      );
    if (req.body.source !== undefined) {
      validateSource(req.body.source);
      order.source = req.body.source;
    }
    if (req.body.notes !== undefined)
      order.notes = String(req.body.notes || "").trim();

    if (req.body.items !== undefined) {
      if (!Array.isArray(req.body.items) || req.body.items.length === 0) {
        return res.status(400).json({
          error: "El encargo debe contener al menos un producto",
        });
      }

      const previousItems = order.items;
      const previousById = new Map(
        previousItems.map((item) => [String(item._id), item]),
      );

      const receivedIds = new Set();

      const normalized = req.body.items.map((raw, index) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error(
            `El producto en la posición ${index + 1} no es válido`,
          );
        }

        let previous = null;

        if (raw._id !== undefined && raw._id !== null && raw._id !== "") {
          if (!isObjectId(raw._id)) {
            throw new Error(`ID inválido en el producto ${index + 1}`);
          }

          const itemId = String(raw._id);

          if (receivedIds.has(itemId)) {
            throw new Error("No se puede repetir un producto del encargo");
          }

          previous = previousById.get(itemId);

          if (!previous) {
            throw new Error(
              `El producto ${index + 1} no pertenece a este encargo`,
            );
          }

          const receivedProductId = raw.product ?? raw.productId;

          if (String(previous.product) !== String(receivedProductId)) {
            throw new Error(`El producto asociado al ID ${itemId} no coincide`);
          }

          receivedIds.add(itemId);
        }

        const input = normalizeItemInput(
          {
            ...raw,
            confirmationStatus:
              raw.confirmationStatus ??
              previous?.confirmationStatus ??
              "CONFIRMED",
            requestedQuantity:
              raw.requestedQuantity === undefined
                ? previous?.requestedQuantity
                : raw.requestedQuantity,
            plannedQuantity:
              raw.plannedQuantity === undefined
                ? previous?.plannedQuantity
                : raw.plannedQuantity,
            notes: raw.notes === undefined ? previous?.notes : raw.notes,
          },
          index,
        );

        return { input, previous, raw };
      });

      // No se permite eliminar productos mediante una actualización general.
      const omittedItems = previousItems.filter(
        (item) => !receivedIds.has(String(item._id)),
      );

      if (omittedItems.length > 0) {
        return res.status(409).json({
          error:
            "No se pueden eliminar productos mediante la actualización del encargo. Utilizá la operación de eliminación específica.",
          omittedProducts: omittedItems.map((item) => ({
            itemId: item._id,
            productName: item.productNameSnapshot,
          })),
        });
      }

      validateUniqueProducts(normalized.map(({ input }) => input));

      const nextItems = [];

      for (const { input, previous, raw } of normalized) {
        if (!previous) {
          nextItems.push(await buildNewItem(order.customer, input));
          continue;
        }

        const oldRequested = previous.requestedQuantity ?? null;
        const oldPlanned = previous.plannedQuantity ?? null;

        const nextRequested = input.requestedQuantity;
        const nextPlanned = input.plannedQuantity;

        if (oldRequested !== nextRequested) {
          order.quantityHistory.push({
            itemId: previous._id,
            productNameSnapshot: previous.productNameSnapshot,
            field: "requestedQuantity",
            previousValue: oldRequested,
            newValue: nextRequested,
            reason: String(raw.quantityChangeReason || "").trim(),
            changedBy: actorId,
          });
        }

        if (oldPlanned !== nextPlanned) {
          order.quantityHistory.push({
            itemId: previous._id,
            productNameSnapshot: previous.productNameSnapshot,
            field: "plannedQuantity",
            previousValue: oldPlanned,
            newValue: nextPlanned,
            reason: String(raw.quantityChangeReason || "").trim(),
            changedBy: actorId,
          });
        }

        previous.confirmationStatus = input.confirmationStatus;
        previous.requestedQuantity = nextRequested;
        previous.plannedQuantity = nextPlanned;
        previous.subtotal = calculateSubtotal(nextPlanned, previous.unitPrice);
        previous.notes = input.notes;

        nextItems.push(previous);
      }

      order.items = nextItems;
    }

    order.updatedBy = actorId;
    await order.save();
    const populated = await populateOrder(
      CustomerOrder.findById(order._id),
    ).lean();
    return res.json(populated);
  } catch (error) {
    console.error("updateCustomerOrder:", error);
    return res
      .status(error.statusCode || 400)
      .json({ error: error.message || "No se pudo actualizar el encargo" });
  }
};

const updateCustomerOrderItemPrice = async (req, res) => {
  const { id, itemId } = req.params;
  if (!isObjectId(id) || !isObjectId(itemId))
    return res.status(400).json({ error: "ID de encargo o producto inválido" });
  const newPrice = Number(req.body.unitPrice);
  if (!Number.isFinite(newPrice) || newPrice < 0)
    return res
      .status(400)
      .json({ error: "El precio debe ser un número mayor o igual a cero" });

  try {
    const order = await CustomerOrder.findById(id);
    if (!order) return res.status(404).json({ error: "Encargo no encontrado" });
    if (order.status !== "ACTIVE")
      return res
        .status(409)
        .json({ error: "No se puede modificar un encargo cancelado" });
    const item = order.items.id(itemId);
    if (!item)
      return res
        .status(404)
        .json({ error: "Producto no encontrado en el encargo" });

    item.priceHistory.push({
      previousPrice: item.unitPrice,
      newPrice,
      changedBy: getActorId(req),
      reason: String(req.body.reason || "").trim(),
    });
    item.unitPrice = newPrice;
    item.priceSource = "MANUAL";
    item.subtotal = calculateSubtotal(item.plannedQuantity, newPrice);
    order.updatedBy = getActorId(req);
    await order.save();

    const populated = await populateOrder(
      CustomerOrder.findById(order._id),
    ).lean();
    return res.json(populated);
  } catch (error) {
    console.error("updateCustomerOrderItemPrice:", error);
    return res
      .status(400)
      .json({ error: error.message || "No se pudo actualizar el precio" });
  }
};

const cancelCustomerOrder = async (req, res) => {
  if (!isObjectId(req.params.id))
    return res.status(400).json({ error: "ID de encargo inválido" });
  try {
    const order = await CustomerOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Encargo no encontrado" });
    if (order.status === "CANCELLED")
      return res.status(409).json({ error: "El encargo ya está cancelado" });

    order.status = "CANCELLED";
    order.cancelledAt = new Date();
    order.cancelledBy = getActorId(req);
    order.updatedBy = getActorId(req);
    await order.save();

    const populated = await populateOrder(
      CustomerOrder.findById(order._id),
    ).lean();
    return res.json(populated);
  } catch (error) {
    console.error("cancelCustomerOrder:", error);
    return res.status(500).json({ error: "No se pudo cancelar el encargo" });
  }
};

const removeCustomerOrderItem = async (req, res) => {
  const { id, itemId } = req.params;

  if (!isObjectId(id) || !isObjectId(itemId)) {
    return res.status(400).json({
      error: "ID de encargo o producto inválido",
    });
  }

  try {
    const order = await CustomerOrder.findById(id);

    if (!order) {
      return res.status(404).json({
        error: "Encargo no encontrado",
      });
    }

    if (order.status !== "ACTIVE") {
      return res.status(409).json({
        error: "No se puede modificar un encargo cancelado",
      });
    }

    const item = order.items.id(itemId);

    if (!item) {
      return res.status(404).json({
        error: "Producto no encontrado en el encargo",
      });
    }

    if (order.items.length <= 1) {
      return res.status(409).json({
        error:
          "No se puede eliminar el único producto del encargo. Cancelá el encargo completo si ya no corresponde.",
      });
    }

    const actorId = getActorId(req);

    // Guardar una copia completa de los datos comerciales del producto.
    order.removedItemsHistory.push({
      itemId: item._id,
      product: item.product,
      productNameSnapshot: item.productNameSnapshot,
      confirmationStatus: item.confirmationStatus,
      requestedQuantity: item.requestedQuantity,
      plannedQuantity: item.plannedQuantity,
      unitPrice: item.unitPrice,
      priceSource: item.priceSource,
      subtotal: item.subtotal,
      notes: item.notes,
      priceHistory: item.priceHistory.map((entry) => entry.toObject()),
      removedAt: new Date(),
      removedBy: actorId,
      reason: String(req.body.reason || "").trim(),
    });

    order.items.pull(itemId);
    order.updatedBy = actorId;

    await order.save();

    const populated = await populateOrder(
      CustomerOrder.findById(order._id),
    ).lean();

    return res.json(populated);
  } catch (error) {
    console.error("removeCustomerOrderItem:", error);

    return res.status(error.statusCode || 400).json({
      error: error.message || "No se pudo eliminar el producto",
    });
  }
};

module.exports = {
  listCustomerOrders,
  getCustomerOrder,
  createCustomerOrder,
  updateCustomerOrder,
  updateCustomerOrderItemPrice,
  cancelCustomerOrder,
  removeCustomerOrderItem,
};
