// @vitest-environment jsdom
import {expect, vi} from "vitest";
import {nextTick, reactive} from "vue";
import {mount} from "@vue/test-utils";
import MessageList from "../../../client/components/MessageList.vue";
import {key, store} from "../../../client/js/store";

vi.mock("../../../client/js/socket", () => ({default: {on() {}, emit() {}}}));
vi.mock("../../../client/js/router", () => ({default: {}, navigate() {}, switchToChannel() {}}));

const line = 20;
const viewport = 400;

// jsdom has no layout: every line is 20px high in a 400px view, and the virtualizer's own
// styles (list height, row offsets) place the rows
const isChat = (el: Element) => el.classList.contains("chat");
const list = (el: Element) => el.querySelector<HTMLElement>(".messages > div");
const px = (value = "") => parseFloat(value) || 0;

const height = (el: Element) => {
	if (isChat(el)) {
		return viewport;
	}

	const open = el.querySelector('[data-type="condensed"]:not(.closed)');
	return line * (open ? open.querySelectorAll(".msg").length + 1 : 1);
};

class FakeResizeObserver {
	static all = new Set<FakeResizeObserver>();
	sizes = new Map<Element, number>();

	constructor(private callback: (entries: unknown[]) => void) {
		FakeResizeObserver.all.add(this);
	}

	observe(el: Element) {
		this.sizes.set(el, -1);
	}

	unobserve(el: Element) {
		this.sizes.delete(el);
	}

	disconnect() {
		FakeResizeObserver.all.delete(this);
	}

	measure() {
		const changed = [...this.sizes].filter(([el, size]) => height(el) !== size);

		for (const [el] of changed) {
			this.sizes.set(el, height(el));
		}

		if (changed.length) {
			this.callback(
				changed.map(([target]) => ({
					target,
					contentRect: {width: viewport, height: height(target)},
				}))
			);
		}
	}
}

const settle = async () => {
	for (let frame = 0; frame < 10; frame++) {
		await nextTick();
		FakeResizeObserver.all.forEach((observer) => observer.measure());
		await new Promise(requestAnimationFrame);
	}
};

describe("MessageList", () => {
	beforeEach(() => {
		let scrollTop = 0;

		// The virtualizer takes it from its element's document
		document.defaultView!.ResizeObserver = FakeResizeObserver as never;
		const proto = HTMLElement.prototype;
		vi.spyOn(proto, "offsetParent", "get").mockReturnValue(document.body);
		vi.spyOn(proto, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
			return height(this);
		});
		vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(viewport);
		vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (
			this: Element
		) {
			return Math.max(viewport, px(list(this)?.style.height));
		});
		vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrollTop);
		vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
			this: Element,
			value: number
		) {
			const top = Math.max(0, Math.min(value, this.scrollHeight - viewport));

			if (top !== scrollTop) {
				scrollTop = top;
				this.dispatchEvent(new Event("scroll"));
			}
		});
		Element.prototype.scrollTo = function (this: Element, to: ScrollToOptions) {
			this.scrollTop = to.top!;
		} as never;
		Element.prototype.scrollBy = function (this: Element, by: ScrollToOptions) {
			this.scrollTop += by.top!;
		} as never;
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
			this: Element
		) {
			const row = this.closest<HTMLElement>(".messages > div > *");
			const top = isChat(this) ? 0 : px(row?.style.top) - scrollTop;
			return {top} as DOMRect;
		});
	});

	afterEach(() => {
		FakeResizeObserver.all.clear();
		delete (document.defaultView as any).ResizeObserver;
		delete (Element.prototype as any).scrollTo;
		delete (Element.prototype as any).scrollBy;
		vi.restoreAllMocks();
	});

	const message = (id: number, type: string) => ({
		id,
		type,
		time: new Date(2027, 0, 1),
		from: {nick: "nick", mode: ""},
		text: "text",
		previews: [],
		users: [],
	});

	// 50 messages followed by 200 joins
	const open = async () => {
		const channel = reactive({
			id: 1,
			name: "#test",
			type: "channel",
			messages: Array.from({length: 250}, (_, i) =>
				message(i + 1, i < 50 ? "message" : "join")
			),
			users: [],
			firstUnread: 1000,
			scrolledToBottom: true,
			moreHistoryAvailable: false,
			historyLoading: false,
		});

		store.state.settings.statusMessages = "condensed";
		const wrapper = mount(MessageList, {
			props: {network: {channels: [channel]}, channel} as never,
			global: {plugins: [[store, key]], stubs: {Message: {template: '<div class="msg" />'}}},
			attachTo: document.body,
		});
		await settle();
		return {channel, wrapper};
	};

	const summary = () => document.querySelector('[data-type="condensed"]')!;
	const top = () => summary().getBoundingClientRect().top;

	const toggle = async () => {
		summary().querySelector<HTMLElement>(".content")!.click();
		await settle();
	};

	it("keeps a long join/leave summary in place when it is expanded and collapsed", async () => {
		const {wrapper} = await open();
		expect(top()).to.equal(viewport - line);

		for (const closed of [false, true]) {
			await toggle();
			expect(summary().classList.contains("closed")).to.equal(closed);
			expect(top()).to.equal(viewport - line);
		}

		wrapper.unmount();
	});

	it("follows new messages again once a summary at the bottom is collapsed", async () => {
		const {channel, wrapper} = await open();

		await toggle();
		await toggle();
		channel.messages.push(message(251, "message"), message(252, "message"));
		await settle();
		expect(top()).to.equal(viewport - 3 * line);

		wrapper.unmount();
	});
});
