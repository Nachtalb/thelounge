const hosts = new Set([
	"youtube.com",
	"www.youtube.com",
	"m.youtube.com",
	"music.youtube.com",
	"youtu.be",
	"youtube-nocookie.com",
	"www.youtube-nocookie.com",
]);

// "90", "90s", "1m30s", "1h2m3s"
const parseTime = (value: string) => {
	const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value);
	return match
		? Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0)
		: 0;
};

export function parseYouTubeLink(link: string): {id: string; start: number} | null {
	let url: URL;

	try {
		url = new URL(link);
	} catch {
		return null;
	}

	if ((url.protocol !== "https:" && url.protocol !== "http:") || !hosts.has(url.hostname)) {
		return null;
	}

	const [first, second, ...rest] = url.pathname.split("/").filter(Boolean);
	let id: string | null = null;

	if (url.hostname === "youtu.be") {
		id = second ? null : first;
	} else if (first === "watch" && !second) {
		id = url.searchParams.get("v");
	} else if (["shorts", "live", "embed"].includes(first) && second && !rest.length) {
		id = second;
	}

	if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) {
		return null;
	}

	return {id, start: parseTime(url.searchParams.get("t") || url.searchParams.get("start") || "")};
}
