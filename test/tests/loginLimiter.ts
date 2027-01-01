import {expect} from "vitest";
import {LoginLimiter} from "../../server/loginLimiter";

describe("Login limiter", function () {
	const ip = "192.0.2.1";

	it("should make an address wait longer after each further failure", function () {
		const limiter = new LoginLimiter();

		for (let i = 0; i < 5; i++) {
			expect(limiter.attempt(ip, 0)).to.equal(true);
		}

		expect(limiter.attempt(ip, 4999)).to.equal(false);
		expect(limiter.attempt("192.0.2.2", 4999)).to.equal(true);
		expect(limiter.attempt(ip, 5000)).to.equal(true);
		expect(limiter.attempt(ip, 14999)).to.equal(false);
		expect(limiter.attempt(ip, 15000)).to.equal(true);
	});

	it("should start over after a login or ten quiet minutes", function () {
		const limiter = new LoginLimiter();

		const block = (now: number) => {
			for (let i = 0; i < 5; i++) {
				limiter.attempt(ip, now);
			}
		};

		block(0);
		limiter.reset(ip);
		expect(limiter.attempt(ip, 1)).to.equal(true);

		block(1);
		const later = 10 * 60 * 1000 + 2;
		expect(limiter.attempt(ip, later)).to.equal(true);
		expect(limiter.attempt(ip, later)).to.equal(true);
	});
});
