package handler

import (
	"net/http"
	"regexp"

	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/push"
)

// SetPush gives the handlers the phone apps' push service, so Settings can
// offer notifications when it's set up.
func (h *Handler) SetPush(p *push.Service) { h.push = p }

// pushToken is what an APNs device token (hex) or an FCM registration
// token (letters, digits, '-', '_' and ':') looks like.
var pushToken = regexp.MustCompile(`^[A-Za-z0-9:_-]+$`)

// AppDevice registers this phone for push (POST /app/device, from
// native.js once the player allows notifications). The device is tied to
// this session, so signing out stops its notifications.
func (h *Handler) AppDevice(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	platform := appPlatform(r)
	token := r.FormValue("token")
	c, err := r.Cookie("session")
	if platform == "" || len(token) < 32 || len(token) > 4096 || !pushToken.MatchString(token) || err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	if err := h.q.UpsertPushDevice(r.Context(), db.UpsertPushDeviceParams{
		UserID: user.ID, SessionID: auth.SessionKey(c.Value), Platform: platform, Token: token,
	}); err != nil {
		h.serverError(w, "save push device", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// AppDeviceDelete stops push to this phone (POST /app/device/delete, the
// Settings switch turned off).
func (h *Handler) AppDeviceDelete(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if err := h.q.DeletePushDevice(r.Context(), db.DeletePushDeviceParams{
		Token: r.FormValue("token"), UserID: user.ID,
	}); err != nil {
		h.serverError(w, "delete push device", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// pushPref is one row of the Settings push form.
type pushPref struct {
	Key, Label, Description string
	On                      bool
}

// pushSettings is the "This phone" card's notification part, or nil when
// push isn't set up or the page isn't in the app.
func (h *Handler) pushSettings(r *http.Request, userID int64) map[string]any {
	if appPlatform(r) == "" || !h.push.Enabled() {
		return nil
	}
	on := false
	if c, err := r.Cookie("session"); err == nil {
		n, _ := h.q.CountSessionPushDevices(r.Context(), auth.SessionKey(c.Value))
		on = n > 0
	}
	prefs := make([]pushPref, len(push.Categories))
	for i, c := range push.Categories {
		prefs[i] = pushPref{Key: string(c.Key), Label: c.Label, Description: c.Description,
			On: h.push.Wants(r.Context(), userID, c.Key)}
	}
	return map[string]any{"On": on, "Prefs": prefs}
}

// SettingsPush saves which notifications are pushed (POST /settings/push).
func (h *Handler) SettingsPush(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if err := r.ParseForm(); err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	for _, c := range push.Categories {
		on := int64(0)
		if r.Form.Get(string(c.Key)) != "" {
			on = 1
		}
		if err := h.q.SetPushPref(r.Context(), db.SetPushPrefParams{
			UserID: user.ID, Category: string(c.Key), Enabled: on,
		}); err != nil {
			h.serverError(w, "set push pref", err)
			return
		}
	}
	setFlashCookie(w, "Notification settings saved.", "success")
	http.Redirect(w, r, "/settings", http.StatusSeeOther)
}
