// native.js: the phone apps' extras (app/, a Capacitor shell that loads this
// site). base.html loads it only on pages from the app (PageData.App).
// Capacitor's bridge is injected by the app itself; there's no
// @capacitor/core here, so plugins are called by name through
// Capacitor.nativePromise and Capacitor.nativeCallback.
(function() {
    "use strict";
    const cap = window.Capacitor;
    if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) {
        // No bridge (an old Android WebView): the lock can't work, so don't
        // leave the page hidden by base.html.
        document.documentElement.classList.remove("app-locked");
        return;
    }

    const call = function(plugin, method, options) {
        return cap.nativePromise(plugin, method, options || {});
    };
    const on = function(plugin, event, fn) {
        cap.nativeCallback(plugin, "addListener", { eventName: event }, fn);
    };
    const session = {
        get: function(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
        set: function(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* private mode */ } },
        del: function(k) { try { sessionStorage.removeItem(k); } catch (e) { /* private mode */ } },
    };
    // Per-phone settings, kept on the phone only.
    const local = {
        get: function(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
        set: function(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    };
    const toast = function(msg, type) {
        if (typeof showToast === "function") showToast(msg, type);
    };

    // ---- Once per app start -------------------------------------------
    // sessionStorage lasts as long as the app's WebView, across page loads.
    const firstPage = !session.get("app-started");
    if (firstPage) {
        session.set("app-started", "1");
        const body = new URLSearchParams({ kind: "app" });
        if (!(navigator.sendBeacon && navigator.sendBeacon("/stats/play", body))) {
            fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function() {});
        }
    }

    // ---- Links that opened the app --------------------------------------
    // Sign-in, invite, game and Learn links (universal links / App Links,
    // appLinkPaths in app.go) start or wake the app with the link's address.
    const openLink = function(url) {
        let u;
        try { u = new URL(url); } catch (e) { return; }
        if (u.origin !== location.origin) return;
        const path = u.pathname + u.search + u.hash;
        if (path !== location.pathname + location.search + location.hash) location.assign(path);
    };
    on("App", "appUrlOpen", function(e) { if (e && e.url) openLink(e.url); });
    if (firstPage) {
        call("App", "getLaunchUrl").then(function(r) { if (r && r.url) openLink(r.url); }).catch(function() {});
    }

    // ---- Android's back button ------------------------------------------
    // Back through the pages, and leave the app (to the home screen) from
    // the first one, as other Android apps do.
    on("App", "backButton", function(e) {
        if (e && e.canGoBack) history.back();
        else call("App", "minimizeApp").catch(function() {});
    });

    // ---- Other sites open over the app -----------------------------------
    // News, YouTube, Moneysmart and the like open in the in-app browser
    // (Safari View Controller / Chrome Custom Tab) with a Done button,
    // rather than leaving the app.
    document.addEventListener("click", function(e) {
        if (e.defaultPrevented || e.button !== 0) return;
        const a = e.target.closest("a[href]");
        if (!a) return;
        let u;
        try { u = new URL(a.href, location.href); } catch (err) { return; }
        if (u.protocol !== "https:" && u.protocol !== "http:") return;
        if (u.origin === location.origin && a.target !== "_blank") return;
        e.preventDefault();
        if (u.origin === location.origin) { location.assign(u.href); return; }
        call("Browser", "open", { url: u.href }).catch(function() { location.assign(u.href); });
    }, true);

    // ---- Share sheet -----------------------------------------------------
    // "Share my result" (data-share): Android's WebView has no
    // navigator.share, so both apps use the phone's own share sheet. This
    // runs before app.js's handler, which it stops.
    document.addEventListener("click", function(e) {
        const btn = e.target.closest("[data-share]");
        if (!btn) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        call("Share", "share", {
            text: btn.getAttribute("data-share"),
            url: btn.getAttribute("data-share-url") || undefined,
        }).catch(function() { /* cancelled */ });
    }, true);

    // ---- Files -----------------------------------------------------------
    // "Add to calendar" and Export My Data are downloads, which a WebView
    // can't save. data-app-file links are fetched (with the session cookie),
    // saved to the app's cache and handed to the share sheet, which offers
    // Calendar for an .ics and Files or Mail for the export. A file made in
    // the page (the Budget Planner's Excel file) comes as a Blob through
    // window.appSaveFile: fetching a blob: URL is blocked by connect-src.
    const toBase64 = function(blob) {
        return new Promise(function(resolve, reject) {
            const r = new FileReader();
            r.onload = function() { resolve(String(r.result).split(",")[1] || ""); };
            r.onerror = reject;
            r.readAsDataURL(blob);
        });
    };
    const fileFailed = function(err) {
        if (err && /cancel/i.test(String(err.message || err))) return;
        toast("Couldn't open that file. Try again.", "error");
    };
    const saveAndShare = function(name, blob) {
        return toBase64(blob)
            .then(function(data) {
                return call("Filesystem", "writeFile", { path: name, data: data, directory: "CACHE" });
            })
            .then(function(w) { return call("Share", "share", { title: name, files: [w.uri] }); });
    };
    window.appSaveFile = function(name, blob) {
        return saveAndShare(name, blob).catch(fileFailed);
    };
    document.addEventListener("click", function(e) {
        const a = e.target.closest("a[data-app-file]");
        if (!a) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const name = a.getAttribute("data-app-file");
        fetch(a.href, { credentials: "same-origin" })
            .then(function(r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
            .then(function(blob) { return saveAndShare(name, blob); })
            .catch(fileFailed);
    }, true);

    // ---- Push notifications ----------------------------------------------
    // The phone's token goes to POST /app/device (handler/push.go), tied to
    // this session. Asked for after a first trade (data-push-ask on the game
    // page, once per install) or from the Settings switch (data-app-push),
    // never at launch. Tapping a notification opens its page.
    const csrf = function() {
        try { return JSON.parse(document.body.getAttribute("hx-headers:inherited") || "{}")["X-CSRF-Token"] || ""; }
        catch (e) { return ""; }
    };
    const postForm = function(path, values) {
        return fetch(path, {
            method: "POST", credentials: "same-origin",
            headers: { "X-CSRF-Token": csrf() },
            body: new URLSearchParams(values),
        }).then(function(r) { if (!r.ok) throw new Error(r.status); });
    };
    const pushReady = cap.isPluginAvailable && cap.isPluginAvailable("PushNotifications") !== false;
    let pushWanted = null; // a promise's resolve, while the switch waits for a token

    on("PushNotifications", "registration", function(t) {
        if (!t || !t.value) return;
        postForm("/app/device", { token: t.value }).then(function() {
            local.set("push-token", t.value);
            if (pushWanted) { pushWanted(true); pushWanted = null; }
        }).catch(function() {
            if (pushWanted) { pushWanted(false); pushWanted = null; }
        });
    });
    on("PushNotifications", "registrationError", function() {
        if (pushWanted) { pushWanted(false); pushWanted = null; }
    });
    on("PushNotifications", "pushNotificationActionPerformed", function(a) {
        const url = a && a.notification && a.notification.data && a.notification.data.url;
        if (typeof url === "string" && url.charAt(0) === "/" && url.charAt(1) !== "/") location.assign(url);
    });

    // askPush asks the phone for permission, then registers. It resolves
    // true once the server has the token.
    const askPush = function() {
        return call("PushNotifications", "requestPermissions").then(function(p) {
            if (!p || p.receive !== "granted") return false;
            return new Promise(function(resolve) {
                pushWanted = resolve;
                call("PushNotifications", "register").catch(function() { resolve(false); });
                setTimeout(function() { if (pushWanted === resolve) { pushWanted = null; resolve(false); } }, 15000);
            });
        });
    };

    if (pushReady && document.body.hasAttribute("data-push-ready")) {
        // A new token after a reinstall or an OS update: register again on
        // each start, unless the player turned notifications off here.
        if (firstPage && local.get("push-off") !== "1") {
            call("PushNotifications", "checkPermissions").then(function(p) {
                if (p && p.receive === "granted") call("PushNotifications", "register").catch(function() {});
            }).catch(function() {});
        }
        if (document.querySelector("[data-push-ask]") && local.get("push-asked") !== "1" && local.get("push-off") !== "1") {
            call("PushNotifications", "checkPermissions").then(function(p) {
                if (!p || (p.receive !== "prompt" && p.receive !== "prompt-with-rationale")) return;
                local.set("push-asked", "1");
                askPush().then(function(ok) {
                    if (ok) toast("Notifications on. Change them any time in Settings.", "success");
                });
            }).catch(function() {});
        }
    }

    const pushSwitch = document.querySelector("[data-app-push]");
    if (pushSwitch) {
        pushSwitch.addEventListener("change", function() {
            pushSwitch.disabled = true;
            const done = function() { pushSwitch.disabled = false; };
            if (pushSwitch.checked) {
                local.set("push-off", null);
                askPush().then(function(ok) {
                    if (ok) { toast("Notifications on for this phone.", "success"); return; }
                    pushSwitch.checked = false;
                    toast("Notifications are off for The Investor Project in your phone's settings. Turn them on there, then try again.", "error");
                }).catch(function() { pushSwitch.checked = false; }).then(done);
            } else {
                local.set("push-off", "1");
                postForm("/app/device/delete", { token: local.get("push-token") || "" }).then(function() {
                    toast("Notifications off for this phone.", "success");
                }).catch(function() {
                    pushSwitch.checked = true;
                    toast("Couldn't turn notifications off. Try again.", "error");
                }).then(done);
            }
        });
    }

    // ---- Face ID / fingerprint lock --------------------------------------
    // Off unless the player turns it on in Settings (data-app-lock). The
    // setting lives on the phone only (Preferences, mirrored into
    // localStorage so base.html can hide the page before it's drawn).
    // The app locks on start and after 5 minutes in the background.
    const LOCK_AFTER = 5 * 60 * 1000;
    let lockOn = local.get("app-lock") === "1";
    let lockShown = false;

    const lockScreen = function() {
        let el = document.getElementById("app-lock");
        if (el) return el;
        el = document.createElement("div");
        el.id = "app-lock";
        el.className = "app-lock";
        el.innerHTML = '<img src="/static/favicon.svg" alt="" width="64" height="64">' +
            "<p>The Investor Project is locked.</p>" +
            '<button type="button" class="btn btn-primary">Unlock</button>';
        el.querySelector("button").addEventListener("click", unlock);
        document.body.appendChild(el);
        return el;
    };
    const authenticate = function(reason) {
        return call("BiometricAuthNative", "internalAuthenticate", {
            reason: reason,
            cancelTitle: "Cancel",
            allowDeviceCredential: true,
            iosFallbackTitle: "Use passcode",
            androidTitle: "The Investor Project",
            androidSubtitle: reason,
            androidConfirmationRequired: false,
        });
    };
    const unlock = function() {
        authenticate("Unlock The Investor Project").then(function() {
            session.set("app-unlocked", "1");
            lockShown = false;
            document.documentElement.classList.remove("app-locked");
            const el = document.getElementById("app-lock");
            if (el) el.remove();
        }).catch(function() { /* stays locked; the button tries again */ });
    };
    const lock = function() {
        if (lockShown) return;
        lockShown = true;
        session.del("app-unlocked");
        document.documentElement.classList.add("app-locked");
        lockScreen();
        unlock();
    };

    call("Preferences", "get", { key: "app-lock" }).then(function(r) {
        lockOn = !!(r && r.value === "1");
        local.set("app-lock", lockOn ? "1" : null);
        if (lockOn && !session.get("app-unlocked")) lock();
        else document.documentElement.classList.remove("app-locked");
        syncLockSwitch();
    }).catch(function() {
        document.documentElement.classList.remove("app-locked");
    });

    on("App", "appStateChange", function(e) {
        if (!e) return;
        if (!e.isActive) { session.set("app-hidden-at", String(Date.now())); return; }
        const hiddenAt = Number(session.get("app-hidden-at") || 0);
        if (lockOn && hiddenAt && Date.now() - hiddenAt > LOCK_AFTER) lock();
    });

    // The Settings switch (rendered only in the app). Turning it on asks for
    // Face ID or a fingerprint first, so nobody locks themselves out.
    const lockSwitch = document.querySelector("[data-app-lock]");
    const syncLockSwitch = function() { if (lockSwitch) lockSwitch.checked = lockOn; };
    if (lockSwitch) {
        call("BiometricAuthNative", "checkBiometry").then(function(b) {
            if (!b || (!b.isAvailable && !b.deviceIsSecure)) {
                lockSwitch.disabled = true;
                const why = document.querySelector("[data-app-lock-why]");
                if (why) why.hidden = false;
            }
        }).catch(function() {});
        lockSwitch.addEventListener("change", function() {
            const want = lockSwitch.checked;
            const save = function() {
                lockOn = want;
                local.set("app-lock", want ? "1" : null);
                if (want) session.set("app-unlocked", "1");
                return call("Preferences", "set", { key: "app-lock", value: want ? "1" : "0" });
            };
            (want ? authenticate("Turn on the lock").then(save) : save()).then(function() {
                toast(want ? "The app will lock when you leave it." : "Lock turned off.", "success");
            }).catch(function() {
                lockSwitch.checked = lockOn;
            });
        });
    }
})();
