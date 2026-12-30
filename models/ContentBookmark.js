import mongoose from "mongoose";

/** /general prep items a student can save for later reading. MCQs are excluded. */
export const CONTENT_BOOKMARK_KINDS = [
  "onlineQuestions",
  "interviewQuestions",
  "interviewExperiences",
];

const contentBookmarkSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, trim: true },
    userEmail: { type: String, trim: true, lowercase: true, default: "" },
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CompanyStatic",
      required: true,
    },
    companyName: { type: String, trim: true, default: "" },
    kind: { type: String, enum: CONTENT_BOOKMARK_KINDS, required: true },
    /** Question `_id`, or `p:<id>` for a platform interview experience. */
    itemId: { type: String, required: true, trim: true },
    /** Short title kept so a deleted item can still be identified and unmarked. */
    titleSnapshot: { type: String, trim: true, default: "", maxlength: 500 },
  },
  { timestamps: true }
);

contentBookmarkSchema.index({ userId: 1, companyId: 1, kind: 1, itemId: 1 }, { unique: true });
contentBookmarkSchema.index({ userId: 1, createdAt: -1 });

const ContentBookmark =
  mongoose.models.ContentBookmark ||
  mongoose.model("ContentBookmark", contentBookmarkSchema, "content_bookmarks");

export default ContentBookmark;
