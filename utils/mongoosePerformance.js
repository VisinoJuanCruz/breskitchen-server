const QUERY_OPERATIONS = [
  "find", "findOne", "countDocuments", "estimatedDocumentCount",
  "distinct", "updateOne", "updateMany", "findOneAndUpdate",
  "deleteOne", "deleteMany", "findOneAndDelete",
];

const SLOW_QUERY_MS = Math.max(0, Number(process.env.SLOW_QUERY_MS) || 100);

function mongoosePerformancePlugin(schema) {
  for (const operation of QUERY_OPERATIONS) {
    schema.pre(operation, function () {
      this.__perfStartedAt = process.hrtime.bigint();
    });
    schema.post(operation, function (_result, next) {
      const startedAt = this.__perfStartedAt;
      if (startedAt && (process.env.PERF_LOGS === "true")) {
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        if (elapsedMs >= SLOW_QUERY_MS) {
          const collection = this.model?.collection?.name || "unknown";
          console.info(`[perf:db] ${collection}.${this.op} ${elapsedMs.toFixed(1)}ms`);
        }
      }
      next();
    });
  }

  schema.pre("aggregate", function () {
    this.__perfStartedAt = process.hrtime.bigint();
  });
  schema.post("aggregate", function (_result, next) {
    const startedAt = this.__perfStartedAt;
    if (startedAt && process.env.PERF_LOGS === "true") {
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      if (elapsedMs >= SLOW_QUERY_MS) {
        const collection = this._model?.collection?.name || "unknown";
        console.info(`[perf:db] ${collection}.aggregate ${elapsedMs.toFixed(1)}ms`);
      }
    }
    next();
  });
}

module.exports = mongoosePerformancePlugin;
