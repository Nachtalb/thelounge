const hosts = new Set([
	"x.com",
	"twitter.com",
	"fxtwitter.com",
	"fixupx.com",
	"vxtwitter.com",
	"fixvx.com",
	"twittpr.com",
]);

export type XPost = {
	head: string;
	body: string;
	// Card thumbnail: the first photo, or the still of the first video
	image?: string;
	// The video of a post whose only media is a video or gif
	media?: string;
	// Several media items: the thumbnail opens the post instead of the viewer
	openLink?: boolean;
};

// Pointed at a local server by tests
export const fxTwitter = {api: "https://api.fxtwitter.com"};

// The FxTwitter API url of an X/Twitter post link, or null for any other link
export function xPostApiUrl(link: string): string | null {
	let url: URL;

	try {
		url = new URL(link);
	} catch {
		return null;
	}

	if (
		(url.protocol !== "https:" && url.protocol !== "http:") ||
		!hosts.has(url.hostname.replace(/^(www|mobile)\./, ""))
	) {
		return null;
	}

	const match = /^\/(\w{1,15})\/status\/(\d{1,20})(\/|$)/.exec(url.pathname);
	return match ? `${fxTwitter.api}/${match[1]}/status/${match[2]}` : null;
}

function twimgUrl(value: unknown) {
	try {
		const url = new URL(value as string);
		return url.protocol === "https:" && url.hostname.endsWith(".twimg.com") ? url.href : "";
	} catch {
		return "";
	}
}

// Card content of a post from the API's JSON, or null to fall back to the page preview
export function parseXPost(json: unknown): XPost | null {
	const tweet = (json as any)?.tweet;
	const author = tweet?.author;

	if ((json as any)?.code !== 200 || typeof author?.screen_name !== "string") {
		return null;
	}

	const name = typeof author.name === "string" ? author.name : author.screen_name;
	const post: XPost = {
		head: `${name} (@${author.screen_name})`.substring(0, 100),
		body: typeof tweet.text === "string" ? tweet.text.substring(0, 300) : "",
	};
	const items: any[] = Array.isArray(tweet.media?.all) ? tweet.media.all : [];
	const first = items[0];

	if (!first) {
		return post;
	}

	const video = first.type === "video" || first.type === "gif";
	const image = twimgUrl(video ? first.thumbnail_url : first.url);

	if (!image || (!video && first.type !== "photo")) {
		return post;
	}

	post.image = image;

	if (items.length > 1) {
		post.openLink = true;
	} else if (video) {
		const media = twimgUrl(first.url);

		if (media) {
			post.media = media;
		}
	}

	return post;
}
