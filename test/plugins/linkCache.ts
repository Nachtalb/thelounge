import fs from "fs";
import os from "os";
import path from "path";
import childProcess from "child_process";
import sharp from "sharp";
import {expect, vi} from "vitest";
import util from "../util";
import Config from "../../server/config";
import previewCache from "../../server/plugins/previewCache";
import videoFrame from "../../server/plugins/videoFrame";
import type {LinkPreview} from "../../shared/types/msg";
import link, {
	addVideoStill,
	backfillPreviews,
	refillPreviews,
	routeCachedImage,
} from "../../server/plugins/irc-events/link";

describe("Link plugin with preview cache", function () {
	const testImagePath = path.resolve("client/public/img/logo-grey-bg-120x120px.png");

	let app: ReturnType<typeof util.createWebserver>;
	let _makeUrl: (_path: string) => string;
	let requests: Record<string, number>;
	let irc: any;
	let network: any;
	let photo: Buffer;
	let animation: Buffer;

	// Smooth pictures: noise made encoding the fixtures and their thumbnails take seconds
	const picture = (width: number, height: number, x = 0.5) =>
		sharp(
			Buffer.from(
				`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
					`<linearGradient id="g"><stop stop-color="#f80"/><stop offset="1" stop-color="#08f"/></linearGradient>` +
					`<rect width="100%" height="100%" fill="url(#g)"/>` +
					`<circle cx="${width * x}" cy="${height / 2}" r="${
						height / 3
					}" fill="#3c3"/></svg>`
			)
		);

	beforeAll(async function () {
		photo = await picture(1000, 750).jpeg().toBuffer();
		const frames = await Promise.all(
			[0.3, 0.7].map((x) => picture(700, 525, x).png().toBuffer())
		);
		animation = await sharp(frames, {join: {animated: true}})
			.gif()
			.toBuffer();

		app = util.createWebserver((req) => {
			const urlPath = new URL(req.url).pathname;
			requests[urlPath] = (requests[urlPath] || 0) + 1;
		});
		_makeUrl = app.url;
		app.get("/page", () =>
			util.send("<title>cached title</title><meta property='og:image' content='/image.png'>")
		);
		app.get("/image.png", () => new Response(Bun.file(testImagePath)));
		app.get("/photo-page", () =>
			util.send("<title>photo title</title><meta property='og:image' content='/photo.jpg'>")
		);
		app.get("/photo.jpg", () => util.send(photo, "image/jpeg"));
		app.get("/anim.gif", () => util.send(animation, "image/gif"));
		app.get("/broken.jpg", () => util.send("not a jpeg", "image/jpeg"));
		app.get("/preview-cache/:hash", (req, params) => routeCachedImage(req, params.hash));
	}, 60000);

	afterAll(function () {
		return app.stop();
	});

	beforeEach(async function () {
		await previewCache.flush();
		fs.rmSync(Config.getPreviewCachePath(), {recursive: true, force: true});
		requests = {};
		irc = util.createClient();
		network = util.createNetwork();
		Config.values.prefetch = true;
		Config.values.prefetchCache = true;
	});

	afterEach(function () {
		Config.values.prefetch = false;
		Config.values.prefetchCache = false;
	});

	function preview(url: string): Promise<any> {
		const message = irc.createMessage({text: url});
		link(irc, network.channels[0], message, message.text);
		return new Promise((resolve) => {
			irc.once("msg:preview", (data) => {
				resolve(data.preview);
			});
		});
	}

	it("should keep a user's own filter rules out of the shared cache", async function () {
		const blocking = util.createClient() as any;
		blocking.config.clientSettings = {previewFilters: "||127.0.0.1^"};
		const message = blocking.createMessage({text: _makeUrl("page")});
		const shown: unknown[] = [];
		blocking.on("msg:preview", (data) => shown.push(data));

		// Blocked for that user: no fetch, nothing cached
		link(blocking, network.channels[0], message, message.text);
		expect(message.previews).to.deep.equal([]);
		await previewCache.flush();
		expect(await previewCache.getPreview(_makeUrl("page"))).to.equal(null);
		expect(requests["/page"]).to.equal(undefined);

		// Others still get (and cache) the preview
		const other = await preview(_makeUrl("page"));
		expect(other.head).to.equal("cached title");
		await previewCache.flush();
		expect(await previewCache.getPreview(_makeUrl("page"))).to.not.equal(null);

		// The cached preview is still not shown to the blocking user
		const again = blocking.createMessage({text: _makeUrl("page")});
		link(blocking, network.channels[0], again, again.text);
		expect(again.previews).to.deep.equal([]);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(shown).to.deep.equal([]);
		expect(requests["/page"]).to.equal(1);
	});

	it("should fetch a url once and serve repeats from the cache", async function () {
		const first = await preview(_makeUrl("page"));
		const hash = previewCache.hash(_makeUrl("image.png"));

		expect(first.head).to.equal("cached title");
		expect(first.thumb).to.equal(`preview-cache/${hash}.avif`);
		expect(first.full).to.equal(`preview-cache/${hash}`);
		expect(fs.existsSync(previewCache.getPath(hash, "img"))).to.be.true;

		const second = await preview(_makeUrl("page"));

		expect(second).to.deep.equal(first);
		expect(requests).to.deep.equal({"/page": 1, "/image.png": 1});
	});

	it("should cache an image link once, ignoring its fragment", async function () {
		const result = await preview(_makeUrl("image.png#fragment"));
		const hash = previewCache.hash(_makeUrl("image.png"));

		expect(result.type).to.equal("image");
		expect(result.full).to.equal(`preview-cache/${hash}`);

		const entry = await previewCache.read(hash);
		expect(entry?.image).to.equal("image/png");
		expect(entry?.preview?.type).to.equal("image");
	});

	it("should serve cached images and fetch missing ones on the fly", async function () {
		const thumb = (await preview(_makeUrl("page"))).full;
		const hash = thumb.split("/")[1];

		let res = await fetch(_makeUrl(thumb));
		expect(res.status).to.equal(200);
		expect(res.headers.get("content-type")).to.equal("image/png");
		expect(requests["/image.png"]).to.equal(1);

		fs.unlinkSync(previewCache.getPath(hash, "img"));
		res = await fetch(_makeUrl(thumb));

		expect(res.status).to.equal(200);
		expect(Buffer.from(await res.arrayBuffer())).to.deep.equal(fs.readFileSync(testImagePath));
		expect(requests["/image.png"]).to.equal(2);
		expect(fs.existsSync(previewCache.getPath(hash, "img"))).to.be.true;
	});

	it("should serve a small avif thumbnail and keep the full image", async function () {
		const result = await preview(_makeUrl("photo.jpg"));
		const hash = previewCache.hash(_makeUrl("photo.jpg"));
		expect(result.thumb).to.equal(`preview-cache/${hash}.avif`);
		expect([result.width, result.height]).to.deep.equal([1000, 750]);
		expect(result.placeholder).to.match(/^data:image\/webp;base64,/);
		expect(result.placeholder.length).to.be.below(300);

		let res = await fetch(_makeUrl(result.thumb));
		expect(res.headers.get("content-type")).to.equal("image/avif");
		const thumb = Buffer.from(await res.arrayBuffer());
		const meta = await sharp(thumb).metadata();
		expect([meta.width, meta.height]).to.deep.equal([640, 480]);
		expect(thumb.length).to.be.below(photo.length / 4);

		res = await fetch(_makeUrl(result.full));
		expect(res.headers.get("content-type")).to.equal("image/jpeg");
		expect(Buffer.from(await res.arrayBuffer())).to.deep.equal(photo);
		expect(requests["/photo.jpg"]).to.equal(1);
	});

	it("should add the full image size and placeholder to previews cached without them", async function () {
		const url = _makeUrl("photo.jpg");
		const result = await preview(url);
		await previewCache.flush();
		const {width, height, placeholder, ...old} = result;
		await previewCache.update(url, {preview: old});

		expect(await previewCache.getPreview(url)).to.include({width, height, placeholder});
		await previewCache.flush();
		// Stored: later hits don't read the image again
		fs.unlinkSync(previewCache.getPath(result.full.split("/")[1], "img"));
		const cached = await previewCache.getPreview(url);
		expect(cached).to.include({width, height, placeholder});
	});

	it("should keep gifs animated in a webp thumbnail", async function () {
		const result = await preview(_makeUrl("anim.gif"));
		expect(result.thumb).to.equal(`${result.full}.webp`);
		expect([result.width, result.height]).to.deep.equal([700, 525]);

		const res = await fetch(_makeUrl(result.thumb));
		expect(res.headers.get("content-type")).to.equal("image/webp");
		const meta = await sharp(Buffer.from(await res.arrayBuffer()), {animated: true}).metadata();
		expect(meta.pages).to.equal(2);
		expect([meta.width, meta.pageHeight]).to.deep.equal([640, 480]);
	});

	it("should serve the original when no thumbnail can be made", async function () {
		const result = await preview(_makeUrl("broken.jpg"));
		const res = await fetch(_makeUrl(result.thumb));

		expect(res.status).to.equal(200);
		expect(res.headers.get("content-type")).to.equal("image/jpeg");
		expect(await res.text()).to.equal("not a jpeg");
	});

	it("should not preview images with too many pixels", async function () {
		// 1000x750 photo, 0.75 megapixels
		Config.values.prefetchMaxImageMegapixels = 0.7;

		try {
			const message = irc.createMessage({text: _makeUrl("photo.jpg")});
			link(irc, network.channels[0], message, message.text);
			await vi.waitFor(() => expect(message.previews).to.deep.equal([]));

			const page = await preview(_makeUrl("photo-page"));
			expect(page.head).to.equal("photo title");
			expect(page.thumb).to.equal("");
			expect(page.imageUrl).to.equal(undefined);

			// Recorded before, but the source is over the limit now
			const url = _makeUrl("photo.jpg");
			await previewCache.update(url, {image: "image/jpeg"});
			const res = await fetch(_makeUrl(`preview-cache/${previewCache.hash(url)}`));
			expect(res.status).to.equal(404);
		} finally {
			Config.values.prefetchMaxImageMegapixels = 50;
		}
	});

	it("should show long animations without a smaller copy", async function () {
		// Two frames of 700x525: 0.37 megapixels each, 0.74 together
		Config.values.prefetchMaxImageMegapixels = 0.5;

		try {
			const result = await preview(_makeUrl("anim.gif"));
			expect(result.type).to.equal("image");
			const res = await fetch(_makeUrl(result.thumb));
			expect(res.headers.get("content-type")).to.equal("image/gif");
		} finally {
			Config.values.prefetchMaxImageMegapixels = 50;
		}
	});

	it("should refuse hashes that are not recorded preview images", async function () {
		await preview(_makeUrl("page"));

		for (const hash of [
			"0".repeat(64),
			"not-a-hash",
			previewCache.hash(_makeUrl("page")), // recorded as link, not as image
		]) {
			const res = await fetch(_makeUrl(`preview-cache/${hash}`));
			expect(res.status).to.equal(404);
		}
	});

	it("should behave as before when the cache is disabled", async function () {
		Config.values.prefetchCache = false;

		const result = await preview(_makeUrl("page"));

		expect(result.thumb).to.equal(_makeUrl("image.png"));
		expect(fs.existsSync(Config.getPreviewCachePath())).to.be.false;
	});

	describe("video stills", function () {
		const hasFfmpeg = childProcess.spawnSync("ffmpeg", ["-version"]).status === 0;

		const video = (name: string): LinkPreview => {
			const url = _makeUrl(name);
			return {type: "video", link: url, media: url, head: "", body: "", thumb: "", size: -1};
		};

		beforeAll(function () {
			let clip = Buffer.from("not a video");

			if (hasFfmpeg) {
				const file = path.join(os.tmpdir(), `lounge-clip-${process.pid}.mp4`);
				childProcess.execFileSync("ffmpeg", [
					...[
						"-loglevel",
						"error",
						"-y",
						"-f",
						"lavfi",
						"-i",
						"testsrc=size=160x120:rate=10",
					],
					...["-t", "1", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file],
				]);
				clip = fs.readFileSync(file);
				fs.rmSync(file);
			}

			app.get("/clip.mp4", () => util.send(clip, "video/mp4"));
			// Only the end of the file, without its index: no frame can be read
			app.get("/cut.mp4", () => util.send(clip.subarray(clip.length - 2000), "video/mp4"));
		});

		afterEach(function () {
			vi.restoreAllMocks();
		});

		it.skipIf(!hasFfmpeg)("should make a thumbnail of the first frame", async function () {
			const still = video("clip.mp4");
			await addVideoStill(still);
			const hash = previewCache.hash(_makeUrl("clip.mp4"));

			expect(still.thumb).to.equal(`preview-cache/${hash}.avif`);
			expect([still.width, still.height]).to.deep.equal([160, 120]);
			expect(still.placeholder).to.match(/^data:image\/webp;base64,/);
			expect(still.full).to.equal(undefined);

			const res = await fetch(_makeUrl(still.thumb));
			expect(res.headers.get("content-type")).to.equal("image/avif");
		});

		it.skipIf(!hasFfmpeg)(
			"should leave a video it can't read without a still",
			async function () {
				const still = video("cut.mp4");
				await addVideoStill(still);
				expect(still.thumb).to.equal("");
			}
		);

		it("should use the frame ffmpeg returns", async function () {
			vi.spyOn(videoFrame, "available").mockResolvedValue(true);
			const grab = vi.spyOn(videoFrame, "grab").mockResolvedValue(photo);
			const still = video("clip.mp4");
			await addVideoStill(still);

			expect(grab).toHaveBeenCalledOnce();
			expect(still.thumb).to.match(/^preview-cache\/[0-9a-f]{64}\.avif$/);
			expect([still.width, still.height]).to.deep.equal([1000, 750]);
		});

		it("should keep the preview when ffmpeg fails", async function () {
			vi.spyOn(videoFrame, "available").mockResolvedValue(true);
			vi.spyOn(videoFrame, "grab").mockResolvedValue(null);
			const still = video("clip.mp4");
			await addVideoStill(still);
			expect(still.thumb).to.equal("");
		});

		it("should not download the video without ffmpeg", async function () {
			vi.spyOn(videoFrame, "available").mockResolvedValue(false);
			const still = video("clip.mp4");
			await addVideoStill(still);

			expect(still.thumb).to.equal("");
			expect(requests["/clip.mp4"]).to.equal(undefined);
		});
	});

	describe("history backfill", function () {
		it("should fill previews of history messages and emit msg:preview", async function () {
			const message = irc.createMessage({type: "message", text: `look ${_makeUrl("page")}`});
			const emitted = new Promise<any>((resolve) => {
				irc.once("msg:preview", (data) => {
					resolve(data);
				});
			});

			backfillPreviews(irc, network.channels[0], [message]);

			expect(message.previews[0].type).to.equal("loading");

			const data = await emitted;

			expect(data.id).to.equal(message.id);
			expect(data.chan).to.equal(network.channels[0].id);
			expect(data.preview.head).to.equal("cached title");
			expect(message.previews).to.deep.equal([data.preview]);
		});

		it("should use the cache for urls fetched before", async function () {
			await preview(_makeUrl("page"));
			const message = irc.createMessage({type: "message", text: _makeUrl("page")});
			const emitted = new Promise<void>((resolve) => {
				irc.once("msg:preview", () => {
					resolve();
				});
			});

			backfillPreviews(irc, network.channels[0], [message]);
			await emitted;

			expect(message.previews[0].head).to.equal("cached title");
			expect(requests["/page"]).to.equal(1);
		});

		it("should skip messages with previews, other types and repeats", function () {
			const withPreview = irc.createMessage({type: "message", text: _makeUrl("page")});
			withPreview.previews = [{link: "x"}];
			const notice = irc.createMessage({type: "notice", text: _makeUrl("page")});
			const message = irc.createMessage({type: "message", text: "no links here"});

			backfillPreviews(irc, network.channels[0], [withPreview, notice, message]);
			message.text = _makeUrl("page");
			backfillPreviews(irc, network.channels[0], [message]);

			expect(withPreview.previews).to.deep.equal([{link: "x"}]);
			expect(notice.previews).to.deep.equal([]);
			expect(message.previews).to.deep.equal([]);
		});

		it("should skip senders and channels with previews disabled", function () {
			const fromNick = irc.createMessage({
				type: "message",
				text: _makeUrl("page"),
				from: {nick: "Spammer"},
			});
			const inChan = irc.createMessage({type: "message", text: _makeUrl("page")});
			irc.networks = [network];

			network.mediaPreviewBlocklist = ["spammer"];
			backfillPreviews(irc, network.channels[0], [fromNick]);
			network.mediaPreviewBlocklist = [network.channels[0].name.toUpperCase()];
			backfillPreviews(irc, network.channels[0], [inChan]);

			expect(fromNick.previews).to.deep.equal([]);
			expect(inChan.previews).to.deep.equal([]);
		});

		it("should fetch the previews of a sender again when they are enabled", async function () {
			const message = irc.createMessage({
				id: 7,
				type: "message",
				text: _makeUrl("page"),
				from: {nick: "Spammer"},
			});
			const other = irc.createMessage({id: 8, type: "message", text: _makeUrl("page")});
			const chan = network.channels[0];
			chan.messages = [message, other];
			irc.networks = [network];
			const emitted: any[] = [];
			const done = new Promise<void>((resolve) => {
				irc.on("msg:preview", (data) => {
					emitted.push(data);

					if (data.preview.type !== "loading") {
						resolve();
					}
				});
			});

			refillPreviews(irc, network, "spammer");

			expect(emitted[0]).to.deep.include({id: 7, chan: chan.id});
			expect(emitted[0].preview.type).to.equal("loading");
			await done;
			expect(message.previews[0].head).to.equal("cached title");
			expect(other.previews).to.deep.equal([]);
		});

		it("should fetch the most recently requested history first", async function () {
			const started: string[] = [];
			let release!: () => void;
			const released = new Promise<void>((resolve) => (release = resolve));
			app.get("/held/:n", async (req, params) => {
				started.push(params.n);
				await released;
				return util.send(`<title>${params.n}</title>`);
			});
			const history: any[] = [];

			for (const n of ["a", "b", "c", "d", "older", "oldest"]) {
				history.push(irc.createMessage({type: "message", text: _makeUrl(`held/${n}`)}));
			}

			let emitted = 0;
			const done = new Promise<void>((resolve) => {
				irc.on("msg:preview", () => ++emitted === 6 && resolve());
			});

			// Links are queued once their cache lookup missed
			const lookups = vi.spyOn(previewCache, "getPreview");
			const queued = () =>
				Promise.all(lookups.mock.results.map((result) => result.value as Promise<unknown>));

			// Four fetches run at once, the fifth waits; then older history is loaded
			backfillPreviews(irc, network.channels[0], history.slice(0, 5));
			await queued();
			backfillPreviews(irc, network.channels[0], history.slice(5));
			await queued();
			release();
			await done;

			expect(started[4]).to.equal("oldest");
		});

		it("should do nothing when the cache is disabled", function () {
			Config.values.prefetchCache = false;
			const message = irc.createMessage({type: "message", text: _makeUrl("page")});

			backfillPreviews(irc, network.channels[0], [message]);

			expect(message.previews).to.deep.equal([]);
		});
	});
});
