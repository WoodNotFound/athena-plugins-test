import { BlockList, isIP } from "node:net";

export type AddressClass = "public" | "private";

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  // 198.18.0.0/15, the benchmarking range, counts as public: Clash-style
  // fake-IP proxies resolve every name into it and carry the traffic out.
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  nonPublic.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96],
  // An IPv4 address in another one: translated by a gateway, or in a tunnel.
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  nonPublic.addSubnet(network, prefix, "ipv6");

export function addressClass(address: string): AddressClass {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return addressClass(mapped);
  const family = isIP(address);
  if (!family) throw new Error("invalid_resolved_address");
  return nonPublic.check(address, family === 4 ? "ipv4" : "ipv6") ? "private" : "public";
}
