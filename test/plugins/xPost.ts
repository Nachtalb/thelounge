import fs from "fs";
import path from "path";
import {expect} from "vitest";
import {parseXPost, xPostApiUrl} from "../../server/plugins/xPost";

// Trimmed real FxTwitter API responses
const fixture = (name: string): any =>
	JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/xpost", `${name}.json`), "utf-8"));

describe("X posts", function () {
	describe("xPostApiUrl", function () {
		it("should recognise post links of X, Twitter and their mirrors", function () {
			for (const host of [
				"x.com",
				"www.x.com",
				"mobile.x.com",
				"twitter.com",
				"mobile.twitter.com",
				"fxtwitter.com",
				"fixupx.com",
				"vxtwitter.com",
				"fixvx.com",
				"twittpr.com",
			]) {
				expect(xPostApiUrl(`https://${host}/jack/status/20`)).to.equal(
					"https://api.fxtwitter.com/jack/status/20"
				);
			}
		});

		it("should ignore photo suffixes, query strings and hashes", function () {
			for (const link of [
				"https://x.com/jack/status/20/photo/1",
				"https://x.com/jack/status/20?s=46&t=abc",
				"http://twitter.com/jack/status/20/#m",
			]) {
				expect(xPostApiUrl(link)).to.equal("https://api.fxtwitter.com/jack/status/20");
			}
		});

		it("should not match other links", function () {
			for (const link of [
				"https://x.com/jack",
				"https://x.com/jack/status/",
				"https://x.com/jack/status/abc",
				"https://x.com/jack/status/20abc",
				"https://x.com/jack/likes/20",
				"https://notx.com/jack/status/20",
				"https://x.com.evil.example/jack/status/20",
				"https://api.fxtwitter.com/jack/status/20",
				"ftp://x.com/jack/status/20",
				"not a url",
			]) {
				expect(xPostApiUrl(link), link).to.be.null;
			}
		});
	});

	describe("parseXPost", function () {
		it("should show a text post as a card without a thumbnail", function () {
			expect(parseXPost(fixture("text"))).to.deep.equal({
				head: "jack (@jack)",
				body: "just setting up my twttr",
			});
		});

		it("should use the full image of a single photo", function () {
			expect(parseXPost(fixture("photo"))).to.deep.equal({
				head: "The Ellen Show (@TheEllenShow)",
				body: fixture("photo").tweet.text,
				image: "https://pbs.twimg.com/media/BhxWutnCEAAtEQ6.jpg?name=orig",
			});
		});

		it("should play a single video or gif with its still as thumbnail", function () {
			for (const name of ["video", "gif"]) {
				const [item] = fixture(name).tweet.media.all;
				const post = parseXPost(fixture(name));
				expect(post?.image).to.equal(item.thumbnail_url);
				expect(post?.media).to.equal(item.url);
				expect(post?.openLink).to.be.undefined;
			}
		});

		it("should open posts with several media items on X", function () {
			const post = parseXPost(fixture("multi"));
			expect(post?.image).to.equal(fixture("multi").tweet.media.all[0].url);
			expect(post?.openLink).to.equal(true);
			expect(post?.media).to.be.undefined;
		});

		it("should drop media that is not https on twimg.com", function () {
			for (const url of [
				"http://pbs.twimg.com/media/a.jpg",
				"https://twimg.com.evil.example/a.jpg",
				"https://evil.example/a.jpg",
				"javascript:alert(1)",
				42,
			]) {
				const json = fixture("photo");
				json.tweet.media.all[0].url = url;
				expect(parseXPost(json), String(url)).to.not.have.property("image");
			}

			const video = fixture("video");
			video.tweet.media.all[0].url = "https://evil.example/a.mp4";
			const post = parseXPost(video);
			expect(post?.image).to.equal(video.tweet.media.all[0].thumbnail_url);
			expect(post).to.not.have.property("media");
		});

		it("should fall back to the page preview on API errors", function () {
			for (const json of [
				{code: 404, message: "NOT_FOUND"},
				{code: 200},
				"<!DOCTYPE html>",
				null,
			]) {
				expect(parseXPost(json)).to.be.null;
			}
		});
	});
});
