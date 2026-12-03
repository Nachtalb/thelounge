// @vitest-environment jsdom
import {expect, vi} from "vitest";

// client/js/socket.ts reads this on import
document.body.dataset.transports = '["polling"]';
const {store} = await import("../../../client/js/store");
const {default: socket} = await import("../../../client/js/socket");
const {default: upload, pastedJpegName, isAnimated} = await import("../../../client/js/upload");

describe("upload while disconnected", function () {
	it("keeps the file and asks for a token once connected again", async function () {
		const emit = vi.spyOn(socket, "emit").mockImplementation(() => socket);
		upload.initialize();
		store.commit("isConnected", false);
		store.commit("currentUserVisibleError", null);

		upload.triggerUpload([new File(["x"], "a.png", {type: "image/png"})]);

		expect(store.state.currentUserVisibleError).to.equal(null);
		expect(emit).not.toHaveBeenCalled();

		store.commit("isConnected", true);
		await Promise.resolve();

		expect(emit).toHaveBeenCalledWith("upload:auth");
		emit.mockRestore();
		upload.abort();
	});
});

describe("pasted images", function () {
	it("uploads PNGs as JPEG and leaves other types alone", function () {
		expect(pastedJpegName(new File(["x"], "image.png", {type: "image/png"}))).to.equal(
			"image.jpg"
		);
		expect(pastedJpegName(new File(["x"], "a.jpg", {type: "image/jpeg"}))).to.equal(null);
	});
});

describe("animated images", function () {
	const bytes = (...parts: (string | number[])[]) =>
		new Blob(parts.map((p) => (typeof p === "string" ? p : new Uint8Array(p))));
	const pngChunk = (type: string) => bytes([0, 0, 0, 0], type, [0, 0, 0, 0]);
	const png = (...types: string[]) =>
		new Blob([bytes([0x89], "PNG\r\n\x1a\n"), ...types.map(pngChunk)]);
	const webp = (chunk: string, flags: number) =>
		bytes(
			"RIFF",
			[0, 0, 0, 0],
			"WEBP",
			chunk,
			[10, 0, 0, 0, flags],
			[0, 0, 0, 0, 0, 0, 0, 0, 0]
		);

	it("detects animated WebP, APNG and AVIF", async function () {
		expect(await isAnimated(webp("VP8X", 0x02))).to.equal(true);
		expect(await isAnimated(png("IHDR", "acTL", "IDAT"))).to.equal(true);
		expect(
			await isAnimated(bytes([0, 0, 0, 24], "ftypavis", [0, 0, 0, 0], "avifmif1"))
		).to.equal(true);
	});

	it("leaves still images to the canvas", async function () {
		expect(await isAnimated(webp("VP8X", 0x08))).to.equal(false);
		expect(await isAnimated(webp("VP8 ", 0))).to.equal(false);
		expect(await isAnimated(png("IHDR", "IDAT", "acTL"))).to.equal(false);
		expect(await isAnimated(bytes([0, 0, 0, 20], "ftypavif", [0, 0, 0, 0], "mif1"))).to.equal(
			false
		);
		expect(await isAnimated(bytes([0xff, 0xd8, 0xff]))).to.equal(false);
	});
});
