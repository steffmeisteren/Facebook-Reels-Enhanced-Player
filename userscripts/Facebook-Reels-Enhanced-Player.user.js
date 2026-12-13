// ==UserScript==
// @name         Facebook Reels - Enhanced Player
// @namespace    steffen.facebook.reels
// @version      1.7.0
// @description  Auto unmute, fullscreen, volume preservation and optional native quality selection.
// @match        https://facebook.com/*
// @match        https://*.facebook.com/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(() => {
    'use strict';

    // USER SETTINGS
    const AUTO_MAX_QUALITY = true;
    const VOLUME_STEP = 0.05;
    const CLICK_DELAY = 150;
    const CHECK_INTERVAL = 300;
    const OVERLAY_DURATION = 900;

    const UNMUTE_LABEL = /^(unmute(?: video| audio)?|turn (?:sound|audio) on|enable (?:sound|audio)|slå på lyd(?:en)?|aktiver lyd(?:en)?|opphev demping|fjern demping)$/i;
    const MUTE_LABEL = /^(mute(?: video| audio)?|turn (?:sound|audio) off|disable (?:sound|audio)|slå av lyd(?:en)?|demp(?: lyd(?:en)?)?)$/i;
    const BUTTON_SELECTOR = 'button, [role="button"]';
    const attempts = new WeakMap();
    const volumeStates = new WeakMap();
    const preMuteVolumes = new WeakMap();

    const nativeVolume = Object.getOwnPropertyDescriptor(
        HTMLMediaElement.prototype, 'volume'
    );

    let manualMute = false;
    let lastVolumeChange = 0;
    let volumeOverlay = null;
    let overlayTimer = null;
    let fs = null;
    let pendingClick = null;
    let lastSingleClick = null;

    // HELPERS
    function isReelsPage() {
        return /^\/(?:reels?|share\/r)(?:\/|$)/i.test(location.pathname);
    }

    function getButtonState(button) {
        for (const name of ['aria-label', 'title', 'data-tooltip-content']) {
            const label = (button.getAttribute(name) || '').trim();
            if (UNMUTE_LABEL.test(label)) return 'unmute';
            if (MUTE_LABEL.test(label)) return 'mute';
        }
        return null;
    }

    function visibleArea(element) {
        const r = element.getBoundingClientRect();
        return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) *
            Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    }

    function isVisible(element) {
        if (!visibleArea(element)) return false;
        const style = getComputedStyle(element);
        return style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            style.pointerEvents !== 'none';
    }

    function getActiveVideo() {
        return [...document.querySelectorAll('video')]
            .filter(v => !v.paused && !v.ended && visibleArea(v) > 10000)
            .sort((a, b) => visibleArea(b) - visibleArea(a))[0];
    }

    function getFullscreenVideo() {
        const element = document.fullscreenElement;
        if (fs && element === fs.host) return fs.video;
        if (element instanceof HTMLVideoElement) return element;
        return null;
    }

    function getCurrentVideo() {
        return getFullscreenVideo() || getActiveVideo() ||
            [...document.querySelectorAll('video')]
                .filter(v => visibleArea(v) > 10000)
                .sort((a, b) => visibleArea(b) - visibleArea(a))[0];
    }

    function getVideoAtPointer(event) {
        return [...document.querySelectorAll('video')]
            .filter(v => {
                const r = v.getBoundingClientRect();
                return visibleArea(v) > 10000 &&
                    event.clientX >= r.left && event.clientX <= r.right &&
                    event.clientY >= r.top && event.clientY <= r.bottom;
            })
            .sort((a, b) => visibleArea(b) - visibleArea(a))[0];
    }

    function findAudioButton(video, desiredState) {
        const matching = root =>
            [...root.querySelectorAll(BUTTON_SELECTOR)]
                .filter(b => !b.closest('.sfr-fs-ui') &&
                    getButtonState(b) === desiredState && isVisible(b));
        let container = video.parentElement;
        while (container && container !== document.body) {
            const buttons = matching(container);
            if (buttons.length === 1) return buttons[0];
            if (buttons.length > 1) return null;
            container = container.parentElement;
        }
        const buttons = matching(document);
        return buttons.length === 1 ? buttons[0] : null;
    }

    function isTyping(event) {
        return event.composedPath().some(el =>
            el instanceof HTMLElement &&
            (el.isContentEditable ||
                el.matches('input, textarea, select, [role="textbox"]')));
    }

    // AUTOMATIC UNMUTE AND MANUAL AUDIO CONTROLS
    document.addEventListener('click', event => {
        if (!event.isTrusted || !isReelsPage()) return;
        if (!(event.target instanceof Element)) return;
        if (event.target.closest('.sfr-fs-ui')) return;
        const button = event.target.closest(BUTTON_SELECTOR);
        if (!button) return;
        const state = getButtonState(button);
        if (!state) return;
        const video = getCurrentVideo();

        if (state === 'mute') {
            if (video) rememberBeforeMute(video);
            manualMute = true;
        } else if (state === 'unmute') {
            manualMute = false;
            if (video) {
                const desired = getBeforeMuteVolume(video);
                // Capture the volume before Facebook's own click handler.
                // Delayed retries also cover asynchronous player resets.
                restoreVolume(video, desired);
            }
        }
    }, true);

    function checkAudio() {
        if (!isReelsPage()) {
            manualMute = false;
            return;
        }
        if (manualMute || document.hidden || getFullscreenVideo()) return;
        const video = getActiveVideo();
        if (!video) return;
        const button = findAudioButton(video, 'unmute');
        if (!button) return;
        const key = location.pathname + '|' + video.currentSrc;
        const previous = attempts.get(video);
        const now = performance.now();
        if (previous?.key === key) {
            if (previous.count >= 2 || now - previous.time < 1500 || !video.muted) return;
        }
        attempts.set(video, {
            key,
            time: now,
            count: previous?.key === key ? previous.count + 1 : 1
        });
        const desired = getBeforeMuteVolume(video);
        button.click();
        restoreVolume(video, desired);
    }

    // NATIVE VOLUME CONTROL
    function getVolume(video) {
        return nativeVolume?.get ? nativeVolume.get.call(video) : video.volume;
    }

    function setVolume(video, value) {
        value = Math.max(0, Math.min(1, value));
        if (nativeVolume?.set) nativeVolume.set.call(video, value);
        else video.volume = value;
    }

    function getDesiredVolume(video) {
        const state = volumeStates.get(video);
        if (state && state.source === video.currentSrc &&
            performance.now() - state.time < 1200) return state.value;
        return getVolume(video);
    }

    function rememberBeforeMute(video, value = getDesiredVolume(video)) {
        if (value > 0) {
            preMuteVolumes.set(video, { value, source: video.currentSrc });
        }
    }

    function getBeforeMuteVolume(video) {
        const remembered = preMuteVolumes.get(video);
        if (remembered?.source === video.currentSrc) return remembered.value;
        const current = getDesiredVolume(video);
        return current > 0 ? current : VOLUME_STEP;
    }

    function restoreVolume(video, value, delays = [50, 150, 300, 600, 1000]) {
        value = Math.max(0, Math.min(1, value));
        const state = { value, time: performance.now(), source: video.currentSrc };
        volumeStates.set(video, state);

        function apply() {
            if (!video.isConnected || !isReelsPage()) return;
            if (volumeStates.get(video) !== state || video.currentSrc !== state.source) return;
            if (Math.abs(getVolume(video) - value) > 0.001) setVolume(video, value);
        }

        apply();
        delays.forEach(delay => setTimeout(apply, delay));
    }

    // FULLSCREEN STYLES
    function installStyles() {
        if (document.getElementById('sfr-fs-styles')) return;
        const style = document.createElement('style');
        style.id = 'sfr-fs-styles';
        style.textContent = "\n            .sfr-fs-host:fullscreen {\n                position: relative !important;\n                display: block !important;\n                width: 100% !important;\n                height: 100% !important;\n                max-width: none !important;\n                max-height: none !important;\n                margin: 0 !important;\n                padding: 0 !important;\n                overflow: hidden !important;\n                background: #000 !important;\n                transform: none !important;\n                border-radius: 0 !important;\n                isolation: isolate;\n            }\n            .sfr-fs-host:fullscreen > :not(.sfr-fs-video):not(.sfr-fs-ui) {\n                visibility: hidden !important;\n                pointer-events: none !important;\n            }\n            .sfr-fs-host:fullscreen > .sfr-fs-video {\n                position: absolute !important;\n                inset: 0 !important;\n                width: 100% !important;\n                height: 100% !important;\n                max-width: none !important;\n                max-height: none !important;\n                margin: 0 !important;\n                padding: 0 !important;\n                object-fit: contain !important;\n                transform: none !important;\n                border-radius: 0 !important;\n                display: block !important;\n                visibility: visible !important;\n                opacity: 1 !important;\n                pointer-events: auto !important;\n                z-index: 1 !important;\n                cursor: pointer;\n            }\n            .sfr-fs-ui { display: none; }\n            .sfr-fs-host:fullscreen > .sfr-fs-ui {\n                display: block;\n                position: absolute;\n                inset: 0;\n                z-index: 2147483647;\n                pointer-events: none;\n            }\n            .sfr-fs-ui button {\n                position: absolute;\n                bottom: 28px;\n                right: 28px;\n                display: grid;\n                place-items: center;\n                width: 48px;\n                height: 48px;\n                padding: 0;\n                border: 0;\n                border-radius: 50%;\n                background: rgba(25,25,25,.78);\n                color: white;\n                cursor: pointer;\n                pointer-events: auto;\n                box-shadow: 0 4px 18px rgba(0,0,0,.32);\n            }\n            .sfr-fs-ui button:hover { background: rgba(65,65,65,.95); }\n            .sfr-fs-ui button:focus-visible { outline: 2px solid white; }\n            .sfr-fs-ui button svg { width: 24px; height: 24px; }\n            .sfr-fs-indicator {\n                position: absolute;\n                top: 28px;\n                left: 50%;\n                transform: translateX(-50%);\n                padding: 12px 20px;\n                background: rgba(0,0,0,.78);\n                color: #fff;\n                border-radius: 12px;\n                font: 600 18px system-ui,sans-serif;\n                pointer-events: none;\n                display: none;\n            }";
        (document.head || document.documentElement).appendChild(style);
    }

    // FULLSCREEN AUDIO UI
    function updateMuteIcon() {
        if (!fs) return;
        const silent = fs.video.muted || getVolume(fs.video) === 0;
        const label = silent ? 'Unmute (M)' : 'Mute (M)';
        fs.button.title = label;
        fs.button.setAttribute('aria-label', label);
        fs.button.innerHTML =
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M3 9h4l5-4v14l-5-4H3z"/>' +
            (silent
                ? '<path d="m16 9 6 6m0-6-6 6"/>'
                : '<path d="M16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>') +
            '</svg>';
    }

    function showFullscreenIndicator(text) {
        if (!fs || document.fullscreenElement !== fs.host) return;
        const state = fs;
        clearTimeout(state.indicatorTimer);
        state.indicator.textContent = text;
        state.indicator.style.display = 'block';
        state.indicatorTimer = setTimeout(() => {
            state.indicator.style.display = 'none';
        }, OVERLAY_DURATION);
    }

    function clearPendingClick() {
        clearTimeout(pendingClick);
        pendingClick = null;
    }

    function syncNativeMute(video, desired) {
        if (!video.isConnected || !isReelsPage()) return;
        const button = findAudioButton(video, desired ? 'mute' : 'unmute');
        if (button) button.click();
        if (video.muted !== desired) video.muted = desired;
    }

    // FULLSCREEN MANAGEMENT
    function cleanupFullscreen(sync = true) {
        const state = fs;
        if (!state) return;
        fs = null;
        clearPendingClick();
        clearTimeout(state.indicatorTimer);
        lastSingleClick = null;
        state.video.removeEventListener('volumechange', updateMuteIcon);
        state.ui.remove();
        state.host.classList.remove('sfr-fs-host');
        state.video.classList.remove('sfr-fs-video');

        if (sync && state.muteOverride !== null) {
            const desired = state.muteOverride;
            requestAnimationFrame(() => {
                if (!fs && state.video.isConnected &&
                    state.video.currentSrc === state.source &&
                    manualMute === desired) {
                    syncNativeMute(state.video, desired);
                }
            });
        }
    }

    async function toggleFullscreen(video) {
        clearPendingClick();
        try {
            if (document.fullscreenElement) {
                await document.exitFullscreen();
                return;
            }
            if (fs) return;
            const host = video.parentElement;
            const savedVolume = getDesiredVolume(video);
            if (!host || host === document.body) {
                await video.requestFullscreen();
                restoreVolume(video, savedVolume);
                return;
            }
            installStyles();
            host.classList.add('sfr-fs-host');
            video.classList.add('sfr-fs-video');
            const ui = document.createElement('div');
            ui.className = 'sfr-fs-ui';
            const button = document.createElement('button');
            button.type = 'button';
            const indicator = document.createElement('div');
            indicator.className = 'sfr-fs-indicator';
            ui.append(button, indicator);
            host.appendChild(ui);
            fs = {
                host, video, ui, button, indicator,
                indicatorTimer: null, muteOverride: null,
                source: video.currentSrc, savedVolume
            };
            video.addEventListener('volumechange', updateMuteIcon);
            updateMuteIcon();
            await host.requestFullscreen();
        } catch (error) {
            cleanupFullscreen(false);
            console.warn('Reels fullscreen:', error);
        }
    }

    document.addEventListener('fullscreenchange', () => {
        if (fs) {
            const state = fs;
            const video = state.video;
            const savedVolume = state.savedVolume;
            if (document.fullscreenElement !== state.host) cleanupFullscreen();
            if (video.isConnected && video.currentSrc === state.source) {
                restoreVolume(video, savedVolume);
            }
        }
        if (volumeOverlay) volumeOverlay.style.display = 'none';
    });

    // PLAY / PAUSE
    function setPlayback(video, shouldPlay) {
        if (shouldPlay) {
            video.play().catch(error => console.warn('Reels play:', error));
        } else {
            video.pause();
        }
    }

    function togglePlayback(video) {
        setPlayback(video, video.paused || video.ended);
    }

    // MUTE / UNMUTE WITH VOLUME PRESERVATION
    function toggleMute(video) {
        const shouldMute = !video.muted && getVolume(video) > 0;
        if (shouldMute) rememberBeforeMute(video);
        const desiredVolume = shouldMute
            ? getDesiredVolume(video)
            : getBeforeMuteVolume(video);

        manualMute = shouldMute;

        if (fs && document.fullscreenElement === fs.host && video === fs.video) {
            fs.muteOverride = shouldMute;
            fs.savedVolume = desiredVolume;
            video.muted = shouldMute;
            restoreVolume(video, desiredVolume);
            updateMuteIcon();
            return;
        }

        const button = findAudioButton(video, shouldMute ? 'mute' : 'unmute');
        if (button) button.click();
        else video.muted = shouldMute;

        restoreVolume(video, desiredVolume);
    }

    // FAST SINGLE-CLICK PLAY / PAUSE
    window.addEventListener('click', event => {
        if (!isReelsPage() || !fs || document.fullscreenElement !== fs.host) return;
        if (!(event.target instanceof Element) || !fs.host.contains(event.target)) return;
        const state = fs;
        event.preventDefault();
        event.stopImmediatePropagation();
        clearPendingClick();
        if (state.button.contains(event.target)) {
            lastSingleClick = null;
            toggleMute(state.video);
            return;
        }
        if (event.detail > 1) return;
        const clickState = {
            video: state.video,
            wasPlaying: !state.video.paused && !state.video.ended,
            time: performance.now(),
            executed: false
        };
        lastSingleClick = clickState;
        pendingClick = setTimeout(() => {
            pendingClick = null;
            if (fs === state && document.fullscreenElement === state.host) {
                clickState.executed = true;
                togglePlayback(state.video);
            }
        }, CLICK_DELAY);
    }, true);

    // DOUBLE-CLICK FULLSCREEN
    window.addEventListener('dblclick', event => {
        if (!isReelsPage() || !(event.target instanceof Element)) return;
        const fullscreenVideo = getFullscreenVideo();
        const video = fullscreenVideo || getVideoAtPointer(event);
        if (!video) return;

        if (fs?.button.contains(event.target)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }

        if (!fullscreenVideo) {
            const control = event.target.closest(
                'button, [role="button"], a, input, [role="slider"]'
            );
            if (control && !control.contains(video)) {
                const c = control.getBoundingClientRect();
                const v = video.getBoundingClientRect();
                if (c.width < v.width * 0.8 || c.height < v.height * 0.8) return;
            }
        }

        event.preventDefault();
        event.stopImmediatePropagation();
        clearPendingClick();
        if (fullscreenVideo && lastSingleClick?.video === video &&
            lastSingleClick.executed && performance.now() - lastSingleClick.time < 1000) {
            setPlayback(video, lastSingleClick.wasPlaying);
        }
        lastSingleClick = null;
        toggleFullscreen(video);
    }, true);

    // KEYBOARD SHORTCUTS
    window.addEventListener('keydown', event => {
        if (!isReelsPage() || isTyping(event)) return;
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.isComposing) return;
        const key = event.key.toLowerCase();
        if (key !== 'f' && key !== 'm') return;
        const video = getCurrentVideo();
        if (!video) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        if (key === 'f') toggleFullscreen(video);
        else toggleMute(video);
    }, true);

    // VOLUME INDICATOR
    function showVolume(video, volume) {
        const text = 'Volume: ' + Math.round(volume * 100) + '%';
        if (fs && document.fullscreenElement === fs.host) {
            showFullscreenIndicator(text);
            updateMuteIcon();
            return;
        }
        if (!document.body || document.fullscreenElement) return;
        if (!volumeOverlay?.isConnected) {
            volumeOverlay = document.createElement('div');
            volumeOverlay.style.cssText = "\n                position: fixed;\n                z-index: 2147483647;\n                padding: 12px 20px;\n                border-radius: 12px;\n                background: rgba(0,0,0,.78);\n                color: white;\n                font: 600 18px system-ui,sans-serif;\n                pointer-events: none;\n                backdrop-filter: blur(12px);\n                box-shadow: 0 4px 20px rgba(0,0,0,.25);\n                transform: translateX(-50%);";
            document.body.appendChild(volumeOverlay);
        }
        const r = video.getBoundingClientRect();
        volumeOverlay.style.left = (r.left + r.width / 2) + 'px';
        volumeOverlay.style.top = Math.max(12, r.top + 24) + 'px';
        volumeOverlay.textContent = text;
        volumeOverlay.style.display = 'block';
        clearTimeout(overlayTimer);
        overlayTimer = setTimeout(() => {
            if (volumeOverlay) volumeOverlay.style.display = 'none';
        }, OVERLAY_DURATION);
    }

    // SCROLL VOLUME CONTROL
    window.addEventListener('wheel', event => {
        if (!isReelsPage() || event.ctrlKey || event.deltaY === 0) return;
        const video = getFullscreenVideo() || getVideoAtPointer(event);
        if (!video) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const now = performance.now();
        if (now - lastVolumeChange < 50) return;
        lastVolumeChange = now;

        const current = getDesiredVolume(video);
        const step = event.deltaY < 0 ? VOLUME_STEP : -VOLUME_STEP;
        const desired = Math.round(Math.max(0, Math.min(1, current + step)) * 100) / 100;
        rememberBeforeMute(video, desired);
        if (fs && fs.video === video) fs.savedVolume = desired;
        restoreVolume(video, desired, [80, 250, 600]);
        showVolume(video, desired);
    }, { capture: true, passive: false });


    // AUTO MAX QUALITY (native player controls only).
    // Facebook does not expose a public quality API for every Reel.
    // Never replace the media source or interfere with adaptive streaming.
    const qualityAttempts = new WeakMap();
    const QUALITY_CONTROL = /^(?:(?:change|select|adjust)\s+)?(?:video\s+|playback\s+)?quality(?:\s*[:\-–]\s*.*)?$|^(?:endre\s+|velg\s+)?(?:video(?:ens)?\s*|avspillings)?kvalitet(?:\s*[:\-–]\s*.*)?$/i;
    const VIDEO_SETTINGS = /^(?:video settings|playback settings|videoinnstillinger|avspillingsinnstillinger)$/i;
    const QUALITY_OPTIONS = 'button,[role="button"],[role="menuitem"],[role="menuitemradio"],[role="option"],[role="radio"]';
    const QUALITY_MENUS = '[role="menu"],[role="listbox"],[role="dialog"],[role="radiogroup"]';
    let qualityBusy = false;
    let qualityInteraction = 0;
    let lastQualityInteraction = -Infinity;

    for (const eventName of ['pointerdown', 'keydown', 'wheel']) {
        window.addEventListener(eventName, event => {
            if (event.isTrusted) {
                qualityInteraction++;
                lastQualityInteraction = performance.now();
            }
        }, { capture: true, passive: true });
    }

    function qualityLabels(element) {
        return [
            element.getAttribute('aria-label'),
            element.getAttribute('title'),
            element.textContent
        ].filter(Boolean).map(text => text.trim().replace(/\s+/g, ' '));
    }

    function qualityRank(label) {
        label = label.trim().replace(/\s+/g, ' ');
        const resolution = label.match(/^(?:quality\s*[:\-]\s*)?(\d{3,4})p(?:\s*(?:60|50|30|25|24)(?:fps)?)?(?:\s*(?:HD|HDR|FHD|UHD))?$/i);
        if (resolution) return Number(resolution[1]);
        const dimensions = label.match(/^(\d{3,4})\s*[x×]\s*(\d{3,4})$/i);
        if (dimensions) return Math.min(Number(dimensions[1]), Number(dimensions[2]));
        if (/^(?:8K)$/i.test(label)) return 4320;
        if (/^(?:4K|UHD|Ultra HD)$/i.test(label)) return 2160;
        if (/^(?:2K|QHD)$/i.test(label)) return 1440;
        if (/^(?:Full HD|FHD)$/i.test(label)) return 1080;
        if (/^(?:HD|High Definition|HD if available|HD hvis tilgjengelig)$/i.test(label)) return 720;
        if (/^(?:SD|Standard Definition)$/i.test(label)) return 480;
        return 0;
    }

    function enabledQualityControl(element) {
        return isVisible(element) &&
            !element.matches(':disabled,[aria-disabled="true"]') &&
            !element.closest('.sfr-fs-ui');
    }

    function highestQualityOption(root) {
        const ranked = [...root.querySelectorAll(QUALITY_OPTIONS)]
            .filter(enabledQualityControl)
            .map(element => ({
                element,
                rank: Math.max(0, ...qualityLabels(element).map(qualityRank))
            }))
            .filter(item => item.rank > 0)
            .sort((a, b) => b.rank - a.rank);
        return ranked[0]?.element || null;
    }

    function findPlayerQualityControl(video) {
        // Search only within the current player's ancestors, not the feed.
        let root = video.parentElement;
        for (let depth = 0; root && root !== document.body && depth < 9; depth++, root = root.parentElement) {
            const videos = [...root.querySelectorAll('video')].filter(v => visibleArea(v) > 10000);
            if (videos.length !== 1 || videos[0] !== video) break;
            const controls = [...root.querySelectorAll(QUALITY_OPTIONS)].filter(enabledQualityControl);
            const explicit = controls.filter(el => qualityLabels(el).some(label => QUALITY_CONTROL.test(label)));
            if (explicit.length === 1) return { button: explicit[0], root, settings: false };
            if (explicit.length > 1) return null;
            const settings = controls.filter(el => qualityLabels(el).some(label => VIDEO_SETTINGS.test(label)));
            if (settings.length === 1) return { button: settings[0], root, settings: true };
            if (settings.length > 1) return null;
        }
        return null;
    }

    const waitForQualityMenu = ms => new Promise(resolve => setTimeout(resolve, ms));

    function visibleQualityMenus() {
        return [...document.querySelectorAll(QUALITY_MENUS)].filter(isVisible);
    }

    function newQualityMenu(before, button, root) {
        const controlledId = button.getAttribute('aria-controls');
        const controlled = controlledId && document.getElementById(controlledId);
        if (controlled && isVisible(controlled)) return controlled;
        const fresh = visibleQualityMenus().filter(el => !before.includes(el));
        // Nested menu containers are common; use the outermost new container.
        const outer = fresh.filter(el => !fresh.some(other => other !== el && other.contains(el)));
        if (outer.length === 1) return outer[0];
        // Some native controls render their menu directly inside the player.
        if (outer.length === 0 && button.getAttribute('aria-expanded') === 'true') return root;
        return null;
    }

    async function checkQuality() {
        if (!AUTO_MAX_QUALITY || qualityBusy || !isReelsPage() ||
            document.hidden || document.fullscreenElement ||
            performance.now() - lastQualityInteraction < 750) return;
        const video = getActiveVideo();
        if (!video || !video.currentSrc) return;
        const key = location.pathname + '|' + video.currentSrc;
        const previous = qualityAttempts.get(video);
        if (previous?.key === key && (previous.done || previous.count >= 8)) return;
        const state = { key, count: previous?.key === key ? previous.count + 1 : 1, done: false };
        qualityAttempts.set(video, state);

        // Do not touch a menu already opened by the user.
        if (visibleQualityMenus().length) return;
        const control = findPlayerQualityControl(video);
        if (!control || control.button.getAttribute('aria-expanded') === 'true') return;

        const interaction = qualityInteraction;
        const valid = () => qualityInteraction === interaction &&
            isReelsPage() && !document.hidden && !document.fullscreenElement &&
            video.isConnected && getActiveVideo() === video &&
            location.pathname + '|' + video.currentSrc === key;

        qualityBusy = true;
        let opened = control.button;
        try {
            let before = visibleQualityMenus();
            opened.click();
            let menu = null;
            for (let i = 0; i < 5 && valid(); i++) {
                await waitForQualityMenu(100);
                if (!valid()) return;
                menu = newQualityMenu(before, opened, control.root);
                if (menu) break;
            }
            if (!menu || !valid()) return;

            let best = highestQualityOption(menu);
            if (!best && control.settings) {
                const quality = [...menu.querySelectorAll(QUALITY_OPTIONS)]
                    .filter(enabledQualityControl)
                    .filter(el => qualityLabels(el).some(label => QUALITY_CONTROL.test(label)));
                if (quality.length !== 1) return;
                before = visibleQualityMenus();
                quality[0].click();
                for (let i = 0; i < 5 && valid(); i++) {
                    await waitForQualityMenu(100);
                    if (!valid()) return;
                    const next = newQualityMenu(before, quality[0], menu);
                    best = highestQualityOption(next || menu);
                    if (best) break;
                }
            }

            if (!best || !valid()) return;
            state.done = true;
            const selected = best.matches('[aria-checked="true"],[aria-selected="true"],[aria-pressed="true"]');
            if (!selected) {
                const volume = getDesiredVolume(video);
                best.click();
                // Keep an existing manual volume if native quality selection resets it.
                if (video.isConnected && location.pathname + '|' + video.currentSrc === key) {
                    restoreVolume(video, volume);
                }
            }
        } catch (error) {
            // Optional feature: native playback must continue even if the UI changes.
            console.debug('Reels auto quality:', error);
        } finally {
            if (valid() && opened.isConnected &&
                opened.getAttribute('aria-expanded') === 'true') {
                opened.click();
            }
            qualityBusy = false;
        }
    }

    setInterval(checkQuality, 1800);
    setInterval(checkAudio, CHECK_INTERVAL);
    checkAudio();
})();
