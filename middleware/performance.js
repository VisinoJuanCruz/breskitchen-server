const SLOW_REQUEST_MS = Math.max(0, Number(process.env.SLOW_REQUEST_MS) || 250);

module.exports = function performanceMiddleware(req, res, next) {
  const startedAt = process.hrtime.bigint();
  let ended = false;

  const originalEnd = res.end;
  res.end = function (...args) {
    if (!ended) {
      ended = true;
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      if (!res.headersSent) {
        res.setHeader("Server-Timing", `app;dur=${elapsedMs.toFixed(1)}`);
        res.setHeader("X-Response-Time", `${elapsedMs.toFixed(1)}ms`);
      }
    }
    return originalEnd.apply(this, args);
  };

  res.on("finish", () => {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (process.env.PERF_LOGS === "true" || elapsedMs >= SLOW_REQUEST_MS) {
      console.info(`[perf:http] ${req.method} ${req.path} ${res.statusCode} ${elapsedMs.toFixed(1)}ms`);
    }
  });

  next();
};
