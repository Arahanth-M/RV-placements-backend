import mongoose from "mongoose";

/** Auto-delete unresolved / historical whitelist requests after 90 days. */
export const GENERAL_WHITELIST_REQUEST_TTL_SECONDS = 90 * 24 * 60 * 60;

const generalLoginWhitelistRequestSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    emailDomain: { type: String, trim: true, lowercase: true, default: "" },
    googleId: { type: String, trim: true, default: "" },
    displayName: { type: String, trim: true, default: "" },
    /** User affirmed storage consent before this row was created (DPDP). */
    storageConsentAccepted: { type: Boolean, required: true, default: true },
    storageConsentAcceptedAt: { type: Date, required: true },
    status: {
      type: String,
      enum: ["pending", "approved", "dismissed"],
      default: "pending",
      index: true,
    },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, trim: true, default: "" },
    dismissedAt: { type: Date, default: null },
    dismissedBy: { type: String, trim: true, default: "" },
  },
  {
    timestamps: true,
    collection: "general_login_whitelist_requests",
  }
);

generalLoginWhitelistRequestSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: GENERAL_WHITELIST_REQUEST_TTL_SECONDS }
);
generalLoginWhitelistRequestSchema.index({ status: 1, createdAt: -1 });
generalLoginWhitelistRequestSchema.index({ email: 1, status: 1 });

export default mongoose.models.GeneralLoginWhitelistRequest ||
  mongoose.model("GeneralLoginWhitelistRequest", generalLoginWhitelistRequestSchema);
