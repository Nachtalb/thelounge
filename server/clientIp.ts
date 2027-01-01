import net from "net";
import log from "./log";

function normalize(ip: string) {
	return ip.trim().replace(/^::ffff:(?=\d+\.)/i, "");
}

function createMatcher(trusted: string[]) {
	const list = new net.BlockList();

	for (const entry of trusted) {
		const [address, prefix] = entry.split("/");
		const type = net.isIPv6(address) ? "ipv6" : "ipv4";

		try {
			if (prefix === undefined) {
				list.addAddress(address, type);
			} else {
				list.addSubnet(address, Number(prefix), type);
			}
		} catch {
			log.warn(`Invalid address "${entry}" in trustedProxies, ignoring it`);
		}
	}

	return (ip: string) => list.check(ip, net.isIPv6(ip) ? "ipv6" : "ipv4");
}

// Address of a client behind reverse proxies. Every proxy appends the address it got the
// request from, so only the end of X-Forwarded-For can be trusted: the client picks the rest.
// Without `trusted` any peer counts as the one proxy in front of The Lounge.
export function resolveClientIp(peer: string, forwardedFor: string | undefined, trusted: string[]) {
	const isTrusted = trusted.length ? createMatcher(trusted) : () => false;
	let ip = normalize(peer);

	if (trusted.length && !isTrusted(ip)) {
		return ip;
	}

	for (const hop of (forwardedFor || "").split(",").map(normalize).reverse()) {
		if (!net.isIP(hop)) {
			break;
		}

		ip = hop;

		if (!isTrusted(hop)) {
			break;
		}
	}

	return ip;
}
