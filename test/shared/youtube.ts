import {expect} from "vitest";
import {parseYouTubeLink} from "../../shared/youtube";

const id = "dQw4w9WgXcQ";

describe("parseYouTubeLink", function () {
	it("finds the video id in every link form", function () {
		for (const link of [
			`https://www.youtube.com/watch?v=${id}`,
			`https://youtube.com/watch?feature=share&v=${id}`,
			`https://m.youtube.com/watch?v=${id}`,
			`https://music.youtube.com/watch?v=${id}&list=RD`,
			`https://youtu.be/${id}`,
			`https://youtu.be/${id}?si=abc`,
			`https://www.youtube.com/shorts/${id}`,
			`https://www.youtube.com/live/${id}?feature=shared`,
			`https://www.youtube.com/embed/${id}`,
			`https://www.youtube-nocookie.com/embed/${id}`,
			`http://WWW.YouTube.com/watch?v=${id}`,
		]) {
			expect(parseYouTubeLink(link), link).to.deep.equal({id, start: 0});
		}
	});

	it("reads the start time", function () {
		expect(parseYouTubeLink(`https://youtu.be/${id}?t=90`)).to.deep.equal({id, start: 90});
		expect(parseYouTubeLink(`https://youtu.be/${id}?t=90s`)).to.deep.equal({id, start: 90});
		expect(parseYouTubeLink(`https://www.youtube.com/watch?v=${id}&t=1m30s`)).to.deep.equal({
			id,
			start: 90,
		});
		expect(parseYouTubeLink(`https://www.youtube.com/watch?v=${id}&t=1h2m3s`)).to.deep.equal({
			id,
			start: 3723,
		});
		expect(parseYouTubeLink(`https://www.youtube.com/embed/${id}?start=42`)).to.deep.equal({
			id,
			start: 42,
		});
		expect(parseYouTubeLink(`https://youtu.be/${id}?t=nope`)).to.deep.equal({id, start: 0});
	});

	it("ignores other links and bad ids", function () {
		for (const link of [
			"not a url",
			`https://example.com/watch?v=${id}`,
			`https://youtube.com.evil.com/watch?v=${id}`,
			`https://www.youtube.com/watch?v=${id}x`,
			"https://www.youtube.com/watch?v=short",
			`https://www.youtube.com/watch?v=${id.slice(0, 10)}"`,
			"https://www.youtube.com/watch",
			"https://www.youtube.com/@channel",
			`https://www.youtube.com/channel/${id}`,
			`https://www.youtube.com/shorts/${id}/extra`,
			`https://youtu.be/${id}/extra`,
			`javascript://youtu.be/${id}`,
		]) {
			expect(parseYouTubeLink(link), link).to.equal(null);
		}
	});
});
