import {expect, vi} from "vitest";
import log from "../../server/log";
import {resolveClientIp} from "../../server/clientIp";

describe("Client address behind proxies", function () {
	it("should use the address the proxy added, not the ones the client sent", function () {
		expect(resolveClientIp("::ffff:10.0.0.5", "203.0.113.9, 192.0.2.1", [])).to.equal(
			"192.0.2.1"
		);
		expect(resolveClientIp("10.0.0.5", undefined, [])).to.equal("10.0.0.5");
		expect(resolveClientIp("10.0.0.5", "203.0.113.9, junk", [])).to.equal("10.0.0.5");
	});

	it("should skip trusted proxies and ignore the header from anyone else", function () {
		const trusted = ["10.0.0.5", "172.16.0.0/12", "2001:db8::/32"];

		expect(resolveClientIp("172.17.0.2", "203.0.113.9, 192.0.2.1, 10.0.0.5", trusted)).to.equal(
			"192.0.2.1"
		);
		expect(resolveClientIp("2001:db8::1", "192.0.2.1", trusted)).to.equal("192.0.2.1");
		expect(resolveClientIp("192.0.2.66", "203.0.113.9", trusted)).to.equal("192.0.2.66");
	});

	it("should warn about invalid entries", function () {
		const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
		expect(resolveClientIp("192.0.2.66", "203.0.113.9", ["nope"])).to.equal("192.0.2.66");
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
	});
});
