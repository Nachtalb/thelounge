// Drops metadata blocks without re-encoding; anything unknown or malformed comes back unchanged
const formats = {
	jpeg: [0xff, 0xd8, 0xff],
	png: [0x89, 0x50, 0x4e, 0x47],
	gif: [0x47, 0x49, 0x46, 0x38],
	webp: [0x52, 0x49, 0x46, 0x46],
};

export function detectFormat(head: Buffer) {
	for (const [name, magic] of Object.entries(formats)) {
		if (magic.every((byte, i) => head[i] === byte)) {
			return name === "webp" && head.toString("latin1", 8, 12) !== "WEBP" ? null : name;
		}
	}

	return null;
}

export default function stripMetadata(buf: Buffer): Buffer {
	const strip = {jpeg, png, gif, webp}[detectFormat(buf) ?? ""];

	try {
		return strip ? strip(buf) : buf;
	} catch {
		return buf;
	}
}

function check(condition: boolean) {
	if (!condition) {
		throw new Error("malformed");
	}
}

function jpeg(buf: Buffer) {
	const out = [buf.subarray(0, 2)];

	for (let pos = 2; ; ) {
		check(buf[pos] === 0xff);
		const marker = buf[pos + 1];

		if (marker === 0xda) {
			out.push(buf.subarray(pos));
			return Buffer.concat(out);
		}

		const end = pos + 2 + buf.readUInt16BE(pos + 2);
		check(end <= buf.length);
		const segment = buf.subarray(pos, end);

		if (marker === 0xe1) {
			const value = orientation(segment);

			if (value > 1) {
				const exif = Buffer.from(
					"ffe1002245786966000049492a0008000000010012010300010000000000000000000000",
					"hex"
				);
				exif.writeUInt16LE(value, 28);
				out.push(exif);
			}
		} else if (marker !== 0xed && marker !== 0xfe) {
			out.push(segment);
		}

		pos = end;
	}
}

function orientation(segment: Buffer) {
	if (segment.toString("latin1", 4, 10) !== "Exif\0\0") {
		return 0;
	}

	const tiff = segment.subarray(10);
	const le = tiff.toString("latin1", 0, 2) === "II";
	const u16 = (at: number) => (le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
	const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);

	for (let i = 0, count = u16(ifd); i < count; i++) {
		const entry = ifd + 2 + i * 12;

		if (u16(entry) === 0x0112) {
			return u16(entry + 8);
		}
	}

	return 0;
}

function png(buf: Buffer) {
	const out = [buf.subarray(0, 8)];

	for (let pos = 8; pos < buf.length; ) {
		const end = pos + 12 + buf.readUInt32BE(pos);
		check(end <= buf.length);

		if (!["eXIf", "tEXt", "iTXt", "zTXt"].includes(buf.toString("latin1", pos + 4, pos + 8))) {
			out.push(buf.subarray(pos, end));
		}

		pos = end;
	}

	return Buffer.concat(out);
}

function webp(buf: Buffer) {
	const end = 8 + buf.readUInt32LE(4);
	check(end <= buf.length);
	const chunks: Buffer[] = [];

	for (let pos = 12; pos < end; ) {
		const size = buf.readUInt32LE(pos + 4);
		const next = pos + 8 + size + (size & 1);
		check(next <= end);
		const type = buf.toString("latin1", pos, pos + 4);

		if (type === "VP8X") {
			const chunk = Buffer.from(buf.subarray(pos, next));
			// clear the EXIF and XMP flags
			chunk[8] &= ~0x0c;
			chunks.push(chunk);
		} else if (type !== "EXIF" && type !== "XMP ") {
			chunks.push(buf.subarray(pos, next));
		}

		pos = next;
	}

	const header = Buffer.from(buf.subarray(0, 12));
	header.writeUInt32LE(4 + chunks.reduce((sum, c) => sum + c.length, 0), 4);
	return Buffer.concat([header, ...chunks, buf.subarray(end)]);
}

function gif(buf: Buffer) {
	const colorTable = (packed: number) => (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0);

	const subBlocks = (pos: number) => {
		while (buf[pos]) {
			pos += buf[pos] + 1;
		}

		check(pos < buf.length);
		return pos + 1;
	};

	let pos = 13 + colorTable(buf[10]);
	const out = [buf.subarray(0, pos)];

	for (;;) {
		const start = pos;

		if (buf[pos] === 0x3b) {
			out.push(buf.subarray(pos));
			return Buffer.concat(out);
		}

		if (buf[pos] === 0x2c) {
			check(pos + 10 < buf.length);
			// descriptor, local colour table, LZW code size, then the image data
			pos = subBlocks(pos + 11 + colorTable(buf[pos + 9]));
			out.push(buf.subarray(start, pos));
			continue;
		}

		check(buf[pos] === 0x21);
		const label = buf[pos + 1];
		pos = subBlocks(pos + 2);

		const xmp =
			label === 0xff && buf.toString("latin1", start + 3, start + 14) === "XMP DataXMP";

		if (label !== 0xfe && !xmp) {
			out.push(buf.subarray(start, pos));
		}
	}
}
