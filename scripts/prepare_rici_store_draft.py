"""Stage the existing Rici iOS build for manual release. No review submission."""
from verify_internal_testflight import APP, BUNDLE, ROOT, Apple, resource_id

VERSION = "12.0.9"
NUMBER = "165"
NOTES = ("Start a video call with Rici from the home screen. See your remaining video "
         "minutes before calling, turn your camera or microphone off during the call, "
         "or choose Live Convo Audio.")


def write(api, method, path, data):
    response = api.request(method, ROOT + path, json={"data": data})
    if not response.ok:
        errors = response.json().get("errors", [])
        raise RuntimeError(f"Apple {method} {path}: {response.status_code} " +
                           ", ".join(str(e.get("code", "")) for e in errors))
    return response.json()["data"] if response.content else None


def prepare(api):
    assert api.read("/apps/" + APP)["attributes"]["bundleId"] == BUNDLE
    builds = list(api.rows("/builds", **{
        "filter[app]": APP, "filter[version]": NUMBER,
        "filter[preReleaseVersion.version]": VERSION, "filter[preReleaseVersion.platform]": "IOS"}))
    if len(builds) != 1:
        raise ValueError("Expected exactly one Rici build on this iOS version.")
    build = builds[0]
    bid = resource_id(build, "builds")
    attrs = build["attributes"]
    if attrs["expired"] or attrs["processingState"] != "VALID" or attrs.get("buildAudienceType") == "INTERNAL_ONLY":
        raise ValueError("Build 165 is not eligible for a public App Store version.")
    versions = list(api.rows(f"/apps/{APP}/appStoreVersions", **{"filter[platform]": "IOS",
                         "filter[versionString]": VERSION}))
    if not versions:
        version = write(api, "POST", "/appStoreVersions", {
            "type": "appStoreVersions", "attributes": {"platform": "IOS", "versionString": VERSION, "releaseType": "MANUAL"},
            "relationships": {"app": {"data": {"type": "apps", "id": APP}}, "build": {"data": {"type": "builds", "id": bid}}}})
    else:
        version, = versions
    vid = resource_id(version, "appStoreVersions")
    path = "/appStoreVersions/" + vid
    state = version["attributes"].get("appStoreState") or version["attributes"].get("appVersionState")
    print(f"App Store version {VERSION} state {state}.", flush=True)
    attached = api.read(path + "/relationships/build")
    if state == "PREPARE_FOR_SUBMISSION":
        if attached and attached["id"] != bid:
            raise ValueError("Another build is attached to this draft.")
        if not attached:
            write(api, "PATCH", path + "/relationships/build", {"type": "builds", "id": bid})
        for loc in api.rows(path + "/appStoreVersionLocalizations"):
            if loc["attributes"]["locale"] == "en-US" and not loc["attributes"].get("whatsNew"):
                lid = resource_id(loc, "appStoreVersionLocalizations")
                write(api, "PATCH", "/appStoreVersionLocalizations/" + lid,
                      {"type": "appStoreVersionLocalizations", "id": lid, "attributes": {"whatsNew": NOTES}})
    confirmed = api.read(path + "/relationships/build")
    if not confirmed or confirmed["id"] != bid:
        raise ValueError("The Rici build could not be verified on the App Store version.")
    print(f"Verified App Store version {VERSION} with build {NUMBER}. State {state}. No review or release request sent.")


if __name__ == "__main__":
    prepare(Apple())
