// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { nameOf, renamed } from "../../../src/lib/auth/person-name.js";

describe("nameOf", () => {
  it("answers the stored name, and else the display name split at the first space", () => {
    expect(nameOf({ display_name: "catlover", first_name: "Jan", last_name: "van der Berg" })).toEqual({ firstName: "Jan", lastName: "van der Berg" });
    expect(nameOf({ display_name: " Jan  van der Berg ", first_name: null, last_name: null })).toEqual({ firstName: "Jan", lastName: "van der Berg" });
    expect(nameOf({ display_name: "Jan" })).toEqual({ firstName: "Jan", lastName: "" });
    expect(nameOf({})).toEqual({ firstName: "", lastName: "" });
  });
});

describe("renamed", () => {
  it("lets the display name follow when it was the name", () => {
    expect(renamed({ display_name: "dirk Meij" }, { firstName: "Dirk", lastName: "Meij" })).toEqual({ first_name: "Dirk", last_name: "Meij", display_name: "Dirk Meij" });
    expect(renamed({ display_name: "Ann Lee", first_name: "Ann", last_name: "Lee" }, { lastName: "Smith" })).toEqual({ first_name: "Ann", last_name: "Smith", display_name: "Ann Smith" });
    expect(renamed({ display_name: "" }, { firstName: "Ann" }).display_name).toBe("Ann");
  });

  it("never replaces a display name the person chose with their real name", () => {
    expect(renamed({ display_name: "catlover" }, { firstName: "Ann", lastName: "Lee" })).toEqual({ first_name: "Ann", last_name: "Lee", display_name: "catlover" });
    expect(renamed({ display_name: "catlover", first_name: "Ann", last_name: "Lee" }, { firstName: "Anna" }).display_name).toBe("catlover");
  });

  it("always follows for a guest, who never chose one", () => {
    expect(renamed({ display_name: "ann.lee", role: "guest" }, { firstName: "Ann", lastName: "Lee" }).display_name).toBe("Ann Lee");
  });

  it("removes a name without emptying the display name, and keeps names within the column", () => {
    expect(renamed({ display_name: "Ann Lee", first_name: "Ann", last_name: "Lee" }, { firstName: "", lastName: " " })).toEqual({ first_name: null, last_name: null, display_name: "Ann Lee" });
    expect(renamed({}, { firstName: "x".repeat(300) }).first_name).toHaveLength(128);
  });
});
