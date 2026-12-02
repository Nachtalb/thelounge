import {expect} from "vitest";
import stripMetadata from "../../server/plugins/stripMetadata";

const b = (...parts: (string | number[] | Buffer)[]) =>
	Buffer.concat(
		parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p)))
	);
const u16be = (n: number) => [n >> 8, n & 0xff];
const u32be = (n: number) => [0, 0, ...u16be(n)];
const u32le = (n: number) => [n & 0xff, (n >> 8) & 0xff, 0, 0];

describe("stripMetadata", function () {
	describe("JPEG", function () {
		const seg = (marker: number, data: Buffer) =>
			b([0xff, marker], u16be(data.length + 2), data);
		const exif = (orientation: number) =>
			seg(
				0xe1,
				b(
					"Exif\0\0II*\0",
					[8, 0, 0, 0, 2, 0],
					[0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0],
					[0x25, 0x88, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0],
					[0, 0, 0, 0],
					"GPS 47.05N 8.31E"
				)
			);
		const icc = seg(0xe2, b("ICC_PROFILE\0", [1, 1], "profile"));
		const scan = b([0xff, 0xdb, 0, 4, 0, 0, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
		const jpeg = (orientation: number) =>
			b(
				[0xff, 0xd8],
				seg(0xe0, b("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0])),
				exif(orientation),
				seg(0xe1, b("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>")),
				icc,
				seg(0xed, b("Photoshop 3.0\0IPTC")),
				seg(0xfe, b("my comment")),
				scan
			);

		it("drops EXIF, XMP, IPTC and comments, keeps ICC and pixels", function () {
			const out = stripMetadata(jpeg(1)).toString("latin1");

			for (const gone of ["Exif", "GPS", "xmpmeta", "Photoshop", "my comment"]) {
				expect(out).not.to.contain(gone);
			}

			expect(out).to.contain(icc.toString("latin1"));
			expect(out.endsWith(scan.toString("latin1"))).to.equal(true);
		});

		it("keeps the orientation in a minimal EXIF", function () {
			const out = stripMetadata(jpeg(6));
			const at = out.indexOf("Exif\0\0II");

			expect(out.toString("latin1")).not.to.contain("GPS");
			expect(out.readUInt16BE(at - 2)).to.equal(34);
			expect(out.readUInt16LE(at + 6 + 10)).to.equal(0x0112);
			expect(out.readUInt16LE(at + 6 + 18)).to.equal(6);
			expect(out.indexOf(icc)).to.equal(at + 32);
		});

		it("returns malformed input unchanged", function () {
			const broken = jpeg(6).subarray(0, 30);
			expect(stripMetadata(broken)).to.equal(broken);
		});
	});

	describe("PNG", function () {
		const chunk = (type: string, data = "x") => b(u32be(data.length), type, data, [1, 2, 3, 4]);
		const kept = ["IHDR", "iCCP", "acTL", "fcTL", "IDAT", "fdAT", "IEND"].map((t) => chunk(t));
		const png = b(
			[0x89],
			"PNG\r\n\x1a\n",
			kept[0],
			kept[1],
			chunk("tEXt", "Comment\0secret"),
			kept[2],
			kept[3],
			chunk("eXIf", "MM\0*gps"),
			kept[4],
			chunk("iTXt", "XML:com.adobe.xmp"),
			chunk("zTXt", "Raw profile"),
			kept[5],
			kept[6]
		);

		it("drops text and EXIF chunks, keeps everything else byte for byte", function () {
			expect(stripMetadata(png)).to.deep.equal(b(png.subarray(0, 8), ...kept));
		});

		it("returns malformed input unchanged", function () {
			const broken = b(png.subarray(0, 8), u32be(9999), "IHDR");
			expect(stripMetadata(broken)).to.equal(broken);
		});
	});

	describe("WebP", function () {
		const chunk = (type: string, data: string) =>
			b(type, u32le(data.length), data, data.length & 1 ? [0] : []);

		const riff = (...chunks: Buffer[]) => {
			const body = b("WEBP", ...chunks);
			return b("RIFF", u32le(body.length), body);
		};

		const vp8x = (flags: number) => chunk("VP8X", String.fromCharCode(flags) + "\0".repeat(9));
		const frames = [chunk("ICCP", "profile"), chunk("ANIM", "loop00"), chunk("ANMF", "frame")];

		it("drops EXIF and XMP and fixes the header", function () {
			const webp = riff(
				vp8x(0x2e),
				...frames,
				chunk("EXIF", "MM\0*gps"),
				chunk("XMP ", "<x:xmpmeta/>")
			);

			expect(stripMetadata(webp)).to.deep.equal(riff(vp8x(0x22), ...frames));
		});

		it("returns malformed input unchanged", function () {
			const broken = riff(vp8x(0x2e), ...frames).subarray(0, 40);
			expect(stripMetadata(broken)).to.equal(broken);
		});
	});

	describe("GIF", function () {
		const header = b("GIF89a", [1, 0, 1, 0, 0x80, 0, 0], [0, 0, 0, 255, 255, 255]);
		const loop = b([0x21, 0xff, 11], "NETSCAPE2.0", [3, 1, 0, 0, 0]);
		const frame = b(
			[0x21, 0xf9, 4, 0, 10, 0, 0, 0],
			[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
			[2, 2, 0x44, 0x01, 0]
		);
		const gif = b(
			header,
			loop,
			b([0x21, 0xfe, 6], "secret", [0]),
			b([0x21, 0xff, 11], "XMP DataXMP", [12], "<x:xmpmeta/>", [0]),
			frame,
			frame,
			[0x3b]
		);

		it("drops comments and XMP, keeps the loop and frames", function () {
			expect(stripMetadata(gif)).to.deep.equal(b(header, loop, frame, frame, [0x3b]));
		});

		it("returns malformed input unchanged", function () {
			const broken = gif.subarray(0, gif.length - 8);
			expect(stripMetadata(broken)).to.equal(broken);
		});
	});

	it("leaves other files alone", function () {
		const mp4 = b([0, 0, 0, 24], "ftypisom", [0, 0, 2, 0], "isomiso2", "Exif GPS");
		expect(stripMetadata(mp4)).to.equal(mp4);
	});
});
