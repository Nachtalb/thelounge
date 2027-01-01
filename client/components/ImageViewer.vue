<template>
	<div
		id="image-viewer"
		ref="viewer"
		:class="{opened: link !== null}"
		@wheel="onMouseWheel"
		@touchstart.passive="onTouchStart"
		@click="onClick"
	>
		<template v-if="link !== null">
			<button class="close-btn" aria-label="Close"></button>

			<button
				v-if="previousImage || (inHistory && channel?.moreHistoryAvailable)"
				class="previous-image-btn"
				aria-label="Previous image"
				@click.stop="previous"
			></button>
			<button
				v-if="nextImage"
				class="next-image-btn"
				aria-label="Next image"
				@click.stop="next"
			></button>

			<button
				v-if="inHistory"
				class="gotomsg-btn"
				aria-label="Go to message"
				title="Go to message"
				@click.stop="gotoMessage"
			></button>
			<a
				v-if="!youtube"
				class="download-btn"
				:href="original(link)"
				target="_blank"
				rel="noopener"
				aria-label="Download image"
				title="Download image"
				@click.stop="downloadImage"
			></a>
			<button
				v-if="!isVideo && !youtube"
				class="copy-btn"
				aria-label="Copy image"
				title="Copy image (Ctrl+C)"
				@click.stop="copyCurrentImage"
			></button>
			<a
				v-if="grokUrl"
				class="grok-btn"
				:href="grokUrl"
				target="_blank"
				rel="noopener"
				aria-label="Open image in Grok"
				title="Open image in Grok"
				@click.stop
			></a>
			<a class="open-btn" :href="link.link" target="_blank" rel="noopener"></a>

			<iframe
				v-if="youtube"
				:key="youtube"
				:src="youtube"
				:style="{backgroundImage: `url('${link.thumb}')`}"
				allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
				allowfullscreen
				referrerpolicy="strict-origin-when-cross-origin"
			></iframe>
			<video
				v-else-if="isVideo"
				:key="link.media"
				v-cancel-load
				:src="link.media"
				:poster="link.thumb || undefined"
				controls
				autoplay
				playsinline
				@click.stop
			></video>
			<img
				v-else
				:key="original(link)"
				ref="image"
				v-cancel-load
				fetchpriority="high"
				:src="thumbSrc || original(link)"
				:width="size.width || undefined"
				:height="size.height || undefined"
				:class="{thumb: blur, loaded}"
				alt=""
				:style="computeImageStyles"
				@load="onImageLoad"
				@mousedown="onImageMouseDown"
				@touchstart.passive="onImageTouchStart"
			/>

			<!-- Blurs the thumbnail only, keeping its edges opaque instead of fading them out -->
			<svg width="0" height="0" aria-hidden="true">
				<filter
					id="thumb-blur"
					x="0"
					y="0"
					width="1"
					height="1"
					color-interpolation-filters="sRGB"
				>
					<feGaussianBlur :stdDeviation="blur / transform.scale" />
					<feComponentTransfer>
						<feFuncA type="table" tableValues="1 1" />
					</feComponentTransfer>
				</filter>
			</svg>

			<div v-if="toast" class="copy-toast" role="status">{{ toast }}</div>
		</template>
	</div>
</template>

<script lang="ts">
import Mousetrap from "mousetrap";
import {computed, defineComponent, nextTick, ref, watch} from "vue";
import {viewerSwipe} from "../js/helpers/viewerSwipe";
import eventbus from "../js/eventbus";
import jumpToMessage from "../js/helpers/jumpToMessage";
import requestOlderMessages from "../js/helpers/requestOlderMessages";
import {ClientChan, ClientLinkPreview} from "../js/types";
import {useStore} from "../js/store";
import {isPreviewFiltered, isSenderPreviewBlocked} from "../js/helpers/previewFilters";
import {browserEnv, copyImage, copyResultMessages} from "../js/helpers/copyImage";
import cancelLoad from "../js/helpers/cancelLoad";
import {parseYouTubeLink} from "../../shared/youtube";

