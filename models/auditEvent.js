const mongoose = require("mongoose");

const auditEventSchema = new mongoose.Schema(
  {
    eventKey: {
      type: String,
      default: undefined,
      trim: true,
    },
    entityType: { type: String, required: true },
    entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
    operationId: { type: String, default: null },
    action: { type: String, required: true },
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    changes: { type: mongoose.Schema.Types.Mixed, default: {} },
    performedAt: { type: Date, default: Date.now },
    correlationId: { type: String, default: null },
  },
  { timestamps: false },
);

auditEventSchema.index(
  { eventKey: 1 },
  {
    unique: true,
    partialFilterExpression: { eventKey: { $type: "string" } },
  },
);

auditEventSchema.index({ entityType: 1, entityId: 1, performedAt: -1 });
auditEventSchema.index({ operationId: 1, performedAt: -1 });

const AuditEvent = mongoose.model(
  "AuditEvent",
  auditEventSchema,
  "AuditEvents",
);

module.exports = { AuditEvent };