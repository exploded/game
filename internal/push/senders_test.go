package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func ecKeyPEM(t *testing.T) (*ecdsa.PrivateKey, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return key, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
}

// The provider token is an ES256 JWT that verifies with the key, sent with
// the right headers and payload; a 410 drops the device.
func TestAPNsSend(t *testing.T) {
	key, keyPEM := ecKeyPEM(t)
	var got struct {
		path, auth, topic, pushType string
		body                        map[string]any
	}
	status, reason := http.StatusOK, ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.path, got.auth = r.URL.Path, r.Header.Get("authorization")
		got.topic, got.pushType = r.Header.Get("apns-topic"), r.Header.Get("apns-push-type")
		_ = json.NewDecoder(r.Body).Decode(&got.body)
		w.WriteHeader(status)
		if reason != "" {
			_, _ = io.WriteString(w, `{"reason":"`+reason+`"}`)
		}
	}))
	defer srv.Close()

	a, err := NewAPNs(keyPEM, "KEY123", "TEAM123", "au.investorproject.app", false)
	if err != nil {
		t.Fatal(err)
	}
	a.hostOver = srv.URL
	if err := a.Send(context.Background(), "abcd", Message{Title: "Order filled", Body: "Bought 10 AAPL", URL: "/games/3"}); err != nil {
		t.Fatal(err)
	}
	if got.path != "/3/device/abcd" || got.topic != "au.investorproject.app" || got.pushType != "alert" {
		t.Errorf("request = %+v", got)
	}
	if got.body["url"] != "/games/3" {
		t.Errorf("payload url = %v", got.body["url"])
	}
	alert := got.body["aps"].(map[string]any)["alert"].(map[string]any)
	if alert["title"] != "Order filled" || alert["body"] != "Bought 10 AAPL" {
		t.Errorf("alert = %v", alert)
	}

	jwt, ok := strings.CutPrefix(got.auth, "bearer ")
	parts := strings.Split(jwt, ".")
	if !ok || len(parts) != 3 {
		t.Fatalf("authorization = %q", got.auth)
	}
	enc := base64.RawURLEncoding
	var header, claims map[string]any
	h, _ := enc.DecodeString(parts[0])
	c, _ := enc.DecodeString(parts[1])
	_ = json.Unmarshal(h, &header)
	_ = json.Unmarshal(c, &claims)
	if header["alg"] != "ES256" || header["kid"] != "KEY123" || claims["iss"] != "TEAM123" {
		t.Errorf("jwt header %v claims %v", header, claims)
	}
	sig, _ := enc.DecodeString(parts[2])
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	r, s := new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])
	if len(sig) != 64 || !ecdsa.Verify(&key.PublicKey, sum[:], r, s) {
		t.Error("jwt signature doesn't verify")
	}

	// The token is reused, then renewed once it's 40 minutes old.
	first := a.jwt
	_ = a.Send(context.Background(), "abcd", Message{Title: "x"})
	if a.jwt != first {
		t.Error("token renewed too soon")
	}
	a.nowFunc = func() time.Time { return time.Now().Add(41 * time.Minute) }
	_ = a.Send(context.Background(), "abcd", Message{Title: "x"})
	if a.jwt == first {
		t.Error("token not renewed after 41 minutes")
	}

	status, reason = http.StatusGone, "Unregistered"
	if err := a.Send(context.Background(), "abcd", Message{Title: "x"}); !errors.Is(err, ErrUnregistered) {
		t.Errorf("410: %v, want ErrUnregistered", err)
	}
	status, reason = http.StatusBadRequest, "BadDeviceToken"
	if err := a.Send(context.Background(), "abcd", Message{Title: "x"}); !errors.Is(err, ErrUnregistered) {
		t.Errorf("BadDeviceToken: %v, want ErrUnregistered", err)
	}
	status, reason = http.StatusTooManyRequests, "TooManyRequests"
	if err := a.Send(context.Background(), "abcd", Message{Title: "x"}); err == nil || errors.Is(err, ErrUnregistered) {
		t.Errorf("429: %v, want a plain error", err)
	}
}

func TestNewAPNsRefusesBadKeys(t *testing.T) {
	_, keyPEM := ecKeyPEM(t)
	if _, err := NewAPNs([]byte("not a key"), "K", "T", "b", false); err == nil {
		t.Error("accepted a non-PEM key")
	}
	if _, err := NewAPNs(keyPEM, "", "T", "b", false); err == nil {
		t.Error("accepted a missing key ID")
	}
}

// FCM swaps a signed JWT for an access token, sends with it, and treats
// UNREGISTERED as a dead token.
func TestFCMSend(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	tokens := 0
	var sent map[string]any
	sendStatus, sendBody := http.StatusOK, `{"name":"projects/p/messages/1"}`
	mux := http.NewServeMux()
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		tokens++
		if r.FormValue("grant_type") != "urn:ietf:params:oauth:grant-type:jwt-bearer" || r.FormValue("assertion") == "" {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		_, _ = io.WriteString(w, `{"access_token":"ya29.test","expires_in":3600}`)
	})
	mux.HandleFunc("/send", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ya29.test" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&sent)
		w.WriteHeader(sendStatus)
		_, _ = io.WriteString(w, sendBody)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	sa, _ := json.Marshal(map[string]string{
		"project_id": "investor-project", "client_email": "push@investor-project.iam.gserviceaccount.com",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
		"token_uri":   srv.URL + "/token",
	})
	f, err := NewFCM(sa)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(f.sendURL, "/v1/projects/investor-project/messages:send") {
		t.Errorf("send URL = %s", f.sendURL)
	}
	f.sendURL = srv.URL + "/send"
	ctx := context.Background()
	if err := f.Send(ctx, "tok1", Message{Title: "Rob is live now", Body: "Q&A on TikTok.", URL: "/learn/live"}); err != nil {
		t.Fatal(err)
	}
	msg := sent["message"].(map[string]any)
	if msg["token"] != "tok1" || msg["data"].(map[string]any)["url"] != "/learn/live" ||
		msg["notification"].(map[string]any)["title"] != "Rob is live now" {
		t.Errorf("message = %v", msg)
	}
	_ = f.Send(ctx, "tok1", Message{Title: "again"})
	if tokens != 1 {
		t.Errorf("%d token exchanges, want 1 (cached)", tokens)
	}

	sendStatus, sendBody = http.StatusNotFound, `{"error":{"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}`
	if err := f.Send(ctx, "tok1", Message{Title: "x"}); !errors.Is(err, ErrUnregistered) {
		t.Errorf("UNREGISTERED: %v, want ErrUnregistered", err)
	}
	sendStatus, sendBody = http.StatusServiceUnavailable, `{"error":{"status":"UNAVAILABLE"}}`
	if err := f.Send(ctx, "tok1", Message{Title: "x"}); err == nil || errors.Is(err, ErrUnregistered) {
		t.Errorf("503: %v, want a plain error", err)
	}
}
