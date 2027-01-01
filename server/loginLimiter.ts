// Slows down password guessing: after a few failed logins an address has to wait before
// its next attempt, longer each time. Counted when an attempt starts, so parallel ones count too.
const freeAttempts = 5;
const firstWait = 5 * 1000;
const maxWait = 60 * 1000;
const forgetAfter = 10 * 60 * 1000;
const maxEntries = 10000;

type Entry = {attempts: number; blockedUntil: number; last: number};

export class LoginLimiter {
	private entries = new Map<string, Entry>();

	// Whether `ip` may try a password now; counts the attempt if so
	attempt(ip: string, now = Date.now()) {
		let entry = this.entries.get(ip);

		if (!entry || now - entry.last > forgetAfter) {
			this.prune(now);
			entry = {attempts: 0, blockedUntil: 0, last: now};
			this.entries.set(ip, entry);
		}

		if (now < entry.blockedUntil) {
			return false;
		}

		entry.last = now;
		entry.attempts++;

		if (entry.attempts >= freeAttempts) {
			const wait = Math.min(firstWait * 2 ** (entry.attempts - freeAttempts), maxWait);
			entry.blockedUntil = now + wait;
		}

		return true;
	}

	// The login succeeded
	reset(ip: string) {
		this.entries.delete(ip);
	}

	clear() {
		this.entries.clear();
	}

	private prune(now: number) {
		if (this.entries.size < maxEntries) {
			return;
		}

		for (const [ip, entry] of this.entries) {
			if (now - entry.last > forgetAfter) {
				this.entries.delete(ip);
			}
		}
	}
}

export default new LoginLimiter();
