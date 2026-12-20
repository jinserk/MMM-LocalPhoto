# MMM-LocalPhoto

A [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) module that shows **photos and videos from a local folder** as a slideshow. You don't need a cloud account, S3 or API keys: copy files into the folder and they show up.

The display code is based on [MMM-S3Photos](https://github.com/uphillcheddar/MMM-S3Photos) by uphillcheddar (MIT). The AWS S3/Lambda part has been replaced by a local folder scanner.

## Features

- Photos (`jpg jpeg png gif webp avif bmp svg`) and videos (`mp4 webm ogg ogv mov m4v mkv`), including subfolders.
- **New, changed and deleted files are picked up automatically.** The folder is watched, with a periodic rescan as a fallback, and the item on screen keeps playing.
- **Videos play to the end** (up to `video.maxDurationSeconds`); photos show for `displayDurationSeconds`.
- Display styles: `wallpaper` (cover), `fill`, `fit-display` (whole image, optional blurred background), `absolute` (fixed size).
- Order: `random_dedupe` (everything once before repeating, kept across reloads), `random`, `newest_first`, `oldest_first`.
- Optional per-folder attribution text.
- No npm dependencies.

## Install

```sh
cd ~/MagicMirror/modules
git clone https://github.com/jinserk/MMM-LocalPhoto.git
```

Put your files in `MMM-LocalPhoto/media/`, or point `mediaDir` at any folder.

## Config

```js
{
	module: "MMM-LocalPhoto",
	position: "fullscreen_below",
	config: {
		mediaDir: "/home/pi/Pictures/mirror", // absolute, or relative to the module folder
		displayStyle: "fit-display",
		applyBlur: true,
		displayDurationSeconds: 30,
		displayOrder: "random_dedupe",
		video: { muted: true, maxDurationSeconds: 120 }
	}
}
```

| Option | Default | Description |
|---|---|---|
| `mediaDir` | `"media"` | Folder to scan (recursively). Relative paths are relative to the module folder. Read on the server only. |
| `photoRenderer` | `"css"` | How photos are drawn: `"css"` (background image) or `"canvas"`. A browser can override it with `?photoRenderer=canvas` in its URL (see below). |
| `mode` | `"all"` | What to show: `"all"` (photos and videos), `"photosOnly"` or `"videosOnly"`. A browser can override it with `?mode=photosOnly` in its URL, e.g. on a display too weak to play the videos. |
| `rescanIntervalSeconds` | `300` | Fallback full rescan; `0` disables it. Changes are normally picked up within ~2 s via file watching. |
| `displayDurationSeconds` | `30` | How long each photo is shown. |
| `transitionDurationSeconds` | `2` | Fade-in duration. |
| `crossfade` | `false` | `true`: the old photo or video fades out over the new one, so both are on screen during the fade (photo to photo, photo to video, video to photo, video to video). Two items are in memory during the fade, and from video to video two videos play for that time, so leave it off on small devices. A browser can override it with `?crossfade=true` in its URL. |
| `displayStyle` | `"wallpaper"` | `wallpaper`, `fill`, `fit-display` or `absolute`. |
| `applyBlur` | `false` | Blurred, gray, dimmed copy of the photo or video behind it, filling the empty space. For a video, the copy is a still image of its first frame. A browser can override it with `?applyBlur=true` (or `false`) in its URL. With it, `edgeFade` fades the photo into the blurred copy instead of into black. |
| `edgeFade` | `0` | Softly fades a photo into the black bars beside it (`fit-display`): `0` (off), a percentage of the photo's shorter side (`"5%"`), or pixels (`40`). Only the edges that meet a bar fade (left/right for a portrait photo on a landscape screen); a photo with the screen's aspect ratio, or one that covers the screen, isn't faded. Videos are shown without the fade. A browser can override it with `?edgeFade=...` in its URL. With `applyBlur`, the photo's edges fade into the blurred copy (a CSS mask). Not used with `absoluteOptions`. |
| `absoluteOptions` | see source | `{ enabled, side: "horizontal"\|"vertical", size, blurContainer: { width, height } }` for `absolute`. |
| `displayOrder` | `"random_dedupe"` | `random_dedupe`, `random`, `newest_first`, `oldest_first` (by file modification time). |
| `video.muted` | `true` | Browsers only autoplay muted videos. |
| `video.volume` | `0` | Play videos with sound at this volume, `0`–`1` (e.g. `0.2`). `0` keeps `video.muted`. A browser can override it with `?videoVolume=0.2` in its URL. Autoplay with sound needs a browser that allows it (Chromium: `--autoplay-policy=no-user-gesture-required`); else the video plays muted. The video file must have a sound track. |
| `video.loop` | `false` | Loop a video until `displayDurationSeconds` or the cap is reached, whichever is longer. |
| `video.maxDurationSeconds` | `300` | Longest time one video plays before moving on. |
| `video.switchDelayMs` | `null` | Pause between two videos, so the previous video's hardware decoder is released before the next one starts. `null`: 1000 ms with the canvas renderer, 0 otherwise. |
| `video.autoplay`, `video.controls`, `video.preload` | `true`, `false`, `"metadata"` | Passed to the `<video>` element. |
| `videoPlayer` | `"browser"` | Who plays videos: `"browser"` (a `<video>` element) or `"native"` (a player on the display device, see below). A browser can override it with `?videoPlayer=native` in its URL. |
| `nativePlayerUrl` | `"http://127.0.0.1:8765"` | Where the native player's web server listens, as seen from the browser. |
| `showImageInfo` | `false` | Show the date/place overlay (see below). |
| `imageInfo` | `["date", "place"]` | Lines to show, in order: `date`, `since`, `place`. |
| `imageInfoDateFormat` | `"LL"` | moment.js date format. |
| `imageInfoCorner` | `"bottom-right"` | `top-left`, `top-right`, `bottom-left`, `bottom-right`. |
| `attribution` | disabled | `{ enabled, attributions: { "<top folder>": "text" }, position: "static"\|"dynamic", corner, relativeTo }` |

## Date and place overlay

Set `showImageInfo: true` to show each item's date and place in a corner:

```js
showImageInfo: true,
imageInfo: ["date", "place"],      // any of "date", "since" ("2 weeks ago"), "place"
imageInfoDateFormat: "MMMM D, YYYY", // moment.js format (default "LL")
imageInfoCorner: "bottom-right"
```

The info comes from an optional **`.mmm-localphoto.json`** in the media folder. It's a hidden file, so it's never shown or served:

```json
{ "version": 1, "items": {
    "2026/IMG_3123.jpg": { "taken": "2026-10-24T11:28:18-04:00", "place": "Bar Harbor, Maine" } } }
```

- Keys are paths relative to the media folder.
- `taken` is an ISO date. With an offset, it's shown as the local time where the photo was taken.
- `place` is any short text.

Files without an entry show no overlay. The file is re-read on every change, so tools can update it while the slideshow runs. [photo-sync](https://github.com/jinserk/magicmirror/tree/main/photo-sync) writes it, using offline reverse geocoding (GeoNames) for the place names.

## Raspberry Pi and other low-memory displays

On devices with about 512 MB of RAM (e.g. a Raspberry Pi Zero 2 W), Chromium turns on a low-memory mode that draws page content with **16 shades per colour channel** instead of 256. Photos then look flat, with visible bands and dither in skies and other smooth areas.

Canvases aren't affected, so `photoRenderer: "canvas"` draws each photo into a `<canvas>` and keeps full 8-bit colour. The fit, fade and blurred backdrop are the same as the CSS renderer.

To switch only that display, open the mirror there with the option in the URL, and leave other browsers on the plain URL:

```
http://<mirror>:8080/?photoRenderer=canvas
```

The setting survives MagicMirror's automatic reloads. Videos aren't affected by it.

To save memory, the hidden photo (decoded image and canvases) is freed while a video plays. With the canvas renderer the module also pauses 1 s between two videos (`video.switchDelayMs`), so two hardware decoders never hold GPU memory at the same time.

If such a display also cannot play the videos smoothly, show it photos only. URL options combine:

```
http://<mirror>:8080/?photoRenderer=canvas&mode=photosOnly
```

### Native video player

A small device can play videos much better in a native player than in the browser (a Raspberry Pi 2 drops about 1 in 4 frames of 1080p30 in Chromium, and none in mpv). With `videoPlayer: "native"` (or `?videoPlayer=native`) the module hands each video to a player behind a small web server on the display device (`nativePlayerUrl`, default `http://127.0.0.1:8765`):

1. It requests `GET <nativePlayerUrl>/play?url=<absolute video URL>&max=<seconds>`. The current photo stays on the page.
2. The player shows the video on top of the browser window, stopping at `max` seconds at the latest, and answers the request **when the video has ended**: JSON `{"ok": true}`, or `{"ok": false}` if it couldn't play it. The response needs `Access-Control-Allow-Origin` (the page is on another origin).
3. The module moves on (after 1 s if `ok` is false).

If the player can't be reached (no server on that device, e.g. another screen or a desktop browser), the video plays in the browser as usual.

## Media format tips

- **Photos:** use JPEG or WebP. **HEIC is not supported by browsers** (export iPhone photos as JPEG). Large photos (e.g. 4000×3000) work, but resizing to about the screen size saves memory on small devices like a Raspberry Pi.
- **Videos:** use **H.264 MP4** (or VP9 WebM). HEVC/H.265 `.mov` from phones usually won't play in Chromium. Keep the resolution near the screen's: 1080p on a Pi Zero 2 W can stutter.
## Adding, replacing and deleting files while it runs

You can change the folder at any time; the slideshow keeps playing.

- **Add:** new files appear within a few seconds. A file is listed only after it has stopped changing for 3 s, so a large file being copied with plain `cp` isn't shown half-written.
- **Replace** (same name, new content): picked up the same way. Media URLs carry a version (`?v=` from modification time and size), so browsers fetch the new file instead of a cached copy.
- **Delete:** removed from the list. If the deleted item is on screen, the slideshow moves on.
- Files and folders starting with `.` are ignored. Copying to `.name.tmp` and renaming when done (as `rsync` does) is the safest way.

## How media reaches the browser

- **Photos** are downloaded whole, then shown.
- **Videos** are streamed: the browser fetches the start (`preload: "metadata"`) and then the rest in chunks while playing, using HTTP range requests. A long video never has to be fully downloaded first.
- Files are cached by the browser for up to 1 hour. A replaced file gets a new URL, so the cache never shows an old version.

## Security

- `mediaDir` is read from `config.js` on the server, never from the browser, so a client can't make the module serve another directory.
- Files are served at `/MMM-LocalPhoto/media/…` with dotfiles denied, behind MagicMirror's `ipWhitelist`.
- Anyone allowed to open the mirror can view everything in the folder.

## License

MIT, see [LICENSE](LICENSE).
