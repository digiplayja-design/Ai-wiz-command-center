import express from "express";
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

test("legacy native hub sessions receive the right store message while current builds and companions continue", async (t) => {
  const env = { KORLIX_HUB_IOS_MIN_BUILD: "149" };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => requireCurrentHubBuild(req, res, next, env));
  app.use((_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api`;
  const legacy = { "x-korlix-device-id": "korlix_1796140800000_32871", "x-korlix-platform": "iOS" };
  const read = (path, extra = {}) => fetch(root + path, {headers: { ...legacy, ...extra, authorization: "Bearer fixture" }});
  const login = await fetch(root + "/auth/signin", {method: "POST", headers: legacy});
  assert.equal(login.status, 426);
  assert.match((await login.json()).error, /App Store/);
  assert.equal((await read("/me")).status, 426);
  assert.equal((await read("/me", {"x-korlix-app":"korlix_ai", "x-korlix-hub-build":"148"})).status, 426);
  assert.equal((await read("/me", {"x-korlix-app":"korlix_ai", "x-korlix-hub-build":"149"})).status, 204);
  for (const app of ["korlix_messenger","korlix_brain","receipt_wiz","korlix_copybox","magic_camera","esha_by_korlix","auto_email"]) {
    assert.equal((await read("/me", {"x-korlix-app":app})).status, 204);
  }
  assert.equal((await read("/me", {"x-korlix-device-id":"unidentified"})).status, 204);
  assert.equal((await read("/me", {"x-korlix-platform":"web"})).status, 204);
  assert.equal((await read("/me", {"x-korlix-platform":"android"})).status, 204);
  for (const path of ["/auth/signout", "/auth/password-reset", "/account/delete-request", "/report-output", "/hub/update-policy/ios"]) {
    assert.equal((await read(path)).status, 204);
  }
  env.KORLIX_HUB_ANDROID_MIN_BUILD = "150";
  assert.match((await (await read("/me", {"x-korlix-platform":"android"})).json()).error, /Google Play/);
  env.KORLIX_HUB_IOS_MIN_BUILD = "0";
  assert.equal((await read("/me")).status, 204);
});

test("the published iOS Rici bridge reaches its downstream guards without a build header", async (t) => {
  const env = {
    KORLIX_HUB_IOS_MIN_BUILD: "165",
    KORLIX_HUB_ANDROID_MIN_BUILD: "166",
  };
  const paths = ["/api/live-convo/session", "/api/live-convo/video/usage"];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => requireCurrentHubBuild(req, res, next, env));
  let downstreamCalls = 0, entitled = true;
  app.post(paths, (req, res) => {
    downstreamCalls++;
    if (req.get("authorization") !== "Bearer signed-in-fixture")
      return res.sendStatus(401);
    if (!entitled) return res.sendStatus(403);
    res.sendStatus(204);
  });
  app.use((_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const nativeHeaders = {
    authorization: "Bearer signed-in-fixture",
    "x-korlix-device-id": "korlix_1796140800000_32871",
    "x-korlix-platform": "iOS",
    "x-korlix-rici-avatar": "1",
    "x-korlix-video-meter": "monthly-v1",
  };
  function request(path, {method = "POST", headers: overrides = {}} = {}) {
    const headers = {...nativeHeaders, ...overrides};
    for (const name of Object.keys(headers))
      if (headers[name] === undefined) delete headers[name];
    return fetch(root + path, {method, headers});
  }
  async function blocked(path, options) {
    const before = downstreamCalls;
    const response = await request(path, options);
    assert.equal(response.status, 426, `${options?.method || "POST"} ${path}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).code, "hub_update_required");
    assert.equal(downstreamCalls, before, "an outdated request must stop before the route handler");
  }

  await t.test("both native video operations still reach authentication and entitlement checks", async () => {
    for (const path of paths) {
      assert.equal((await request(path)).status, 204);
      assert.equal((await request(path, {headers: {authorization: "Bearer invalid-fixture"}})).status, 401);
      assert.equal((await request(path, {headers: {authorization: undefined}})).status, 401);
      entitled = false;
      assert.equal((await request(path)).status, 403);
      entitled = true;
    }
    assert.equal(downstreamCalls, 8);
    // Express accepts a trailing slash and query on the same canonical route.
    assert.equal((await request(paths[0] + "/?retry=1")).status, 204);
  });

  await t.test("an explicit old or malformed build cannot use bridge compatibility", async () => {
    for (const path of paths)
      for (const build of ["164", "", "invalid", "165.0", "-1", "1000000000", "165,166"])
        await blocked(path, {headers: {"x-korlix-hub-build": build}});
  });

  await t.test("requiring build 166 retires the build 165 bridge exception", async () => {
    env.KORLIX_HUB_IOS_MIN_BUILD = "166";
    try {
      for (const path of paths) {
        await blocked(path);
        await blocked(path, {headers: {"x-korlix-hub-build": "165"}});
        assert.equal((await request(path, {headers: {"x-korlix-hub-build": "166"}})).status, 204);
      }
    } finally {
      env.KORLIX_HUB_IOS_MIN_BUILD = "165";
    }
  });

  await t.test("both exact bridge markers and an exact POST route are required", async () => {
    for (const path of paths) {
      for (const headers of [
        {"x-korlix-rici-avatar": undefined},
        {"x-korlix-video-meter": undefined},
        {"x-korlix-rici-avatar": "true"},
        {"x-korlix-rici-avatar": "1,1"},
        {"x-korlix-video-meter": "monthly-v2"},
      ]) await blocked(path, {headers});
      for (const method of ["GET", "PUT", "PATCH"])
        await blocked(path, {method});
      await blocked(path + "/extra");
    }
    for (const path of ["/api/auth/signin", "/api/auth/signup", "/api/auth/refresh", "/api/me", "/api/live-convo/usage"])
      await blocked(path);
  });

  await t.test("current builds, other platforms and companion apps keep their existing behavior", async () => {
    for (const path of paths) {
      for (const build of ["165", "166"])
        assert.equal((await request(path, {headers: {
          "x-korlix-hub-build": build,
          "x-korlix-rici-avatar": undefined,
          "x-korlix-video-meter": undefined,
        }})).status, 204);
      await blocked(path, {headers: {"x-korlix-platform": "android"}});
      await blocked(path, {headers: {"x-korlix-platform": "android", "x-korlix-hub-build": "165"}});
      assert.equal((await request(path, {headers: {"x-korlix-platform": "android", "x-korlix-hub-build": "166"}})).status, 204);
      assert.equal((await request(path, {headers: {"x-korlix-platform": "web"}})).status, 204);
      assert.equal((await request(path, {headers: {"x-korlix-app": "korlix_brain"}})).status, 204);
    }
  });
});
