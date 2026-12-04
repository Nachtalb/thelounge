import fs from "fs";
import path from "path";
import {expect} from "vitest";
import util from "../util";
import Config from "../../server/config";
import previewCache from "../../server/plugins/previewCache";
import link, {backfillPreviews} from "../../server/plugins/irc-events/link";
import {fxTwitter} from "../../server/plugins/xPost";

describe("Link plugin with X posts in the preview cache", function () {
	const post = fs.readFileSync(path.join(__dirname, "../fixtures/xpost/text.json"), "utf-8");

	let app: ReturnType<typeof util.createWebserver>;
	let requests: Record<string, number>;
	let irc: any;
	let network: any;
	const url = "https://x.com/jack/status/20";

	const oldCard = (extra = {}) => ({
		type: "link",
		head: "page title",
		body: "",
		thumb: "",
		size: -1,
		link: url,
		shown: null,
		...extra,
	});

	beforeAll(function () {
		app = util.createWebserver((req) => {
			const urlPath = new URL(req.url).pathname;
			requests[urlPath] = (requests[urlPath] || 0) + 1;
		});
		app.get("/jack/status/20", () => util.send(post, "application/json"));
		fxTwitter.api = app.url("").slice(0, -1);
	});

	afterAll(function () {
		fxTwitter.api = "https://api.fxtwitter.com";
		return app.stop();
	});

	beforeEach(async function () {
		await previewCache.flush();
		fs.rmSync(Config.getPreviewCachePath(), {recursive: true, force: true});
		requests = {};
		irc = util.createClient();
		network = util.createNetwork();
		irc.networks = [network];
		Config.values.prefetch = true;
		Config.values.prefetchCache = true;
	});

	afterEach(function () {
		Config.values.prefetch = false;
		Config.values.prefetchCache = false;
	});

	function preview(): Promise<any> {
		const message = irc.createMessage({text: url});
		link(irc, network.channels[0], message, message.text);
		return new Promise((resolve) => {
			irc.once("msg:preview", (data) => resolve(data.preview));
		});
	}

	it("should fetch a card cached before FxTwitter again and replace it", async function () {
		await previewCache.setPreview(url, oldCard() as any);

		const card = await preview();

		expect(card.head).to.equal("jack (@jack)");
		expect(card.xApi).to.equal(true);
		expect(requests).to.deep.equal({"/jack/status/20": 1});
		await previewCache.flush();
		expect((await previewCache.getPreview(url))?.head).to.equal("jack (@jack)");
	});

	it("should serve a card read through FxTwitter from the cache", async function () {
		await previewCache.setPreview(url, oldCard({head: "cached card", xApi: true}) as any);

		expect((await preview()).head).to.equal("cached card");
		expect(requests).to.deep.equal({});
	});

	it("should refresh a stale card of a history message once", async function () {
		await previewCache.setPreview(url, oldCard() as any);
		const message = irc.createMessage({type: "message", text: url});
		const emitted = new Promise<any>((resolve) => {
			irc.once("msg:preview", (data) => resolve(data));
		});

		backfillPreviews(irc, network.channels[0], [message]);
		const data = await emitted;

		expect(data.id).to.equal(message.id);
		expect(data.preview.head).to.equal("jack (@jack)");
		expect(message.previews).to.deep.equal([data.preview]);

		message.previews = [];
		backfillPreviews(irc, network.channels[0], [message]);
		expect(message.previews).to.deep.equal([]);
		expect(requests).to.deep.equal({"/jack/status/20": 1});
	});
});
