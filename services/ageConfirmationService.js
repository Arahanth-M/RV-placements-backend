import mongoose from "mongoose";
import User1 from "../models/User1.js";

function toObjectId(id) {
  if (id == null) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  try {
    return new mongoose.Types.ObjectId(String(id));
  } catch {
    return null;
  }
}

export function buildAgeConfirmationStatus(doc) {
  const confirmedAt = doc?.age18PlusConfirmedAt
    ? new Date(doc.age18PlusConfirmedAt)
    : null;
  const confirmedAtIso =
    confirmedAt && !Number.isNaN(confirmedAt.getTime())
      ? confirmedAt.toISOString()
      : null;
  const confirmed = Boolean(doc?.age18PlusConfirmed) || Boolean(confirmedAtIso);

  return {
    confirmed,
    confirmedAt: confirmedAtIso,
    needsAgeConfirmation: !confirmed,
  };
}

/**
 * Load 18+ affirmation status for a User1 id (JWT `_id`).
 * @param {string|import("mongoose").Types.ObjectId} userId
 */
export async function getAgeConfirmationStatus(userId) {
  const uid = toObjectId(userId);
  if (!uid) {
    return buildAgeConfirmationStatus(null);
  }

  const doc = await User1.findById(uid)
    .select("age18PlusConfirmed age18PlusConfirmedAt")
    .lean();

  return buildAgeConfirmationStatus(doc);
}

/**
 * Record affirmative 18+ age confirmation.
 * @param {string|import("mongoose").Types.ObjectId} userId
 */
export async function acceptAge18PlusConfirmation(userId) {
  const uid = toObjectId(userId);
  if (!uid) {
    return {
      ok: false,
      reason: "invalid_user",
      ageConfirmation: buildAgeConfirmationStatus(null),
    };
  }

  const now = new Date();
  const doc = await User1.findByIdAndUpdate(
    uid,
    {
      $set: {
        age18PlusConfirmed: true,
        age18PlusConfirmedAt: now,
      },
    },
    {
      new: true,
      select: "age18PlusConfirmed age18PlusConfirmedAt",
    }
  ).lean();

  if (!doc) {
    return {
      ok: false,
      reason: "not_found",
      ageConfirmation: buildAgeConfirmationStatus(null),
    };
  }

  return {
    ok: true,
    ageConfirmation: buildAgeConfirmationStatus(doc),
  };
}

/** Apply 18+ fields onto a mongoose User1 document when OAuth cookie/query affirms it. */
export function applyAge18PlusFromOAuthFlag(userDoc, affirmed) {
  if (!userDoc || !affirmed) return false;
  if (userDoc.age18PlusConfirmed && userDoc.age18PlusConfirmedAt) return false;
  userDoc.age18PlusConfirmed = true;
  userDoc.age18PlusConfirmedAt = new Date();
  return true;
}
