import mongoose from "mongoose";

/**
 * Student request to be introduced to people who work or previously worked at a company.
 * One row per student per Asia/Kolkata calendar month. Existing collections are not changed.
 */
const companyConnectRequestSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, trim: true },
    username: { type: String, trim: true, default: "" },
    email: { type: String, required: true, trim: true, lowercase: true },
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CompanyStatic",
      required: true,
    },
    companyName: { type: String, trim: true, default: "" },
    monthKey: { type: String, required: true, trim: true },
    consentAccepted: { type: Boolean, required: true, default: true },
    consentAcceptedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

companyConnectRequestSchema.index({ userId: 1, monthKey: 1 }, { unique: true });
companyConnectRequestSchema.index({ createdAt: -1 });

const CompanyConnectRequest =
  mongoose.models.CompanyConnectRequest ||
  mongoose.model(
    "CompanyConnectRequest",
    companyConnectRequestSchema,
    "company_connect_requests"
  );

export default CompanyConnectRequest;
