# Facebook Reels – Enhanced Player

A lightweight Tampermonkey userscript that adds desktop media-player controls to Facebook Reels, including Reels opened from Messenger.

**Current version: 1.7.0**

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. [Install the userscript](./userscripts/Facebook-Reels-Enhanced-Player.user.js?raw=true).
3. Confirm installation in Tampermonkey and reload Facebook.

If automatic audio is blocked, allow audio and video autoplay for Facebook in your browser's site permissions.

## Controls

| Input | Action |
| --- | --- |
| Single click | Play / pause |
| Double click | Toggle fullscreen |
| F | Toggle fullscreen |
| M | Mute / unmute |
| Esc | Exit fullscreen |
| Scroll up over video | Increase volume by 5 percentage points |
| Scroll down over video | Decrease volume by 5 percentage points |

## Features

- Automatic unmute using Facebook's native audio controls where available.
- Optional automatic selection of the highest quality offered by the Reel's native quality menu. If Facebook exposes no compatible selector, playback continues in Auto; the script does not override adaptive streaming.
- Fullscreen audio controls and an on-screen volume indicator.
- Preserves volume when entering or exiting fullscreen and when muting/unmuting.
- Respects manual muting.
- Fast fullscreen click response (150 ms).
- Keyboard shortcuts are ignored in text fields.
- No external libraries or additional userscript permissions.

## Configuration

Edit the constants near the top of the script:

| Setting | Default |
| --- | --- |
| `AUTO_MAX_QUALITY` | `true` |
| `VOLUME_STEP` | `0.05` |
| `CLICK_DELAY` | `150` ms |
| `CHECK_INTERVAL` | `300` ms |
| `OVERLAY_DURATION` | `900` ms |

## Compatibility

The existing player controls have been tested by the project owner in Waterfox (Gecko) and Google Chrome (Chromium). Firefox, Edge, Brave, Vivaldi and Opera are expected to be compatible but have not been verified. The new native quality-selection feature is experimental and has passed JavaScript syntax and quality-label ranking checks; it has not yet been tested against the live Facebook player. Facebook may change its player implementation, which can affect functionality. Higher quality may increase buffering and bandwidth use.

## Changelog

- **1.7.0** – Add optional native maximum quality selection where supported.
- **1.6.2** – Set the default volume step to 5 percentage points.
- **1.6.1** – Preserve the previous volume when unmuting.
- **1.6.0** – Preserve volume across fullscreen transitions and improve click responsiveness.

This is an independent userscript, not affiliated with Meta or Facebook.
