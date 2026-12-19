const cache = new Map();
const pending = new Map();
const generations = new Map();

const configuredTtl = Number(process.env.AUTH_USER_CACHE_TTL_MS);
const TTL_MS = process.env.NODE_ENV === "test"
  ? 0
  : Number.isFinite(configuredTtl) && configuredTtl >= 0
    ? configuredTtl
    : 2500;

async function getCachedAuthUser(userId, loader) {
  if (TTL_MS === 0) return loader();

  const key = String(userId);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.user;
  if (cached) cache.delete(key);

  if (pending.has(key)) return pending.get(key);

  const generation = generations.get(key) || 0;
  const request = Promise.resolve()
    .then(loader)
    .then((user) => {
      if (user && user.isActive !== false && (generations.get(key) || 0) === generation) {
        cache.set(key, { user, expiresAt: Date.now() + TTL_MS });
      }
      return user;
    })
    .finally(() => pending.delete(key));

  pending.set(key, request);
  return request;
}

function invalidateAuthUser(userId) {
  if (!userId) return;
  const key = String(userId);
  cache.delete(key);
  generations.set(key, (generations.get(key) || 0) + 1);
  pending.delete(key);
}

module.exports = { getCachedAuthUser, invalidateAuthUser };
