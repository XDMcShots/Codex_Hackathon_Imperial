import { BlockList, isIP } from "node:net";

const excludedV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  excludedV4.addSubnet(address, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const excludedV6 = new BlockList();
excludedV6.addSubnet("2001:db8::", 32, "ipv6");
excludedV6.addSubnet("2002::", 16, "ipv6");

export function validCountryGeoipIp(value: unknown): string | undefined {
  if (typeof value !== "string" || value.includes("%")) return;
  const version = isIP(value);
  if (version === 4 && !excludedV4.check(value, "ipv4")) return value;
  if (
    version === 6 &&
    globalV6.check(value, "ipv6") &&
    !excludedV6.check(value, "ipv6")
  )
    return value;
}

/** Only after page/choice admission; deployment must have Railway as its sole public ingress. */
export function readCountryGeoipIp(
  headers: Pick<Headers, "get">,
  source: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (source.ANALYTICS_COUNTRY_GEOIP_V1 !== "enabled") return;
  try {
    return validCountryGeoipIp(headers.get("x-real-ip"));
  } catch {
    // An unavailable location must not suppress the existing page count.
    return;
  }
}
