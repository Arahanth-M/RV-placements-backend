import Student from "../../models/Student.js";
import { resolveCampusAccess } from "../../services/campusAccessService.js";

describe("resolveCampusAccess", () => {
  it("allows only @rvce.edu.in emails that are in the students collection", async () => {
    await Student.create({
      name: "Roster Student",
      email: "roster@rvce.edu.in",
      usn: "1RV22CS001",
    });

    expect(await resolveCampusAccess({ email: "roster@rvce.edu.in", role: "student" })).toBe(true);
    expect(await resolveCampusAccess({ email: "Roster@RVCE.edu.in", role: "student" })).toBe(true);
    expect(await resolveCampusAccess({ email: "other@rvce.edu.in", role: "student" })).toBe(false);
    expect(await resolveCampusAccess({ email: "roster@gmail.com", role: "student" })).toBe(false);
    expect(await resolveCampusAccess(null)).toBe(false);
  });

  it("keeps campus admins, platform owners and SPCs in", async () => {
    expect(await resolveCampusAccess({ email: "a@x.com", isAdminSession: true })).toBe(true);
    expect(await resolveCampusAccess({ email: "o@x.com", isSuperAdmin: true })).toBe(true);
    expect(await resolveCampusAccess({ email: "s@rvce.edu.in", role: "spc" })).toBe(true);
  });
});
