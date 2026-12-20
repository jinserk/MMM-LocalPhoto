/* MMM-LocalPhoto
 *
 * Photo and video slideshow from a local folder for MagicMirror².
 * Display code is based on MMM-S3Photos by uphillcheddar (MIT):
 * https://github.com/uphillcheddar/MMM-S3Photos
 */
const LOCALPHOTO_VIDEO_EXTS = new Set(["mp4", "webm", "ogg", "ogv", "mov", "m4v", "mkv"]);
const LOCALPHOTO_IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg"]);
// applyBlur backdrop drawn into a small canvas (same look as .photo-back in the CSS)
const LOCALPHOTO_BACKDROP_FILTER = "blur(3px) grayscale(100%) brightness(40%)";

Module.register("MMM-LocalPhoto", {
	defaults: {
		// Server side: folder to scan, relative to this module or absolute.
		mediaDir: "media",
		rescanIntervalSeconds: 300, // fallback rescan; file changes are picked up immediately anyway

		// what to show: "all", "photosOnly" or "videosOnly". A browser can override
		// it with ?mode=photosOnly in its own URL (e.g. a display too weak for video).
		mode: "all",
		// How photos are drawn: "css" (background image) or "canvas". A browser can
		// override this with ?photoRenderer=canvas in its own URL, so one display
		// (e.g. a Raspberry Pi kiosk) can switch without affecting other clients.
		photoRenderer: "css",

		displayDurationSeconds: 30, // how long each photo is shown
		transitionDurationSeconds: 2, // fade-in duration
		displayStyle: "wallpaper", // "wallpaper" (cover screen), "fill" (cover region), "fit-display" (whole image), "absolute"
		absoluteOptions: {
			enabled: false,
			side: "horizontal", // "horizontal" or "vertical"
			size: 400,
			blurContainer: { width: 500, height: 500 }
		},
		// Blurred, gray, dimmed copy of the photo or video behind it (fills the empty
		// space). A browser can override it with ?applyBlur=true in its own URL.
		// With it, edgeFade fades the photo into this backdrop instead of black.
		applyBlur: false,
		// true: the old item fades out over the new one (photos and videos). Two
		// items are in memory during the fade, so leave it off on small devices.
		// A browser can override it with ?crossfade=true in its own URL.
		crossfade: false,
		// Soft fade where a photo meets the black bars (fit-display; videos are
		// shown without it): 0 (off), "5%" of the photo's shorter side, or pixels
		// (e.g. 40). Photos that fill the screen aren't faded. A browser can
		// override it with ?edgeFade=... in its own URL.
		edgeFade: 0,
		displayOrder: "random_dedupe", // "random", "random_dedupe" (all once before repeating), "newest_first", "oldest_first"
		video: {
			autoplay: true,
			muted: true, // browsers only autoplay muted videos
			// 0..1: play with sound at this volume (e.g. 0.2). A browser can override it
			// with ?videoVolume=0.2 in its own URL. It needs a browser that may autoplay
			// with sound (Chromium: --autoplay-policy=no-user-gesture-required).
			volume: 0,
			loop: false,
			controls: false,
			preload: "metadata",
			maxDurationSeconds: 300, // a video plays to its end, but at most this long
			// pause between two videos so the previous decoder is released first
			// (null: 1000 ms with the canvas renderer, 0 otherwise)
			switchDelayMs: null
		},
		// Who plays videos: "browser" (a <video> element) or "native" (a player on
		// the display device, e.g. mpv on a Raspberry Pi, behind a small web server
		// at nativePlayerUrl on that device). A browser can override it with
		// ?videoPlayer=native in its own URL. If the player can't be reached,
		// videos play in the browser.
		videoPlayer: "browser",
		nativePlayerUrl: "http://127.0.0.1:8765",
		// Date/place of each item (from .mmm-localphoto.json in the media folder,
		// e.g. written by photo-sync). Lines in this order: "date", "since", "place".
		showImageInfo: false,
		imageInfo: ["date", "place"],
		imageInfoDateFormat: "LL", // moment.js format, e.g. "MMMM D, YYYY"
		imageInfoCorner: "bottom-right", // "top-left", "top-right", "bottom-left", "bottom-right"
		attribution: {
			enabled: false,
			attributions: {}, // { "<top-level folder>": "text shown for its files" }
			position: "static", // "static" or "dynamic" (rotates corners)
			corner: "bottom-right",
			relativeTo: "display" // "display" or "image"
		}
	},

	getStyles () {
		return ["MMM-LocalPhoto.css"];
	},

	start () {
		// MagicMirror merges config with defaults shallowly: `video: { muted: true }`
		// would drop every other video default. Merge the nested groups here.
		for (const group of ["video", "attribution", "absoluteOptions"]) {
			this.config[group] = { ...this.defaults[group], ...(this.config[group] || {}) };
		}
		this.config.absoluteOptions.blurContainer = {
			...this.defaults.absoluteOptions.blurContainer,
			...(this.config.absoluteOptions.blurContainer || {})
		};

		this.mediaMode = this.normalizeMode();
		this.renderer = this.resolveRenderer();
		this.applyBlur = this.urlBool("applyBlur", this.config.applyBlur);
		this.crossfade = this.urlBool("crossfade", this.config.crossfade);
		this.outgoing = null; // the item that fades out (crossfade)
		this.shownVideo = null; // the <video> on screen (crossfade)
		this.edgeFade = this.resolveEdgeFade();
		this.videoPlayer = this.resolveVideoPlayer();
		this.videoVolume = this.resolveVideoVolume();
		this.fadeDims = null; // size of the item shown, for the edge fade
		this.bitmap = null; // last photo drawn in canvas mode (for redraw on resize)
		let t = null;
		window.addEventListener("resize", () => {
			clearTimeout(t);
			t = setTimeout(() => {
				if (this.bitmap) this.drawPhoto(this.bitmap);
				else if (this.fadeDims) this.placeEdgeFade(...this.fadeDims);
			}, 300);
		});

		this.media = [];
		this.loaded = false;
		this.errorMessage = null;
		this.currentIndex = -1;
		this.current = null;
		this.timer = null;
		this.playToken = 0;
		this.dedupeQueue = this.loadState("dedupeQueue", []);
		this.shownKeys = new Set(this.loadState("shownKeys", []));
	},

	/** "css" or "canvas": ?photoRenderer= in this page's URL, else the config. */
	resolveRenderer () {
		const fromUrl = new URLSearchParams(location.search).get("photoRenderer");
		const r = (fromUrl || this.config.photoRenderer || "css").toLowerCase();
		if (r === "css" || r === "canvas") return r;
		Log.warn(`${this.name}: unknown photoRenderer "${r}" (use "css" or "canvas"); using css`);
		return "css";
	},

	/** "browser" or "native": ?videoPlayer= in this page's URL, else the config. */
	resolveVideoPlayer () {
		const fromUrl = new URLSearchParams(location.search).get("videoPlayer");
		const p = (fromUrl || this.config.videoPlayer || "browser").toLowerCase();
		if (p === "browser" || p === "native") return p;
		Log.warn(`${this.name}: unknown videoPlayer "${p}" (use "browser" or "native"); using browser`);
		return "browser";
	},

	/** Video volume 0..1 (0 = muted): ?videoVolume= in this page's URL, else the config. */
	resolveVideoVolume () {
		const raw = new URLSearchParams(location.search).get("videoVolume") ?? this.config.video.volume;
		const n = parseFloat(raw);
		return Number.isFinite(n) && n > 0 ? Math.min(n, 1) : 0;
	},

	/** On/off option: ?name= in this page's URL ("true", "1", "on", "yes"), else `fallback` (the config). */
	urlBool (name, fallback) {
		const fromUrl = new URLSearchParams(location.search).get(name);
		if (fromUrl === null) return Boolean(fallback);
		return ["1", "true", "on", "yes"].includes(fromUrl.toLowerCase());
	},

	/** Edge fade width: ?edgeFade= in this page's URL, else the config. { pct } or { px }, or null (off). */
	resolveEdgeFade () {
		const raw = new URLSearchParams(location.search).get("edgeFade") ?? this.config.edgeFade;
		const s = String(raw ?? "0").trim();
		const n = parseFloat(s);
		if (!Number.isFinite(n) || n <= 0) return null;
		return s.endsWith("%") ? { pct: Math.min(n, 50) } : { px: n };
	},

	/** ?mode= in this page's URL, else the configured mode; anything else falls back to "all". */
	normalizeMode () {
		const mode = new URLSearchParams(location.search).get("mode") || this.config.mode;
		if (["all", "photosOnly", "videosOnly"].includes(mode)) return mode;
		Log.warn(`${this.name}: unknown mode "${mode}" (use "all", "photosOnly" or "videosOnly"); showing all`);
		return "all";
	},

	notificationReceived (notification) {
		if (notification === "ALL_MODULES_STARTED") {
			this.sendSocketNotification("GET_MEDIA");
		}
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "MEDIA_UPDATED") {
			this.setMedia(Array.isArray(payload) ? payload : []);
		} else if (notification === "MEDIA_ERROR") {
			this.errorMessage = String(payload || "Failed to read the media folder");
			this.loaded = true;
			this.updateDom(0);
		}
	},

	setMedia (list) {
		const keep = { all: ["image", "video"], photosOnly: ["image"], videosOnly: ["video"] }[this.mediaMode];
		let media = list.filter((m) => keep.includes(this.getMediaType(m.key)));

		const byTime = (dir) => (a, b) => dir * (new Date(a.lastModified) - new Date(b.lastModified));
		if (this.config.displayOrder === "newest_first") media.sort(byTime(-1));
		else if (this.config.displayOrder === "oldest_first") media.sort(byTime(1));

		const wasEmpty = this.media.length === 0;
		const hadError = Boolean(this.errorMessage);
		this.media = media;
		if (this.config.displayOrder === "random_dedupe") this.reconcileDedupeQueue();

		// keep the sequential position on the item that is showing now
		if (this.current) this.currentIndex = this.media.findIndex((m) => m.key === this.current.key);

		const firstLoad = !this.loaded;
		this.loaded = true;
		this.errorMessage = null;

		if (firstLoad || hadError || wasEmpty !== (media.length === 0)) {
			// (re)build the DOM, then start showing
			this.updateDom(0);
			setTimeout(() => this.next(), 50);
		} else if (this.current && !this.media.some((m) => m.key === this.current.key)) {
			// the item on screen was deleted: move on
			this.next();
		}
		// otherwise the new list is used from the next item on; the current one keeps playing
	},

	getMediaType (key) {
		const ext = String(key).toLowerCase().split(".").pop();
		if (LOCALPHOTO_VIDEO_EXTS.has(ext)) return "video";
		if (LOCALPHOTO_IMAGE_EXTS.has(ext)) return "image";
		return "unknown";
	},

	mediaUrl (item) {
		const base = (globalThis.config?.basePath || "/").replace(/\/$/, "");
		return base + item.url;
	},

	getDom () {
		const wrapper = document.createElement("div");
		wrapper.className = `MMM-LocalPhoto ${this.config.displayStyle}${this.renderer === "canvas" ? " canvas-renderer" : ""}${this.applyBlur ? " blur-on" : ""}`;
		wrapper.style.setProperty("--transition-duration", `${this.config.transitionDurationSeconds || 2}s`);
		this.wrapper = wrapper;

		if (!this.loaded || this.errorMessage || this.media.length === 0) {
			const msg = document.createElement("div");
			msg.className = "localphoto-message dimmed small";
			const what = { all: "photos or videos", photosOnly: "photos", videosOnly: "videos" }[this.mediaMode];
			msg.textContent = this.errorMessage || (this.loaded ? `No ${what} in the media folder` : "");
			wrapper.appendChild(msg);
			return wrapper;
		}

		let host = wrapper;
		if (this.config.displayStyle === "absolute" && this.config.absoluteOptions?.enabled) {
			const opts = this.config.absoluteOptions;
			wrapper.classList.add(opts.side);
			wrapper.style.setProperty(opts.side === "horizontal" ? "--absolute-width" : "--absolute-height", `${opts.size || 400}px`);
			if (this.applyBlur) {
				host = document.createElement("div");
				host.className = "blur-enabled";
				if (opts.blurContainer) {
					host.style.setProperty("--blur-width", `${opts.blurContainer.width}px`);
					host.style.setProperty("--blur-height", `${opts.blurContainer.height}px`);
				}
				wrapper.appendChild(host);
			}
		}

		const photoBack = document.createElement("div");
		photoBack.className = "photo-back";
		if (!this.applyBlur) photoBack.style.visibility = "hidden";
		const photoCurrent = document.createElement("div");
		photoCurrent.className = "photo-current";
		const video = this.createVideo();
		this.finishOutgoing();
		this.shownVideo = null;
		if (this.renderer === "canvas") {
			// Chromium in low-memory mode (<= 512 MB RAM) draws page content with
			// 16 shades per channel; canvases keep full 8-bit colour.
			const pc = document.createElement("canvas");
			pc.className = "photo-canvas";
			photoCurrent.appendChild(pc);
			const bc = document.createElement("canvas");
			bc.className = "photo-canvas";
			photoBack.appendChild(bc);
			this.bitmap = null;
		}
		host.append(photoBack, photoCurrent, video);
		if (this.applyBlur) {
			// blurred still of the playing video (see drawVideoBack)
			const vb = document.createElement("canvas");
			vb.className = "video-back";
			vb.style.display = "none";
			host.insertBefore(vb, video);
		}
		if (this.edgeFade && !this.applyBlur && !(this.config.displayStyle === "absolute" && this.config.absoluteOptions?.enabled)) {
			// four thin canvases (black to transparent) over the item's edges
			const fade = document.createElement("div");
			fade.className = "edge-fade";
			fade.style.display = "none";
			for (const side of ["left", "right", "top", "bottom"]) {
				const c = document.createElement("canvas");
				c.className = side;
				fade.appendChild(c);
			}
			host.appendChild(fade);
			this.fadeSize = 0;
		}

		const info = document.createElement("div");
		info.className = `photo-info ${this.config.imageInfoCorner || "bottom-right"}`;
		info.style.display = "none";
		wrapper.appendChild(info);

		const attr = document.createElement("div");
		attr.className = "attribution-container";
		attr.style.display = "none";
		const attrText = document.createElement("div");
		attrText.className = "attribution";
		attr.appendChild(attrText);
		wrapper.appendChild(attr);

		return wrapper;
	},

	/** A hidden <video> element with the configured options. */
	createVideo () {
		const video = document.createElement("video");
		video.className = "video-current";
		video.style.display = "none";
		video.preload = this.config.video.preload;
		video.muted = this.videoVolume > 0 ? false : this.config.video.muted;
		if (video.muted) video.setAttribute("muted", ""); // needed for autoplay
		if (this.videoVolume > 0) video.volume = this.videoVolume;
		video.controls = this.config.video.controls;
		video.setAttribute("playsinline", "");
		return video;
	},

	/** Pick the next item and show it. */
	next () {
		clearTimeout(this.timer);
		if (!this.media.length || !this.wrapper?.querySelector(".photo-current")) return;

		let idx;
		if (this.config.displayOrder === "random_dedupe") {
			if (this.dedupeQueue.length === 0) {
				this.shownKeys = new Set();
				this.dedupeQueue = this.shuffle(this.media.map((m) => m.key));
			}
			const key = this.dedupeQueue.shift();
			this.shownKeys.add(key);
			this.persistState();
			idx = this.media.findIndex((m) => m.key === key);
			if (idx < 0) idx = Math.floor(Math.random() * this.media.length);
		} else if (this.config.displayOrder === "random") {
			idx = Math.floor(Math.random() * this.media.length);
			if (this.media.length > 1 && this.current && this.media[idx].key === this.current.key) {
				idx = (idx + 1) % this.media.length;
			}
		} else {
			idx = (this.currentIndex + 1) % this.media.length;
		}

		this.currentIndex = idx;
		this.current = this.media[idx];
		if (this.getMediaType(this.current.key) === "video") this.showVideo(this.current);
		else this.showPhoto(this.current);
	},

	/** Schedule next() for the item identified by `token` only. */
	advanceAfter (ms, token) {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			if (token === this.playToken) this.next();
		}, ms);
	},

	showVideo (item) {
		const token = ++this.playToken;
		if (this.videoPlayer === "native") this.playNative(item, token);
		else this.playInBrowser(item, token);
	},

	playInBrowser (item, token) {
		let video = this.wrapper.querySelector(".video-current");
		const v = this.config.video;

		// Fallback in case the video never loads or reports no duration.
		this.advanceAfter(this.config.displayDurationSeconds * 1000, token);

		if (this.crossfade) {
			// video after video: load the new one in a second element (before the
			// old one, so the old one stays on top) while the old one plays on
			if (!video || video === this.shownVideo) {
				const next = this.createVideo();
				if (video) video.before(next);
				else (this.wrapper.querySelector(".video-back") || this.wrapper.querySelector(".photo-current")).after(next);
				video = next;
			}
			this.loadVideo(item, token);
			return;
		}

		// Video after video: drop the previous one first, so two hardware
		// decoders don't hold GPU memory at the same time.
		const delay = v.switchDelayMs ?? (this.renderer === "canvas" ? 1000 : 0);
		if (video.getAttribute("src") && delay > 0) {
			video.pause();
			video.removeAttribute("src");
			video.load();
			setTimeout(() => token === this.playToken && this.loadVideo(item, token), delay);
		} else {
			this.loadVideo(item, token);
		}
	},

	/**
	 * Hand the video to the device's player, which shows it on top of the page.
	 * The current photo stays underneath. The player answers the request when
	 * the video has ended; if it can't be reached, the browser plays the video.
	 */
	async playNative (item, token) {
		const video = this.wrapper.querySelector(".video-current");
		if (video?.getAttribute("src")) {
			video.pause();
			video.removeAttribute("src");
			video.load(); // release the browser's decoder for the player
			video.style.display = "none";
		}
		const maxSeconds = Math.max(5, Number(this.config.video.maxDurationSeconds) || 300);
		// the player stops itself at maxSeconds; this only covers a lost answer
		this.advanceAfter((maxSeconds + 15) * 1000, token);
		const query = new URLSearchParams({ url: new URL(this.mediaUrl(item), location.href).href, max: maxSeconds });
		let result;
		try {
			const res = await fetch(`${this.config.nativePlayerUrl.replace(/\/$/, "")}/play?${query}`, { cache: "no-store" });
			result = await res.json();
		} catch (e) {
			if (token !== this.playToken) return;
			Log.warn(`${this.name}: native player not reachable (${e.message}); playing ${item.key} in the browser`);
			this.playInBrowser(item, token);
			return;
		}
		if (token !== this.playToken) return;
		if (result.ok) this.next();
		else {
			Log.error(`${this.name}: native player could not play ${item.key}`);
			this.advanceAfter(1000, token);
		}
	},

	loadVideo (item, token) {
		const w = this.wrapper;
		const video = w.querySelector(".video-current");
		const photoCurrent = w.querySelector(".photo-current");
		const photoBack = w.querySelector(".photo-back");
		const v = this.config.video;
		const capMs = Math.max(5, Number(v.maxDurationSeconds) || 300) * 1000;

		video.onloadedmetadata = () => {
			if (token !== this.playToken) return;
			// let it play to the end (or loop) up to the cap
			const durMs = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : this.config.displayDurationSeconds * 1000;
			this.advanceAfter(v.loop ? Math.min(Math.max(durMs, this.config.displayDurationSeconds * 1000), capMs) : Math.min(durMs + 1000, capMs), token);
		};
		video.onloadeddata = () => {
			if (token !== this.playToken) return;
			const vb = w.querySelector(".video-back");
			const dropPhoto = () => {
				photoCurrent.style.display = "none";
				photoBack.style.display = "none";
				this.releasePhotoLayers();
			};
			if (this.crossfade) {
				// the old photo or video fades out over this one (at full strength)
				this.beginOutgoing();
				dropPhoto();
				video.classList.remove("fade-in", "fade-out");
				vb?.classList.remove("fade-in", "fade-out");
				this.shownVideo = video;
			} else {
				// fade the video (and its backdrop) in over the photo, then drop the photo
				this.fade("fade-in", video, vb);
				setTimeout(() => token === this.playToken && dropPhoto(), this.transitionMs());
			}
			video.style.display = "block";
			this.drawVideoBack(video);
			// the black-background edge fade is for photos only
			const overlay = w.querySelector(".edge-fade");
			if (overlay) overlay.style.display = "none";
			this.fadeDims = null;
			if (this.applyBlur) this.placeEdgeFade(video.videoWidth, video.videoHeight, ".video-current");
			this.updateAttribution(item);
			this.updateInfo(item);
			if (v.autoplay) {
				video.play().catch(() => {
					// not allowed to autoplay with sound here: play muted instead
					if (token !== this.playToken || video.muted) return;
					video.muted = true;
					video.play().catch(() => {});
				});
			}
		};
		video.onended = () => {
			if (token === this.playToken && !v.loop) this.next();
		};
		video.onerror = () => {
			if (token !== this.playToken) return;
			Log.error(`${this.name}: cannot play ${item.key}`);
			this.advanceAfter(1000, token);
		};

		video.autoplay = v.autoplay;
		video.loop = v.loop;
		video.src = this.mediaUrl(item);
		video.load();

		if (this.config.displayStyle === "absolute" && this.config.absoluteOptions?.enabled) {
			const size = `${this.config.absoluteOptions.size || 400}px`;
			if (this.config.absoluteOptions.side === "horizontal") Object.assign(video.style, { maxWidth: size, width: "100%", height: "auto" });
			else Object.assign(video.style, { maxHeight: size, height: "100%", width: "auto" });
		}
	},

	showPhoto (item) {
		const token = ++this.playToken;
		const w = this.wrapper;
		const photoCurrent = w.querySelector(".photo-current");
		const photoBack = w.querySelector(".photo-back");
		const url = this.mediaUrl(item);
		const img = new Image();

		img.onload = () => {
			if (token !== this.playToken) return;
			const vb = w.querySelector(".video-back");
			// crossfade: the old photo or video fades out over this photo
			const crossed = this.beginOutgoing();
			this.fadeInPhoto = !crossed;
			const video = w.querySelector(".video-current");
			const stopVideo = () => {
				if (video) {
					this.stopVideoElement(video);
					video.classList.remove("fade-in", "fade-out");
				}
				if (vb) vb.style.display = "none";
				vb?.classList.remove("fade-in", "fade-out");
				this.maskEdges(null, ".video-current");
			};
			if (!this.crossfade && video?.style.display === "block") {
				// fade the video out over the new photo, then release the decoder
				this.fade("fade-out", video, vb);
				setTimeout(() => token === this.playToken && stopVideo(), this.transitionMs());
			} else {
				stopVideo();
			}
			photoCurrent.style.display = "block";
			photoBack.style.display = "block";

			if (this.config.displayStyle === "absolute" && this.config.absoluteOptions?.enabled) {
				const { side, size = 400 } = this.config.absoluteOptions;
				const ratio = img.width / img.height;
				photoCurrent.style.width = side === "horizontal" ? `${size}px` : `${Math.round(size * ratio)}px`;
				photoCurrent.style.height = side === "horizontal" ? `${Math.round(size / ratio)}px` : `${size}px`;
			}

			if (this.renderer === "canvas") {
				this.paintCanvas(item, img, token);
				this.advanceAfter(this.config.displayDurationSeconds * 1000, token);
				return;
			}

			const css = `url("${url.replace(/"/g, "%22")}")`;
			photoBack.style.backgroundImage = css;
			requestAnimationFrame(() => {
				photoCurrent.classList.remove("animated");
				void photoCurrent.offsetWidth; // restart the fade-in
				photoCurrent.style.backgroundImage = css;
				photoCurrent.style.backgroundSize = this.config.displayStyle === "absolute"
					? "100% 100%"
					: this.config.displayStyle === "wallpaper" || this.config.displayStyle === "fill" ? "cover" : "contain";
				if (this.fadeInPhoto) photoCurrent.classList.add("animated");
				this.placeEdgeFade(img.naturalWidth, img.naturalHeight);
				this.updateAttribution(item);
				this.updateInfo(item);
			});
			this.advanceAfter(this.config.displayDurationSeconds * 1000, token);
		};
		img.onerror = () => {
			if (token !== this.playToken) return;
			Log.error(`${this.name}: cannot load ${item.key}`);
			this.advanceAfter(1000, token);
		};
		img.src = url;
	},

	/**
	 * applyBlur for videos: a still, blurred, gray, darkened copy of the video's
	 * first frame (the same look as the photo backdrop), drawn once into a small
	 * canvas. CSS scales it up to the screen.
	 */
	drawVideoBack (video) {
		const vb = this.wrapper?.querySelector(".video-back");
		if (!vb) return;
		const box = vb.parentElement.getBoundingClientRect();
		vb.width = Math.max(1, Math.round(box.width / 4));
		vb.height = Math.max(1, Math.round(box.height / 4));
		vb.style.display = "block";
		const ctx = vb.getContext("2d");
		const iw = video.videoWidth, ih = video.videoHeight;
		if (!iw || !ih) return;
		const k = Math.max(vb.width / iw, vb.height / ih);
		ctx.filter = LOCALPHOTO_BACKDROP_FILTER;
		ctx.drawImage(video, (vb.width - iw * k) / 2, (vb.height - ih * k) / 2, iw * k, ih * k);
		ctx.filter = "none";
	},

	/** Stop a <video> and release its decoder. */
	stopVideoElement (video) {
		video.pause();
		video.removeAttribute("src");
		video.load();
		video.style.display = "none";
	},

	/**
	 * crossfade: put what is on screen now (the photo layers, or the playing
	 * video with its backdrop) into a layer on top, and fade that layer out
	 * while the new item shows below it at full strength. The video keeps
	 * playing during the fade. Returns false if nothing was on screen.
	 */
	beginOutgoing () {
		if (!this.crossfade || !this.wrapper) return false;
		this.finishOutgoing();
		const w = this.wrapper;
		const photoCurrent = w.querySelector(".photo-current");
		if (!photoCurrent) return false;
		const out = document.createElement("div");
		out.className = "outgoing";
		const vb = w.querySelector(".video-back");
		const video = this.shownVideo;
		if (video) {
			if (vb && vb.style.display !== "none") out.appendChild(this.cloneLayer(vb));
			video.classList.remove("fade-in", "fade-out");
			video.classList.replace("video-current", "video-outgoing"); // not found as the current video any more
			out.appendChild(video); // moved in the same task, so it keeps playing
			this.shownVideo = null;
		} else if (photoCurrent.style.display !== "none" && (photoCurrent.style.backgroundImage || this.bitmap)) {
			for (const el of [w.querySelector(".photo-back"), photoCurrent, w.querySelector(".edge-fade")]) {
				if (el && el.style.display !== "none") out.appendChild(this.cloneLayer(el));
			}
		}
		if (!out.childElementCount) return false;
		photoCurrent.parentElement.appendChild(out);
		this.fade("fade-out", out);
		this.outgoing = { out, video, timer: setTimeout(() => this.finishOutgoing(), this.transitionMs()) };
		return true;
	},

	/** End the crossfade: remove the old layer and release its video decoder. */
	finishOutgoing () {
		if (!this.outgoing) return;
		clearTimeout(this.outgoing.timer);
		if (this.outgoing.video) this.stopVideoElement(this.outgoing.video);
		this.outgoing.out.remove();
		this.outgoing = null;
	},

	/** Copy of a layer for the crossfade, with its canvas pixels and without its fade animation. */
	cloneLayer (el) {
		const copy = el.cloneNode(true);
		copy.classList.remove("animated", "fade-in", "fade-out");
		const from = el.tagName === "CANVAS" ? [el] : [...el.querySelectorAll("canvas")];
		const to = copy.tagName === "CANVAS" ? [copy] : [...copy.querySelectorAll("canvas")];
		from.forEach((c, i) => {
			to[i].width = c.width;
			to[i].height = c.height;
			if (c.width && c.height) to[i].getContext("2d").drawImage(c, 0, 0);
		});
		return copy;
	},

	/** Restart a fade animation ("fade-in" or "fade-out") on the given elements. */
	fade (cls, ...els) {
		for (const el of els) {
			if (!el) continue;
			el.classList.remove("fade-in", "fade-out");
			void el.offsetWidth; // restart the animation
			el.classList.add(cls);
		}
	},

	/** Transition length in ms (transitionDurationSeconds). */
	transitionMs () {
		return (this.config.transitionDurationSeconds || 2) * 1000;
	},

	/**
	 * Where the edge fade goes for an item of size mw x mh: the faded sides, the
	 * item's on-screen rectangle (x0, y0, w, h) and the fade width. null if no
	 * edge meets an empty bar (same aspect ratio as the screen, or cover).
	 */
	edgeFadeGeometry (mw, mh) {
		const bw = this.wrapper.clientWidth, bh = this.wrapper.clientHeight;
		if (!mw || !mh || !bw || !bh) return null;
		// same fit as the photo/video: cover (wallpaper, fill) or contain
		const style = this.config.displayStyle;
		const k = style === "wallpaper" || style === "fill" ? Math.max(bw / mw, bh / mh) : Math.min(bw / mw, bh / mh);
		const barX = (bw - mw * k) / 2, barY = (bh - mh * k) / 2;
		const sides = { left: barX >= 2, right: barX >= 2, top: barY >= 2, bottom: barY >= 2 };
		if (!sides.left && !sides.top) return null;
		const x0 = sides.left ? barX : 0, y0 = sides.top ? barY : 0;
		const w = bw - 2 * x0, h = bh - 2 * y0;
		const f = this.edgeFade;
		const size = Math.round(Math.min(f.pct ? Math.min(w, h) * f.pct / 100 : f.px, Math.min(w, h) / 2));
		return size < 1 ? null : { sides, x0, y0, w, h, size };
	},

	/**
	 * Fade the edges of an item of size mw x mh: over a black background with
	 * black overlays (photos only), over the blurred backdrop (applyBlur) with a
	 * mask on the photo or video (`target`), so its edges melt into the backdrop.
	 */
	placeEdgeFade (mw, mh, target = ".photo-current") {
		if (!this.edgeFade || !this.wrapper) return;
		if (this.config.displayStyle === "absolute" && this.config.absoluteOptions?.enabled) return;
		this.fadeDims = [mw, mh, target];
		const g = this.edgeFadeGeometry(mw, mh);
		if (this.applyBlur) {
			this.maskEdges(g, target);
			return;
		}
		if (target !== ".photo-current") return;
		const fade = this.wrapper.querySelector(".edge-fade");
		if (!fade) return;
		if (!g) {
			fade.style.display = "none";
			return;
		}
		// whole pixels, 1 px wider on the faded sides: the item may sit at a
		// sub-pixel position, and its outermost pixels must stay covered
		const x0 = g.sides.left ? Math.max(0, Math.floor(g.x0) - 1) : 0;
		const y0 = g.sides.top ? Math.max(0, Math.floor(g.y0) - 1) : 0;
		const w = this.wrapper.clientWidth - 2 * x0, h = this.wrapper.clientHeight - 2 * y0;
		const size = g.size;
		Object.assign(fade.style, { display: "block", left: `${x0}px`, top: `${y0}px`, width: `${w}px`, height: `${h}px` });
		fade.style.setProperty("--fade", `${size}px`);
		for (const c of fade.children) c.style.display = g.sides[c.className] ? "block" : "none";
		if (size === this.fadeSize) return;
		this.fadeSize = size;
		// ramp: opaque black at the outer edge, eased to transparent inside
		for (const c of fade.children) {
			const along = c.className === "left" || c.className === "right";
			const outerAtEnd = c.className === "right" || c.className === "bottom";
			c.width = along ? size : 1;
			c.height = along ? 1 : size;
			const ctx = c.getContext("2d");
			const img = ctx.createImageData(c.width, c.height);
			for (let i = 0; i < size; i++) {
				const t = (outerAtEnd ? size - 1 - i : i) / Math.max(1, size - 1);
				img.data[i * 4 + 3] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
			}
			ctx.putImageData(img, 0, 0);
		}
	},

	/** applyBlur: CSS mask on `target`, transparent at its faded edges (same eased ramp). null clears it. */
	maskEdges (g, target) {
		const pc = this.wrapper?.querySelector(target);
		if (!pc) return;
		if (!g) {
			pc.style.maskImage = "none";
			return;
		}
		// one axis: transparent at both ends of the item, opaque inside
		const axis = (dir, start, length) => {
			const stops = [];
			for (let i = 0; i <= 6; i++) {
				const t = i / 6, a = (t * t * (3 - 2 * t)).toFixed(3);
				stops.push(`rgba(0,0,0,${a}) ${(start + t * g.size).toFixed(1)}px`);
			}
			for (let i = 6; i >= 0; i--) {
				const t = i / 6, a = (t * t * (3 - 2 * t)).toFixed(3);
				stops.push(`rgba(0,0,0,${a}) ${(start + length - t * g.size).toFixed(1)}px`);
			}
			return `linear-gradient(${dir}, ${stops.join(", ")})`;
		};
		const masks = [];
		if (g.sides.left) masks.push(axis("to right", g.x0, g.w));
		if (g.sides.top) masks.push(axis("to bottom", g.y0, g.h));
		pc.style.maskImage = masks.join(", ");
		pc.style.maskComposite = "intersect";
		pc.style.maskRepeat = "no-repeat";
		pc.style.maskSize = "100% 100%";
	},

	/** Free the hidden photo's memory (decoded image, canvas, texture) while a video plays. */
	releasePhotoLayers () {
		const w = this.wrapper;
		if (this.renderer === "canvas") {
			if (this.bitmap?.close) this.bitmap.close();
			this.bitmap = null;
			for (const c of [w.querySelector(".photo-current canvas"), w.querySelector(".photo-back canvas")]) {
				if (!c) continue;
				c.width = 1;
				c.height = 1;
			}
		} else {
			w.querySelector(".photo-current").style.backgroundImage = "none";
			w.querySelector(".photo-back").style.backgroundImage = "none";
		}
	},

	/** Canvas renderer: decode, then swap the photo in one frame and restart the fade. */
	async paintCanvas (item, img, token) {
		let src = img;
		try {
			if (typeof createImageBitmap === "function") src = await createImageBitmap(img); // decoded off the main thread
		} catch {
			src = img;
		}
		if (token !== this.playToken) {
			if (src.close) src.close();
			return;
		}
		requestAnimationFrame(() => {
			if (token !== this.playToken) return;
			const pc = this.wrapper.querySelector(".photo-current");
			pc.classList.remove("animated");
			void pc.offsetWidth; // restart the fade-in
			if (this.bitmap && this.bitmap !== src && this.bitmap.close) this.bitmap.close();
			this.bitmap = src;
			this.drawPhoto(src);
			if (this.fadeInPhoto) pc.classList.add("animated");
			this.updateAttribution(item);
			this.updateInfo(item);
		});
	},

	/** Draw `src` into the photo canvas (same fit as the CSS renderer) and the backdrop. */
	drawPhoto (src) {
		const w = this.wrapper;
		const pc = w?.querySelector(".photo-current canvas");
		if (!pc) return;
		const dpr = window.devicePixelRatio || 1;
		const box = pc.getBoundingClientRect();
		const cw = Math.max(1, Math.min(4096, Math.round(box.width * dpr)));
		const ch = Math.max(1, Math.min(4096, Math.round(box.height * dpr)));
		if (pc.width !== cw || pc.height !== ch) {
			pc.width = cw;
			pc.height = ch;
		}
		const iw = src.width, ih = src.height;
		const style = this.config.displayStyle;
		let dw = cw, dh = ch;
		if (!(style === "absolute" && this.config.absoluteOptions?.enabled)) {
			const k = style === "wallpaper" || style === "fill" ? Math.max(cw / iw, ch / ih) : Math.min(cw / iw, ch / ih);
			dw = iw * k;
			dh = ih * k;
		}
		const ctx = pc.getContext("2d");
		ctx.clearRect(0, 0, cw, ch);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(src, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
		this.placeEdgeFade(iw, ih);

		// blurred, gray, darkened copy behind it (applyBlur), drawn small and scaled up by CSS
		const bc = w.querySelector(".photo-back canvas");
		if (bc && this.applyBlur) {
			const bb = bc.getBoundingClientRect();
			const bw = Math.max(1, Math.round(bb.width / 4)), bh = Math.max(1, Math.round(bb.height / 4));
			bc.width = bw;
			bc.height = bh;
			const b = bc.getContext("2d");
			const k = Math.max(bw / iw, bh / ih);
			b.filter = LOCALPHOTO_BACKDROP_FILTER;
			b.drawImage(src, (bw - iw * k) / 2, (bh - ih * k) / 2, iw * k, ih * k);
			b.filter = "none";
		}
	},

	/** Date / "x ago" / place of the item, one per line (only lines with data). */
	updateInfo (item) {
		const el = this.wrapper?.querySelector(".photo-info");
		if (!el) return;
		const info = item.info || {};
		const lines = [];
		if (this.config.showImageInfo) {
			// keep the camera's own UTC offset ("…-04:00"): show the time as it was there
			const m = info.taken && typeof moment === "function"
				? (/[+-]\d\d:?\d\d$|Z$/.test(info.taken) ? moment.parseZone(info.taken) : moment(info.taken))
				: null;
			for (const field of this.config.imageInfo || []) {
				if (field === "date" && m?.isValid()) lines.push(m.format(this.config.imageInfoDateFormat));
				else if (field === "since" && m?.isValid()) lines.push(m.fromNow());
				else if ((field === "place" || field === "geo") && info.place) lines.push(info.place);
			}
		}
		el.replaceChildren(...lines.map((text) => {
			const line = document.createElement("div");
			line.textContent = text; // text only, never HTML
			return line;
		}));
		el.style.display = lines.length ? "block" : "none";
	},

	updateAttribution (item) {
		const container = this.wrapper?.querySelector(".attribution-container");
		const textEl = this.wrapper?.querySelector(".attribution");
		if (!container || !textEl) return;
		const a = this.config.attribution;
		const text = a?.enabled && a.attributions?.[item.key.split("/")[0]];
		if (!text) {
			container.style.display = "none";
			return;
		}
		textEl.textContent = text;
		container.className = "attribution-container";
		container.setAttribute("data-relative", a.relativeTo || "display");
		if (a.position === "dynamic") {
			const order = ["top-left", "top-right", "bottom-right", "bottom-left"];
			this.corner = order[(order.indexOf(this.corner) + 1) % order.length];
			container.classList.add(this.corner);
		} else {
			container.classList.add(a.corner || "bottom-right");
		}
		container.style.display = "block";
	},

	// ---- random_dedupe state (kept across page reloads) ----
	reconcileDedupeQueue () {
		const keys = this.media.map((m) => m.key);
		const all = new Set(keys);
		this.dedupeQueue = this.dedupeQueue.filter((k) => all.has(k));
		this.shownKeys = new Set([...this.shownKeys].filter((k) => all.has(k)));
		const queued = new Set(this.dedupeQueue);
		const fresh = keys.filter((k) => !queued.has(k) && !this.shownKeys.has(k));
		if (fresh.length) this.dedupeQueue = this.shuffle(fresh).concat(this.dedupeQueue); // new files first
		this.persistState();
	},

	shuffle (arr) {
		const a = arr.slice();
		for (let i = a.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[a[i], a[j]] = [a[j], a[i]];
		}
		return a;
	},

	loadState (name, fallback) {
		try {
			const v = JSON.parse(localStorage.getItem(`MMM-LocalPhoto_${name}`));
			return Array.isArray(v) ? v : fallback;
		} catch {
			return fallback;
		}
	},

	persistState () {
		clearTimeout(this.persistTimer);
		this.persistTimer = setTimeout(() => {
			try {
				localStorage.setItem("MMM-LocalPhoto_dedupeQueue", JSON.stringify(this.dedupeQueue));
				localStorage.setItem("MMM-LocalPhoto_shownKeys", JSON.stringify([...this.shownKeys]));
			} catch {
				// storage full or disabled: dedupe just restarts after a reload
			}
		}, 500);
	}
});
