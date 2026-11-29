# Voice Clip demo

A mobile web page where you pick a looping character clip, keep it as it is or record your own voice over a silent version, and save or share the result. Everything happens in the browser.

**Try it on your phone:** https://zmey-dev.github.io/voice-clip-demo/

## How it works

- **Recording.** The MediaRecorder API records up to 15 seconds. Safari and recent Chrome record AAC in MP4. Older browsers that only record WebM get that one small voice track converted to AAC with WebCodecs.
- **Merging without re-encoding the video.** The clip's compressed H.264 frames are copied as they are with mp4box.js and repeated on the timeline until the voice ends, then written with the voice into a regular MP4 (mp4-muxer). Nothing heavy is loaded (no FFmpeg.wasm), so memory stays low on older iPhones. A 15 second clip merges in well under a second.
- **Saving.** On iPhone the Save button opens the share sheet, where "Save Video" puts the clip in Photos. Android opens its share menu. Desktop browsers download the file.
- **Save limit.** Two saves per person. In this demo the count is kept on the device; the real build checks and reserves it on the server (Upstash Redis) before each save, and gives it back if the share is cancelled.
- **Edge cases.** Blocked microphone, recording that stops by itself at 15 seconds, Instagram or TikTok in-app browsers, slow networks (poster frames first).

## Tested

`.github/workflows/safari.yml` runs the whole flow in real Safari on macOS (same WebKit recording as iPhone), checks that the merged file decodes cleanly, and adds it to the iPhone Simulator's Photos library. It was also run in Chrome on Android and on desktop.

The six characters and their music are placeholders made for this demo (rendered from SVG). The real build uses your clips.
