import mongoose from "mongoose";

const user1Schema = new mongoose.Schema(
  {
    googleId: {
      type: String,
      trim: true,
      sparse: true,
      unique: true,
    },
    username: {
      type: String,
      trim: true,
      default: "",
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      required: true,
      unique: true,
    },
    profilePicture: {
      type: String,
      trim: true,
      default: "",
    },
    points: {
      type: Number,
      default: 0,
    },
    role: {
      type: String,
      enum: ["student", "spc"],
      default: "student",
    },
    /**
     * Placement hub this SPC may review/write (`cs` | `ec` | `me` | `chem`).
     * Unset on students and on SPCs not yet re-assigned in the cluster flow.
     */
    spcCluster: {
      type: String,
      enum: ["cs", "ec", "me", "chem"],
    },
    hasSubmittedMissingCompanyRequest: {
      type: Boolean,
      default: false,
    },
    /** Opt-in for email updates (Subscribe). In-app notifications go to everyone. */
    notificationsSubscribed: {
      type: Boolean,
      default: false,
    },
    /** DPDP / product: user affirmed they are 18+ before or at sign-in. */
    age18PlusConfirmed: {
      type: Boolean,
      default: false,
    },
    /** Timestamp of the 18+ affirmation (pre-login checkbox or in-app gate). */
    age18PlusConfirmedAt: {
      type: Date,
      default: null,
    },
    /** DPDP: timestamp when the user accepted the current privacy notice. */
    privacyConsentAcceptedAt: {
      type: Date,
      default: null,
    },
    /** DPDP: notice version string accepted (must match config/privacyPolicy.js). */
    privacyPolicyVersion: {
      type: String,
      trim: true,
      default: "",
    },
    /** Timestamp when the user accepted the current Terms & Conditions. */
    termsAcceptedAt: {
      type: Date,
      default: null,
    },
    /** Terms version string accepted (must match config/privacyPolicy.js TERMS_VERSION). */
    termsVersion: {
      type: String,
      trim: true,
      default: "",
    },
    /**
     * DPDP feature-level consents (general platform), e.g.
     * { aiInterview: { acceptedAt, version }, billingCheckout: { acceptedAt, version } }
     */
    featureConsents: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    lastLoginAt: {
      type: Date,
      default: Date.now,
    },
    /**
     * Incremented on logout and role changes so previously issued JWTs stop working.
     * Missing values are treated as 0.
     */
    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    collection: "users1",
  }
);

user1Schema.index({ email: 1 }, { unique: true });
user1Schema.index({ role: 1 });
user1Schema.index({ lastLoginAt: -1 });
user1Schema.index({ notificationsSubscribed: 1 });

export default mongoose.models.User1 || mongoose.model("User1", user1Schema);
