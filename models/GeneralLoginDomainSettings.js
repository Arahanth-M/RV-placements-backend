import mongoose from "mongoose";

/**
 * Singleton settings for /general Google login email-domain allowlist.
 * Empty `domains` ⇒ no domain restriction (disposable / spam checks still apply).
 */
const generalLoginDomainSettingsSchema = new mongoose.Schema(
  {
    settingsKey: {
      type: String,
      required: true,
      unique: true,
      default: "default",
      trim: true,
    },
    /** Normalized hostnames without leading @, e.g. "gmail.com". */
    domains: {
      type: [String],
      default: [],
    },
    /**
     * Individual emails approved via whitelist requests (exceptions to domain allowlist).
     * Only applies when `domains` is non-empty.
     */
    allowedEmails: {
      type: [String],
      default: [],
    },
    updatedBy: { type: String, trim: true, default: "" },
  },
  {
    timestamps: true,
    collection: "general_login_domain_settings",
  }
);

export default mongoose.models.GeneralLoginDomainSettings ||
  mongoose.model("GeneralLoginDomainSettings", generalLoginDomainSettingsSchema);
