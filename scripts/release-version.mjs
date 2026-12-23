export function checkRelease(channel, version) {
  if (!["stable", "beta"].includes(channel) || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version) ||
      version.split(".").some((part) => Number(part) > 0xffffffff)) {
    throw new Error("Expected beta or stable and a numeric major.minor.patch version");
  }
}
