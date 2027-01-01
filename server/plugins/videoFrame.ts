import childProcess from "child_process";
import Config from "../config";

let available: Promise<boolean> | undefined;
const args = () =>
	(
		"-hide_banner -loglevel error -protocol_whitelist pipe -format_whitelist mov,matroska,ogg " +
		`-max_pixels ${Config.values.prefetchMaxImageMegapixels * 1000 * 1000} ` +
		"-i pipe:0 -frames:v 1 -an -sn -dn -f mjpeg pipe:1"
	).split(" ");

// Video stills are optional: without ffmpeg clients show the video's own first frame
export default {
	available() {
		return (available ??= new Promise((resolve) => {
			const proc = childProcess.spawn("ffmpeg", ["-version"], {stdio: "ignore"});
			proc.on("error", () => resolve(false));
			proc.on("close", (code) => resolve(code === 0));
		}));
	},

	// First frame of a video as JPEG. ffmpeg only reads the given bytes: no network, no files.
	grab(data: Buffer): Promise<Buffer | null> {
		return new Promise((resolve) => {
			const proc = childProcess.spawn("ffmpeg", args(), {stdio: ["pipe", "pipe", "ignore"]});
			const chunks: Buffer[] = [];
			const timer = setTimeout(() => proc.kill("SIGKILL"), 10000);

			proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
			proc.on("error", () => {
				clearTimeout(timer);
				resolve(null);
			});
			proc.on("close", (code) => {
				clearTimeout(timer);
				resolve(code === 0 && chunks.length ? Buffer.concat(chunks) : null);
			});
			// ffmpeg stops reading once it has the frame
			proc.stdin.on("error", () => undefined);
			proc.stdin.end(data);
		});
	},
};
