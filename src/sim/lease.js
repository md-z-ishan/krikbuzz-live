const { Lease } = require('../models');

/**
 * Distributed single-writer lease backed by MongoDB.
 *
 * Why MongoDB lease instead of Redis-only lock?
 * MongoDB is already our durable source of truth for balls and sequence numbers.
 * Even during a transient Redis interruption, a MongoDB lease prevents split-brain
 * duplicate deliveries from two Node.js instances.
 */
function createLeaseManager({ leaseKey, ownerId, ttlMs = 8000 }) {
  let currentlyOwned = false;
  let justAcquired = false;

  async function ensureLease() {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);

    try {
      const doc = await Lease.findOneAndUpdate(
        {
          _id: leaseKey,
          $or: [
            { ownerId },
            { expiresAt: { $lt: now } },
          ],
        },
        {
          $set: { ownerId, expiresAt, updatedAt: now },
        },
        { returnDocument: 'after', upsert: true }
      ).lean();

      const acquired = Boolean(doc && doc.ownerId === ownerId);
      justAcquired = acquired && !currentlyOwned;
      currentlyOwned = acquired;
      return acquired;
    } catch (err) {
      // Duplicate key error means another instance holds an unexpired lease
      if (err.code === 11000) {
        justAcquired = false;
        currentlyOwned = false;
        return false;
      }
      console.warn('[lease] error checking lease:', err.message);
      justAcquired = false;
      currentlyOwned = false;
      return false;
    }
  }

  async function release() {
    try {
      await Lease.deleteOne({ _id: leaseKey, ownerId });
    } catch (_err) {
      // Lease will expire automatically after ttlMs
    } finally {
      currentlyOwned = false;
      justAcquired = false;
    }
  }

  return {
    ownerId,
    ensureLease,
    release,
    isOwner: () => currentlyOwned,
    didJustAcquire: () => justAcquired,
  };
}

module.exports = { createLeaseManager };
