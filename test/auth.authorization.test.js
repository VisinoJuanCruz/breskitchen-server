const test = require("node:test");
const assert = require("node:assert/strict");

const jwt = require("jsonwebtoken");
const requireRole = require("../middleware/requireRole");
const { User } = require("../models/user");

const callRequireRole = (role) => {
  const req = role ? { user: { role } } : {};
  let statusCode = null;
  let nextCalled = false;

  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  };

  requireRole("ADMIN")(req, res, () => {
    nextCalled = true;
  });

  return { statusCode, nextCalled };
};

test("ADMIN supera requireRole ADMIN", () => {
  const result = callRequireRole("ADMIN");
  assert.equal(result.statusCode, null);
  assert.equal(result.nextCalled, true);
});

test("USER recibe 403 en una ruta ADMIN", () => {
  const result = callRequireRole("USER");
  assert.equal(result.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("usuario anónimo recibe 401", () => {
  const result = callRequireRole(null);
  assert.equal(result.statusCode, 401);
  assert.equal(result.nextCalled, false);
});

test("el modelo usa defaults seguros", () => {
  const user = new User({
    username: "test-user",
    password: "hash-no-real",
  });

  assert.equal(user.role, "USER");
  assert.equal(user.isActive, true);
  assert.equal(user.authVersion, 0);
  assert.equal(user.schema.path("password").options.select, false);
});

test("jwt firma y verifica rol y authVersion", () => {
  const secret = "test-secret-only";
  const token = jwt.sign(
    { sub: "507f1f77bcf86cd799439011", role: "ADMIN", authVersion: 0 },
    secret,
    { expiresIn: "1h" },
  );

  const decoded = jwt.verify(token, secret);
  assert.equal(decoded.role, "ADMIN");
  assert.equal(decoded.authVersion, 0);
});

test("jwt expirado se rechaza", () => {
  const secret = "test-secret-only";
  const token = jwt.sign({ role: "ADMIN" }, secret, { expiresIn: -1 });

  assert.throws(() => jwt.verify(token, secret), /jwt expired/);
});
