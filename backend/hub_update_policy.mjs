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
