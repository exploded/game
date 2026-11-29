package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

// APNs sends to iPhones through Apple's HTTP/2 API, signed with a token from
// an APNs auth key (.p8) on Consortium's Apple developer account.
type APNs struct {
	keyID, teamID, topic string
	key                  *ecdsa.PrivateKey
	host                 string
	client               *http.Client

	mu       sync.Mutex
	jwt      string
	jwtMade  time.Time
	nowFunc  func() time.Time
	hostOver string // tests
}

const (
	apnsProduction = "https://api.push.apple.com"
	apnsSandbox    = "https://api.sandbox.push.apple.com"
	// Apple wants the token renewed after 20 to 60 minutes.
	apnsTokenAge = 40 * time.Minute
)

// NewAPNs reads the .p8 key's PEM. topic is the app's bundle ID. sandbox is
// for development builds from Xcode; TestFlight and the App Store use
// production.
func NewAPNs(keyPEM []byte, keyID, teamID, topic string, sandbox bool) (*APNs, error) {
	block, _ := pem.Decode(keyPEM)
	if block == nil {
		return nil, errors.New("apns: key isn't PEM")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("apns: parse key: %w", err)
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("apns: key isn't an EC key")
	}
	if keyID == "" || teamID == "" || topic == "" {
		return nil, errors.New("apns: key ID, team ID and bundle ID are all needed")
	}
	host := apnsProduction
	if sandbox {
		host = apnsSandbox
	}
	return &APNs{
		keyID: keyID, teamID: teamID, topic: topic, key: key, host: host,
		client:  &http.Client{Timeout: 15 * time.Second},
		nowFunc: time.Now,
	}, nil
}

// token is the provider JWT, made again when it's old.
func (a *APNs) token() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.nowFunc()
	if a.jwt != "" && now.Sub(a.jwtMade) < apnsTokenAge {
		return a.jwt, nil
	}
	enc := base64.RawURLEncoding
	header, _ := json.Marshal(map[string]string{"alg": "ES256", "kid": a.keyID})
	claims, _ := json.Marshal(map[string]any{"iss": a.teamID, "iat": now.Unix()})
	signing := enc.EncodeToString(header) + "." + enc.EncodeToString(claims)
	sum := sha256.Sum256([]byte(signing))
	r, s, err := ecdsa.Sign(rand.Reader, a.key, sum[:])
	if err != nil {
		return "", fmt.Errorf("apns: sign: %w", err)
	}
	// JWS wants r and s as two 32-byte numbers, not ASN.1.
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	a.jwt = signing + "." + enc.EncodeToString(sig)
	a.jwtMade = now
	return a.jwt, nil
}

func (a *APNs) forgetToken() {
	a.mu.Lock()
	a.jwt = ""
	a.mu.Unlock()
}

// Send delivers m to one iPhone.
func (a *APNs) Send(ctx context.Context, deviceToken string, m Message) error {
	jwt, err := a.token()
	if err != nil {
		return err
	}
	payload := map[string]any{
		"aps": map[string]any{
			"alert": map[string]string{"title": m.Title, "body": m.Body},
			"sound": "default",
		},
	}
	if m.URL != "" {
		payload["url"] = m.URL
	}
	body, _ := json.Marshal(payload)
	host := a.host
	if a.hostOver != "" {
		host = a.hostOver
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, host+"/3/device/"+deviceToken, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("authorization", "bearer "+jwt)
	req.Header.Set("apns-topic", a.topic)
	req.Header.Set("apns-push-type", "alert")
	req.Header.Set("apns-priority", "10")
	req.Header.Set("content-type", "application/json")
	resp, err := a.client.Do(req)
	if err != nil {
		return fmt.Errorf("apns: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return nil
	}
	var reply struct {
		Reason string `json:"reason"`
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	_ = json.Unmarshal(raw, &reply)
	switch {
	case resp.StatusCode == http.StatusGone,
		reply.Reason == "BadDeviceToken", reply.Reason == "DeviceTokenNotForTopic", reply.Reason == "Unregistered":
		return ErrUnregistered
	case reply.Reason == "ExpiredProviderToken", reply.Reason == "InvalidProviderToken":
		a.forgetToken()
	}
	return fmt.Errorf("apns: %d %s", resp.StatusCode, reply.Reason)
}
