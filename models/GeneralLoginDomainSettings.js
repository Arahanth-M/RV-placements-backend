import mongoose from "mongoose";

/**
 * Singleton settings for /general Google login allowlist.
 * Both `domains` and `allowedEmails` empty ⇒ no restriction
 * (disposable / spam checks still apply). Otherwise only matching domains
 * or individually whitelisted emails may sign in.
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
     * Individual emails approved by platform admin (or via whitelist requests).
     * Alone (with empty domains) still activates restriction.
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
