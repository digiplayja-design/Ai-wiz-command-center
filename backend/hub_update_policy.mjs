// Public, read-only release policy for the Korlix AI hub. Each store can roll out independently.
export function hubMinimumBuild(platform, env = process.env) {
  const key = {
    ios: "KORLIX_HUB_IOS_MIN_BUILD",
    android: "KORLIX_HUB_ANDROID_MIN_BUILD",
  }[platform];
  if (!["android", "ios"].includes(platform)) return null;
  const value = env[key] || "0";
  return /^\d{1,9}$/.test(value) ? Number(value) : 0;
}

const authRoutes = new Set([
  "/api/auth/signin",
  "/api/auth/signup",
  "/api/auth/refresh",
]);
const accountHelpRoutes = new Set([
  "/api/auth/signout", "/api/auth/password-reset", "/api/account/delete-request",
  "/api/report-output", "/api/report", "/api/reports/content",
]);
const nativeRiciVideoRoutes = new Set([
  "/api/live-convo/session",
  "/api/live-convo/video/usage",
]);
const legacyHubDevice = /^korlix_\d{12,14}_\d{1,10}$/;

// This recognizes the device format shipped in the hub. Companion auth aliases
// retain their original URL, even if they later dispatch to a shared handler.
// A build header only controls upgrade messaging. Normal session verification
// still runs for every request permitted through this middleware.
export function requireCurrentHubBuild(req, res, next, env = process.env) {
  const path = String(req.originalUrl || "")
    .split("?", 1)[0]
    .replace(/\/$/, "");
  const headers = req.headers || {},
    body = req.body || {};
  const isLogin = req.method === "POST" && authRoutes.has(path);
  const hasSession = /^Bearer /i.test(headers.authorization || "");
  if (!isLogin && !hasSession) return next();
  if (!path.startsWith("/api/") || accountHelpRoutes.has(path) || path.startsWith("/api/hub/update-policy/")) return next();
  if (
    [headers["x-korlix-app"], body.client_app].some(
      (app) => app && app !== "korlix_ai",
    )
  )
    return next();
  const platform = String(
    headers["x-korlix-platform"] || body.platform || "",
  ).toLowerCase();
  const minimum = hubMinimumBuild(platform, env);
  if (!minimum) return next();
  const build = headers["x-korlix-hub-build"];
  const device = headers["x-korlix-device-id"] || body.device_id || "";
  if (build === undefined && !legacyHubDevice.test(device)) return next();
  if (
    typeof build === "string" &&
    /^\d{1,9}$/.test(build) &&
    Number(build) >= minimum
  )
    return next();
  // The iOS 12.0.9 (build 165) video bridge omits build headers. Retire this
  // compatibility when a newer build is required; downstream access checks remain.
  if (
    platform === "ios" &&
    minimum <= 165 &&
    build === undefined &&
    req.method === "POST" &&
    nativeRiciVideoRoutes.has(path) &&
    headers["x-korlix-rici-avatar"] === "1" &&
    headers["x-korlix-video-meter"] === "monthly-v1"
  )
    return next();
  const store = platform === "ios" ? "the App Store" : "Google Play";
  res
    .set("Cache-Control", "no-store")
    .status(426)
    .json({
      code: "hub_update_required",
      minimumBuild: minimum,
      error: `Update Korlix AI in ${store} to continue using your account.`,
    });
}
