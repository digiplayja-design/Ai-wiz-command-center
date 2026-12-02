import test from "node:test";
import assert from "node:assert/strict";
import {
  hubMinimumBuild,
  requireCurrentHubBuild,
} from "../hub_update_policy.mjs";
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

test("published hub auth format can be gated on both stores without revoking sessions or interrupting companion apps", () => {
  const env = {
    KORLIX_HUB_ANDROID_MIN_BUILD: "150",
    KORLIX_HUB_IOS_MIN_BUILD: "151",
  };
  function request({
    platform = "android",
    path = "/api/auth/refresh",
    device = "korlix_1796170000000_123456",
    build,
    app,
    body = {},
    method = "POST",
    policy = env,
  } = {}) {
    let next = false;
    const res = {
      set(k, v) {
        assert.equal(k, "Cache-Control");
        assert.equal(v, "no-store");
        return this;
      },
      status(n) {
        this.code = n;
        return this;
      },
      json(json) {
        this.jsonBody = json;
      },
    };
    requireCurrentHubBuild(
      {
        method,
        originalUrl: path,
        body,
        headers: {
          "x-korlix-platform": platform,
          "x-korlix-device-id": device,
          ...(app ? { "x-korlix-app": app } : {}),
          ...(build === undefined ? {} : { "x-korlix-hub-build": build }),
        },
      },
      res,
      () => {
        next = true;
      },
      policy,
    );
    return { next, status: res.code, message: res.jsonBody?.error };
  }
  for (const path of [
    "/api/auth/signin",
    "/api/auth/signup",
    "/api/auth/refresh?retry=1",
  ]) {
    assert.equal(request({ path }).status, 426);
    assert.equal(request({ path, policy: {} }).next, true);
  }
  assert.match(request({ platform: "iOS" }).message, /App Store/);
  assert.match(request({}).message, /Google Play/);
  assert.equal(request({ build: "149" }).status, 426);
  assert.equal(request({ build: "150" }).next, true);
  assert.equal(request({ build: "150", platform: "iOS" }).status, 426);
  assert.equal(request({ build: "151", platform: "iOS" }).next, true);
  for (const app of [
    "korlix_messenger",
    "receipt_wiz",
    "brain_voice",
    "magic_camera",
    "esha_by_korlix",
    "auto_email",
    "fax",
    "saferoute",
  ]) {
    assert.equal(request({ app }).next, true);
    assert.equal(request({ body: { client_app: app } }).next, true);
  }
  for (const params of [
    { platform: "web" },
    { platform: "unknown" },
    { device: "unknown-client" },
    { method: "GET" },
    { path: "/api/messenger/auth/signin" },
    { path: "/api/hub/update-policy/ios" },
    { path: "/api/account/delete-request" },
    { path: "/api/auth/signout" },
  ])
    assert.equal(request(params).next, true);
});