export default defineComponent({
	name: "ImageViewer",
	directives: {cancelLoad},
	setup() {
		const store = useStore();
		const viewer = ref<HTMLDivElement>();
		const image = ref<HTMLImageElement>();

		const link = ref<ClientLinkPreview | null>(null);
		const channel = ref<ClientChan | null>();
		// Brief feedback after copying
		const toast = ref("");
		let toastTimer: ReturnType<typeof setTimeout> | undefined;

		// All images of the channel in order, with the message they belong to
		const images = computed(() => {
			const chan = channel.value;
			const network = chan ? store.getters.findChannel(chan.id)?.network : undefined;
			return (chan?.messages || []).flatMap((message) =>
				(isSenderPreviewBlocked(network, chan?.name, message.from?.nick)
					? []
					: message.previews || []
				)
					.filter(
						(preview) =>
							(preview.thumb || (preview.type === "video" && preview.media)) &&
							!preview.openLink &&
							!isPreviewFiltered(store.state.settings.previewFilters, preview.link)
					)
					.map((preview) => ({message, preview}))
			);
		});
		const currentIndex = computed(() =>
			images.value.findIndex((item) => item.preview === link.value)
		);
		// Previews of the message being typed are not part of the channel history
		const inHistory = computed(() => currentIndex.value > -1);
		const previousImage = computed(() =>
			currentIndex.value > 0 ? images.value[currentIndex.value - 1].preview : null
		);
		const nextImage = computed(() =>
			currentIndex.value > -1 ? images.value[currentIndex.value + 1]?.preview || null : null
		);

		// Load older messages once the current image is one of the oldest loaded ones
		const preloadThreshold = 3;
		// How many batches of older messages to search for a previous image
		const maxHistoryBatches = 5;
		let historyBatchesLeft = 0;

		const position = ref<{
			x: number;
			y: number;
		}>({
			x: 0,
			y: 0,
		});

		const transform = ref<{
			scale: number;
			x: number;
			y: number;
		}>({
			scale: 1,
			x: 0,
			y: 0,
		});

		// The image is laid out at the full image's size, so the thumbnail shown until the full
		// image is decoded takes the same space. Unknown for old previews: taken from the loaded image.
		const size = ref({width: 0, height: 0});
		const thumbSrc = ref("");
		const blur = ref(0);
		const loaded = ref(false);
		let fitToLoaded = false;
		// Keeps neighbouring images loading
		let preloads: HTMLImageElement[] = [];
		// The full image being loaded for the shown thumbnail
		let fullLoad: HTMLImageElement | undefined;
		// Full images that are decoded and can be shown at once
		const decoded = new Set<string>();
		// Link cards with media are X posts whose only media is a video
		const playsVideo = (preview: ClientLinkPreview) =>
			preview.type === "video" || (preview.type === "link" && !!preview.media);
		const isVideo = computed(() => !!link.value && playsVideo(link.value));

		// Built from the link itself, so no server-supplied url ever ends up in the frame
		const embedUrl = (preview: ClientLinkPreview) => {
			const video = preview.type === "link" ? parseYouTubeLink(preview.link) : null;
			return video
				? `https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1` +
						(video.start ? `&start=${video.start}` : "")
				: "";
		};

		const youtube = computed(() => (link.value ? embedUrl(link.value) : ""));

		// Grok Imagine only takes images hosted on X, and fetches them itself
		const grokUrl = computed(() => {
			const preview = link.value;

			if (!preview || isVideo.value || youtube.value) {
				return "";
			}

			const url = preview.imageUrl || (preview.type === "image" ? preview.link : "");
			return /^https:\/\/pbs\.twimg\.com\//.test(url)
				? `https://grok.com/imagine?media_url=${encodeURIComponent(url)}`
				: "";
		});

		const computeImageStyles = computed(() => {
			// Sub pixels may cause the image to blur in certain browsers
			// round it down to prevent that
			const transformX = Math.floor(transform.value.x);
			const transformY = Math.floor(transform.value.y);

			return {
				left: `${position.value.x}px`,
				top: `${position.value.y}px`,
				transform: `translate3d(${transformX}px, ${transformY}px, 0) scale3d(${transform.value.scale}, ${transform.value.scale}, 1)`,
				visibility: size.value.width ? undefined : ("hidden" as const),
				// Shown blurred behind the thumbnail until it is loaded
				backgroundImage:
					blur.value && link.value?.placeholder
						? `url("${link.value.placeholder}")`
						: undefined,
			};
		});

		const closeViewer = () => {
			if (link.value === null) {
				return;
			}

			historyBatchesLeft = 0;
			channel.value = null;
			link.value = null;
			toast.value = "";
		};

		const loadOlderMessages = () => {
			const chan = channel.value;

			// An already running request (e.g. from scrolling up) is waited for as well
			if (
				!chan?.moreHistoryAvailable ||
				(!chan.historyLoading && !requestOlderMessages(chan))
			) {
				historyBatchesLeft = 0;
			}
		};

		const previous = () => {
			if (!inHistory.value) {
				return;
			}

			if (previousImage.value) {
				link.value = previousImage.value;
				historyBatchesLeft = 0;
			} else {
				// Show the previous image once older messages with images arrived
				historyBatchesLeft = maxHistoryBatches;
			}

			if (currentIndex.value < preloadThreshold) {
				loadOlderMessages();
			}
		};

		watch(
			() => channel.value?.historyLoading,
			(loading) => {
				if (loading || historyBatchesLeft === 0) {
					return;
				}

				historyBatchesLeft--;

				if (previousImage.value) {
					previous();
				} else if (historyBatchesLeft > 0) {
					loadOlderMessages();
				}
			}
		);

		const next = () => {
			if (nextImage.value) {
				link.value = nextImage.value;
			}
		};

		const gotoMessage = () => {
			const message = images.value[currentIndex.value]?.message;
			const chan = channel.value;

			if (!message || !chan) {
				return;
			}

			closeViewer();
			void jumpToMessage(chan, message);
		};

		const openLink = () => {
			if (link.value) {
				window.open(link.value.link, "_blank", "noopener");
			}
		};

		// The inline preview may show a smaller thumbnail; the viewer uses the full image
		const original = (preview: ClientLinkPreview) =>
			playsVideo(preview) ? preview.media || "" : preview.full || preview.thumb;

		const getFilename = (preview: ClientLinkPreview) => {
			if (preview.filename) {
				return preview.filename;
			}

			for (const url of [preview.link, original(preview)]) {
				try {
					const path = new URL(url, window.location.href).pathname;
					const name = decodeURIComponent(path.split("/").pop() || "");

					if (name) {
						return name;
					}
				} catch {
					// Not a valid url, try the next one
				}
			}

			return "image";
		};

		const isSameOrigin = (url: string) => {
			try {
				return new URL(url, window.location.href).origin === window.location.origin;
			} catch {
				return false;
			}
		};

		// Viewer shortcuts (mod+s is also strikethrough) must not reach the chat input,
		// so keep it unfocused while the viewer is open
		const blurInput = () => {
			if (document.activeElement?.id === "input") {
				(document.activeElement as HTMLElement).blur();
			}
		};

		// <a download> only works for same-origin urls (preview cache, prefetch storage). Other
		// origins open in a new tab: fetching them into a blob is blocked by the CSP connect-src.
		// The click must stay synchronous: an async download loses the user gesture and the
		// browser blocks every download after the first one.
		const downloadImage = (e: Event) => {
			e.preventDefault();
			const preview = link.value;

			if (!preview || youtube.value) {
				return;
			}

			if (!isSameOrigin(original(preview))) {
				window.open(original(preview), "_blank", "noopener");
				return;
			}

			const a = document.createElement("a");
			a.href = original(preview);
			a.download = getFilename(preview);
			document.body.appendChild(a);
			a.click();
			a.remove();
		};

		const showToast = (message: string) => {
			clearTimeout(toastTimer);
			toast.value = message;
			toastTimer = setTimeout(() => (toast.value = ""), 2000);
		};

		const copyCurrentImage = () => {
			const preview = link.value;

			if (!preview || isVideo.value || youtube.value) {
				return;
			}

			// Runs synchronously up to the clipboard call, so the user gesture is kept
			void copyImage(
				{link: preview.link, thumb: original(preview)},
				browserEnv(image.value)
			).then((result) => {
				if (link.value === preview) {
					showToast(copyResultMessages[result]);
				}
			});
		};

		// Text selected inside the viewer is copied as usual
		const onCopyKey = () => {
			const selection = window.getSelection();

			if (
				selection &&
				!selection.isCollapsed &&
				selection.toString() !== "" &&
				viewer.value?.contains(selection.anchorNode)
			) {
				return true;
			}

			copyCurrentImage();
			return false;
		};

		let fitScale = 1;

		const prepareImage = () => {
			const viewerEl = viewer.value;

			if (!viewerEl || !size.value.width) {
				return;
			}

			const width = viewerEl.offsetWidth;
			const height = viewerEl.offsetHeight;
			const scale = Math.min(1, width / size.value.width, height / size.value.height);

			position.value.x = Math.floor(-size.value.width / 2);
			position.value.y = Math.floor(-size.value.height / 2);
			transform.value.scale = Math.max(scale, 0.1);
			fitScale = transform.value.scale;
			transform.value.x = width / 2;
			transform.value.y = height / 2;
		};

		const onImageLoad = () => {
			const imageEl = image.value;

			if (!imageEl?.naturalWidth) {
				return;
			}

			loaded.value = true;

			if (fitToLoaded) {
				size.value = {width: imageEl.naturalWidth, height: imageEl.naturalHeight};
				prepareImage();
				fitToLoaded = !!thumbSrc.value;
			}

			// Runs twice for cached images (complete at once, then the load event)
			if (!thumbSrc.value && !preloads.length) {
				preloads = [previousImage.value, nextImage.value].flatMap((preview) => {
					if (!preview || playsVideo(preview)) {
						return [];
					}

					const img = new Image();
					img.fetchPriority = "low";
					img.src = original(preview);
					void img
						.decode()
						.then(() => decoded.add(original(preview)))
						.catch(() => undefined);
					return [img];
				});
			}
		};

		// Images that are not shown anymore must not hold up the one that is
		const cancelLoads = () => {
			for (const img of [...preloads, fullLoad]) {
				if (img && !img.complete) {
					img.src = "";
				}
			}

			preloads = [];
			fullLoad = undefined;
		};

		// Shows the cached thumbnail at once and swaps in the full image once it is decoded
		const show = (preview: ClientLinkPreview) => {
			cancelLoads();

			if (playsVideo(preview) || embedUrl(preview)) {
				return;
			}

			const full = original(preview);
			// Already decoded (preloaded neighbour, shown before): no thumbnail step
			thumbSrc.value = full === preview.thumb || decoded.has(full) ? "" : preview.thumb;
			blur.value = thumbSrc.value ? 8 : 0;
			loaded.value = false;
			size.value = {width: preview.width || 0, height: preview.height || 0};
			fitToLoaded = !preview.width;
			prepareImage();

			// The src may not change (same image twice), or be loaded already
			void nextTick(() => image.value?.complete && onImageLoad());

			if (thumbSrc.value) {
				const img = new Image();
				img.fetchPriority = "high";
				img.src = full;
				fullLoad = img;
				void img
					.decode()
					.then(() => decoded.add(full))
					.catch(() => undefined)
					.then(() => {
						if (link.value !== preview) {
							return;
						}

						thumbSrc.value = "";
						const start = performance.now();

						// Fades the blur out over 200ms
						const fade = (now: number) => {
							if (link.value === preview && blur.value) {
								blur.value = Math.max(0, 8 - ((now - start) / 200) * 8);
								requestAnimationFrame(fade);
							}
						};

						requestAnimationFrame(fade);
					});
			}
		};

		const calculateZoomShift = (newScale: number, x: number, y: number, oldScale: number) => {
			if (!image.value || !viewer.value) {
				return;
			}

			const imageWidth = image.value.width;
			const centerX = viewer.value.offsetWidth / 2;
			const centerY = viewer.value.offsetHeight / 2;

			return {
				x:
					centerX -
					((centerX - (y - (imageWidth * x) / 2)) / x) * newScale +
					(imageWidth * newScale) / 2,
				y:
					centerY -
					((centerY - (oldScale - (imageWidth * x) / 2)) / x) * newScale +
					(imageWidth * newScale) / 2,
			};
		};

		const correctPosition = () => {
			const imageEl = image.value;
			const viewerEl = viewer.value;

			if (!imageEl || !viewerEl) {
				return;
			}

			const widthScaled = imageEl.width * transform.value.scale;
			const heightScaled = imageEl.height * transform.value.scale;
			const containerWidth = viewerEl.offsetWidth;
			const containerHeight = viewerEl.offsetHeight;

			if (widthScaled < containerWidth) {
				transform.value.x = containerWidth / 2;
			} else if (transform.value.x - widthScaled / 2 > 0) {
				transform.value.x = widthScaled / 2;
			} else if (transform.value.x + widthScaled / 2 < containerWidth) {
				transform.value.x = containerWidth - widthScaled / 2;
			}

			if (heightScaled < containerHeight) {
				transform.value.y = containerHeight / 2;
			} else if (transform.value.y - heightScaled / 2 > 0) {
				transform.value.y = heightScaled / 2;
			} else if (transform.value.y + heightScaled / 2 < containerHeight) {
				transform.value.y = containerHeight - heightScaled / 2;
			}
		};

		// Reduce multiple touch points into a single x/y/scale
		const reduceTouches = (touches: TouchList) => {
			let totalX = 0;
			let totalY = 0;
			let totalScale = 0;

			for (let i = 0; i < touches.length; i++) {
				const x = touches[i].clientX;
				const y = touches[i].clientY;

				totalX += x;
				totalY += y;

				for (let i2 = 0; i2 < touches.length; i2++) {
					if (i !== i2) {
						const x2 = touches[i2].clientX;
						const y2 = touches[i2].clientY;
						totalScale += Math.sqrt((x - x2) * (x - x2) + (y - y2) * (y - y2));
					}
				}
			}

			if (totalScale === 0) {
				totalScale = 1;
			}

			return {
				x: totalX / touches.length,
				y: totalY / touches.length,
				scale: totalScale / touches.length,
			};
		};

		const runSwipe = (gesture: Omit<Parameters<typeof viewerSwipe>[0], "zoomed">) => {
			// Videos and embeds keep the last image's transform, but can't be zoomed
			const zoomed =
				!isVideo.value && !youtube.value && transform.value.scale > fitScale + 0.01;
			const action = viewerSwipe({...gesture, zoomed});

			if (action === "next") {
				next();
			} else if (action === "previous") {
				previous();
			} else if (action === "close") {
				closeViewer();
			}
		};

		const onTouchStart = (e: TouchEvent) => {
			// prevent sidebar touchstart event, we don't want to interact with sidebar while in image viewer
			e.stopImmediatePropagation();

			// Swipes on the backdrop only: the image handles its own in onImageTouchStart, and a
			// touch on a video's controls or a button is never a swipe
			const el = viewer.value;

			if (!el || e.target !== el || e.touches.length !== 1) {
				return;
			}

			const start = {x: e.touches[0].clientX, y: e.touches[0].clientY};
			let fingers = 1;
			const listeners = new AbortController();
			const options = {passive: true, signal: listeners.signal};

			const move = (moveEvent: TouchEvent) => {
				fingers = Math.max(fingers, moveEvent.touches.length);
			};

			const end = (endEvent: TouchEvent) => {
				if (endEvent.touches.length > 0) {
					return;
				}

				listeners.abort();
				const point = endEvent.changedTouches[0];
				runSwipe({
					dx: point.clientX - start.x,
					dy: point.clientY - start.y,
					movedX: 0,
					movedY: 0,
					fingers,
				});
			};

			el.addEventListener("touchmove", move, options);
			el.addEventListener("touchend", end, options);
			// The browser took over the touch, e.g. for its back gesture: not a swipe
			el.addEventListener("touchcancel", () => listeners.abort(), options);
		};

		// Touch image manipulation:
		// 1. Move around by dragging it with one finger
		// 2. Change image scale by using two fingers
		const onImageTouchStart = (e: TouchEvent) => {
			const img = image.value;
			let touch = reduceTouches(e.touches);
			let currentTouches = e.touches;
			let touchEndFingers = 0;
			const listeners = new AbortController();
			const options = {passive: true, signal: listeners.signal};

			// For swipes: where the finger started, and how far the image itself got panned
			const swipeStart = {x: e.touches[0].clientX, y: e.touches[0].clientY};
			let swipeFingers = e.touches.length;
			let movedX = 0;
			let movedY = 0;

			const currentTransform = {
				x: touch.x,
				y: touch.y,
				scale: touch.scale,
			};

			const startTransform = {
				x: transform.value.x,
				y: transform.value.y,
				scale: transform.value.scale,
			};

			const touchMove = (moveEvent: TouchEvent) => {
				touch = reduceTouches(moveEvent.touches);
				swipeFingers = Math.max(swipeFingers, moveEvent.touches.length);
				const beforeX = transform.value.x;
				const beforeY = transform.value.y;

				if (currentTouches.length !== moveEvent.touches.length) {
					currentTransform.x = touch.x;
					currentTransform.y = touch.y;
					currentTransform.scale = touch.scale;
					startTransform.x = transform.value.x;
					startTransform.y = transform.value.y;
					startTransform.scale = transform.value.scale;
				}

				const deltaX = touch.x - currentTransform.x;
				const deltaY = touch.y - currentTransform.y;
				const deltaScale = touch.scale / currentTransform.scale;
				currentTouches = moveEvent.touches;
				touchEndFingers = 0;

				const newScale = Math.min(3, Math.max(0.1, startTransform.scale * deltaScale));

				const fixedPosition = calculateZoomShift(
					newScale,
					startTransform.scale,
					startTransform.x,
					startTransform.y
				);

				if (!fixedPosition) {
					return;
				}

				transform.value.x = fixedPosition.x + deltaX;
				transform.value.y = fixedPosition.y + deltaY;
				transform.value.scale = newScale;
				correctPosition();
				movedX += Math.abs(transform.value.x - beforeX);
				movedY += Math.abs(transform.value.y - beforeY);
			};

			const touchEnd = (endEvent: TouchEvent) => {
				const changedTouches = endEvent.changedTouches.length;

				if (currentTouches.length > changedTouches + touchEndFingers) {
					touchEndFingers += changedTouches;
					return;
				}

				correctPosition();

				listeners.abort();

				const end = endEvent.changedTouches[0];
				runSwipe({
					dx: end.clientX - swipeStart.x,
					dy: end.clientY - swipeStart.y,
					movedX,
					movedY,
					fingers: swipeFingers,
				});
			};

			img?.addEventListener("touchmove", touchMove, options);
			img?.addEventListener("touchend", touchEnd, options);
			img?.addEventListener("touchcancel", () => listeners.abort(), options);
		};

		// Image mouse manipulation:
		// 1. Mouse wheel scrolling will zoom in and out
		// 2. If image is zoomed in, simply dragging it will move it around
		const onImageMouseDown = (e: MouseEvent) => {
			// todo: ignore if in touch event currently?

			// only left mouse
			// TODO: e.buttons?
			if (e.which !== 1) {
				return;
			}

			e.stopPropagation();
			e.preventDefault();

			const viewerEl = viewer.value;
			const imageEl = image.value;

			if (!viewerEl || !imageEl) {
				return;
			}

			const startX = e.clientX;
			const startY = e.clientY;
			const startTransformX = transform.value.x;
			const startTransformY = transform.value.y;
			const widthScaled = imageEl.width * transform.value.scale;
			const heightScaled = imageEl.height * transform.value.scale;
			const containerWidth = viewerEl.offsetWidth;
			const containerHeight = viewerEl.offsetHeight;
			const centerX = transform.value.x - widthScaled / 2;
			const centerY = transform.value.y - heightScaled / 2;
			let movedDistance = 0;

			const mouseMove = (moveEvent: MouseEvent) => {
				moveEvent.stopPropagation();
				moveEvent.preventDefault();

				const newX = moveEvent.clientX - startX;
				const newY = moveEvent.clientY - startY;

				movedDistance = Math.max(movedDistance, Math.abs(newX), Math.abs(newY));

				if (centerX < 0 || widthScaled + centerX > containerWidth) {
					transform.value.x = startTransformX + newX;
				}

				if (centerY < 0 || heightScaled + centerY > containerHeight) {
					transform.value.y = startTransformY + newY;
				}

				correctPosition();
			};

			const mouseUp = (upEvent: MouseEvent) => {
				correctPosition();

				if (movedDistance < 2 && upEvent.button === 0) {
					closeViewer();
				}

				image.value?.removeEventListener("mousemove", mouseMove);
				image.value?.removeEventListener("mouseup", mouseUp);
			};

			image.value?.addEventListener("mousemove", mouseMove);
			image.value?.addEventListener("mouseup", mouseUp);
		};

		// If image is zoomed in, holding ctrl while scrolling will move the image up and down
		const onMouseWheel = (e: WheelEvent) => {
			// if image viewer is closing (css animation), you can still trigger mousewheel
			// TODO: Figure out a better fix for this
			if (link.value === null) {
				return;
			}

			e.preventDefault(); // TODO: Can this be passive?

			if (isVideo.value) {
				return;
			}

			if (e.ctrlKey) {
				transform.value.y += e.deltaY;
			} else {
				const delta = e.deltaY < 0 ? 0.1 : -0.1;
				const newScale = Math.min(3, Math.max(0.1, transform.value.scale + delta));
				const fixedPosition = calculateZoomShift(
					newScale,
					transform.value.scale,
					transform.value.x,
					transform.value.y
				);

				if (!fixedPosition) {
					return;
				}

				transform.value.scale = newScale;
				transform.value.x = fixedPosition.x;
				transform.value.y = fixedPosition.y;
			}

			correctPosition();
		};

		const onClick = (e: Event) => {
			// If click triggers on the image, ignore it
			if (e.target === image.value) {
				return;
			}

			closeViewer();
		};

		watch(link, (newLink, oldLink) => {
			// TODO: history.pushState
			if (newLink === null) {
				cancelLoads();
				document.removeEventListener("focusin", blurInput);
				eventbus.off("escapekey", closeViewer);
				eventbus.off("resize", correctPosition);
				Mousetrap.unbind(["left", "a", "right", "d", "mod+s", "mod+c", "o", "g"]);
				return;
			}

			show(newLink);

			if (!oldLink) {
				blurInput();
				document.addEventListener("focusin", blurInput);
				eventbus.on("escapekey", closeViewer);
				eventbus.on("resize", correctPosition);
				Mousetrap.bind(["left", "a"], previous);
				Mousetrap.bind(["right", "d"], next);
				Mousetrap.bind("mod+s", downloadImage);
				Mousetrap.bind("mod+c", onCopyKey);
				Mousetrap.bind("o", openLink);
				Mousetrap.bind("g", gotoMessage);
			}
		});

		return {
			link,
			channel,
			image,
			isVideo,
			grokUrl,
			youtube,
			original,
			size,
			thumbSrc,
			blur,
			loaded,
			downloadImage,
			copyCurrentImage,
			toast,
			transform,
			closeViewer,
			next,
			previous,
			gotoMessage,
			onImageLoad,
			onImageMouseDown,
			onMouseWheel,
			onClick,
			onTouchStart,
			inHistory,
			previousImage,
			nextImage,
			onImageTouchStart,
			computeImageStyles,
			viewer,
		};
	},
});
</script>
