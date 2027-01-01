// @vitest-environment jsdom
import {expect, vi} from "vitest";
import {nextTick} from "vue";
import {mount} from "@vue/test-utils";
import ImageViewer from "../../../client/components/ImageViewer.vue";
import {key, store} from "../../../client/js/store";

vi.mock("../../../client/js/socket", () => ({default: {on() {}, emit() {}}}));

describe("ImageViewer", () => {
	// jsdom has no layout: a 100px image in a 400px viewer fits, so dragging it does not pan
	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const open = async () => {
		const previews = ["a", "b", "c"].map((name) => ({
			type: "image",
			link: `https://example.com/${name}.png`,
			thumb: `https://example.com/${name}.png`,
			width: 100,
			height: 100,
		}));
		const viewer = mount(ImageViewer, {
			global: {plugins: [[store, key]]},
			attachTo: document.body,
		});
		const vm = viewer.vm as unknown as {channel: any; link: {link: string} | null};
		vm.channel = {id: 1, name: "#test", messages: [{previews}]};
		[, vm.link] = vm.channel.messages[0].previews;
		await nextTick();
		return {viewer, shown: () => vm.link?.link.slice(-5, -4)};
	};

	const touch = (target: Element, type: string, clientX: number, clientY: number) => {
		const point = {clientX, clientY};
		const ended = type === "touchend" || type === "touchcancel";
		const event = new Event(type, {bubbles: true});
		Object.assign(event, {touches: ended ? [] : [point], changedTouches: [point]});
		target.dispatchEvent(event);
	};

	for (const selector of ["#image-viewer", "#image-viewer img"]) {
		it(`flips on a swipe, but not on a tap after a cancelled one (${selector})`, async () => {
			const {viewer, shown} = await open();
			const target = () => document.querySelector(selector)!;

			touch(target(), "touchstart", 300, 100);
			touch(target(), "touchmove", 280, 100);
			touch(target(), "touchcancel", 280, 100);
			touch(target(), "touchstart", 50, 100);
			touch(target(), "touchend", 50, 100);
			await nextTick();
			expect(shown()).to.equal("b");

			touch(target(), "touchstart", 300, 100);
			touch(target(), "touchmove", 200, 100);
			touch(target(), "touchend", 200, 100);
			await nextTick();
			expect(shown()).to.equal("c");
			viewer.unmount();
		});
	}
});
