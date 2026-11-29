// Package push sends notifications to the phone apps: straight to Apple
// (APNs) for iPhones, and through Firebase Cloud Messaging for Android, the
// only practical push on phones with Google Play. iPhones carry no Firebase
// code. Devices register through handler/push.go; internal/notify decides
// what's pushed.
package push

import (
	"context"
	"errors"
	"log/slog"

	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/mail"
)

// Message is one notification. URL is a path on the site, opened when the
// notification is tapped (native.js).
type Message struct {
	Title, Body, URL string
}

// ErrUnregistered means the token is no longer valid (the app was removed or
// its notifications reset), so the device is dropped.
var ErrUnregistered = errors.New("push token unregistered")

// Sender delivers to one platform.
type Sender interface {
	Send(ctx context.Context, token string, m Message) error
}

// Categories are the kinds of notification a player can turn off for push,
// in Settings order: the email categories, without News, since Apple and
// Google don't allow marketing pushes without a separate opt-in.
var Categories = []mail.CategoryInfo{
	{Key: mail.Trades, Label: "Trades", Description: "Orders filling or expiring, dividends and splits.", Default: true},
	{Key: mail.Games, Label: "Games", Description: "Games starting and ending, results, invite bonuses and achievements.", Default: true},
	{Key: mail.Community, Label: "Community", Description: "Answers to your questions.", Default: true},
	{Key: mail.Live, Label: "Live streams", Description: "When Rob goes live.", Default: true},
}

// Service sends to a player's phones, respecting their push settings.
type Service struct {
	q       *db.Queries
	senders map[string]Sender // by push_devices.platform
}

// New makes a Service. A nil sender leaves that platform off.
func New(q *db.Queries, ios, android Sender) *Service {
	s := &Service{q: q, senders: map[string]Sender{}}
	if ios != nil {
		s.senders["ios"] = ios
	}
	if android != nil {
		s.senders["android"] = android
	}
	return s
}

// Enabled says whether any platform can be sent to.
func (s *Service) Enabled() bool { return s != nil && len(s.senders) > 0 }

// Wants says whether the user has category turned on for push.
func (s *Service) Wants(ctx context.Context, userID int64, cat mail.Category) bool {
	prefs, err := s.q.ListPushPrefs(ctx, userID)
	if err != nil {
		return false
	}
	for _, p := range prefs {
		if p.Category == string(cat) {
			return p.Enabled == 1
		}
	}
	for _, c := range Categories {
		if c.Key == cat {
			return c.Default
		}
	}
	return false
}

// ToUser sends m to every signed-in phone of the user, if they want cat. It
// returns how many phones it reached.
func (s *Service) ToUser(ctx context.Context, userID int64, cat mail.Category, m Message) int {
	if !s.Enabled() || !s.Wants(ctx, userID, cat) {
		return 0
	}
	targets, err := s.q.ListPushTargets(ctx, userID)
	if err != nil {
		slog.Error("list push targets", "user", userID, "error", err)
		return 0
	}
	sent := 0
	for _, t := range targets {
		sender, ok := s.senders[t.Platform]
		if !ok {
			continue
		}
		err := sender.Send(ctx, t.Token, m)
		switch {
		case err == nil:
			sent++
		case errors.Is(err, ErrUnregistered):
			if err := s.q.DeletePushToken(ctx, t.Token); err != nil {
				slog.Error("drop push token", "user", userID, "error", err)
			}
		default:
			slog.Warn("push", "user", userID, "platform", t.Platform, "error", err)
		}
	}
	return sent
}
