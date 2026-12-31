/**
 * Runs before any test modules load (Jest `setupFiles`).
 * Ensures required Mongo collection env vars exist for the application under test.
 * Actual collection names live here only for the test harness, not in app source.
 */
process.env.MONGODB_STUDENTS_COLLECTION ||= "students";
process.env.MONGODB_PLACEMENTDATAS_COLLECTION ||= "placementdatas";

// Deterministic admin allowlists for route tests. dotenv later will not override these.
process.env.ADMIN_EMAILS = "placement@rvce.edu.in";
process.env.PLATFORM_OWNER_EMAILS = "owner@gmail.com,owner@example.com";
