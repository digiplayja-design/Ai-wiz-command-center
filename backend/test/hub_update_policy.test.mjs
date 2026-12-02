import test from "node:test";
import assert from "node:assert/strict";
import { hubMinimumBuild } from "../hub_update_policy.mjs";
test("the update requirement is off by default and is separate for each store", () => {
  for (const platform of ["android", "ios"])
    assert.equal(hubMinimumBuild(platform, {}), 0);
  const env = {
    KORLIX_HUB_IOS_MIN_BUILD: "150",
    KORLIX_HUB_ANDROID_MIN_BUILD: "149",
  };
  assert.equal(hubMinimumBuild("ios", env), 150);
  assert.equal(hubMinimumBuild("android", env), 149);
  assert.equal(hubMinimumBuild("web", env), null);
  assert.equal(hubMinimumBuild("ios", { KORLIX_HUB_IOS_MIN_BUILD: "oops" }), 0);
});
