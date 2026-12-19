// Package notify sends text notifications to HTTP-based channels.
package notify

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Channel identifies a destination. For Telegram, URL is the chat ID and
// Secret is the bot token. Only DingTalk accepts an optional signing secret.
type Channel struct {
	Kind, URL, Secret string
}

var (
	chatID   = regexp.MustCompile(`^(-?[0-9]+|@[A-Za-z0-9_]+)$`)
	botToken = regexp.MustCompile(`^[A-Za-z0-9_:-]+$`)
)

// Validate checks the channel configuration without contacting the provider.
func Validate(ch Channel) error {
	switch ch.Kind {
	case "telegram":
		if !chatID.MatchString(ch.URL) || !botToken.MatchString(ch.Secret) {
			return errors.New("notify: invalid Telegram chat ID or bot token")
		}
		return nil
	case "bark", "webhook":
		if ch.Secret != "" {
			return errors.New("notify: channel does not accept a secret")
		}
	case "dingtalk":
		if strings.TrimSpace(ch.Secret) != ch.Secret {
			return errors.New("notify: invalid DingTalk signing key")
		}
	default:
		return errors.New("notify: unsupported channel kind")
	}

	u, err := url.Parse(ch.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || u.Fragment != "" || strings.IndexFunc(ch.URL, unicode.IsSpace) >= 0 {
		return errors.New("notify: invalid channel URL")
	}
	if _, err := url.ParseQuery(u.RawQuery); err != nil {
		return errors.New("notify: invalid channel query")
	}
	if ch.Kind == "bark" && strings.Trim(u.Path, "/ ") == "" {
		return errors.New("notify: missing Bark device key")
	}
	return nil
}

// Message uses plain Text on all channels except Telegram, which prefers HTML when set.
type Message struct {
	Text, HTML string
	Buttons    [][]Button
}

// Button is a Telegram inline button with exactly one of URL or Data.
type Button struct {
	Text string `json:"text"`
	URL  string `json:"url,omitempty"`
	Data string `json:"callback_data,omitempty"`
}

// Send posts one plain text message and checks the provider's acknowledgement.
func Send(ctx context.Context, client *http.Client, ch Channel, text string) error {
	return SendMessage(ctx, client, ch, Message{Text: text})
}

// SendMessage posts one message without retrying.
func SendMessage(ctx context.Context, client *http.Client, ch Channel, msg Message) error {
	if err := Validate(ch); err != nil {
		return err
	}
	if client == nil {
		return errors.New("notify: missing HTTP client")
	}
	text := msg.Text
	if ch.Kind == "telegram" && msg.HTML != "" {
		text = msg.HTML
	}
	if text == "" || !utf8.ValidString(text) {
		return errors.New("notify: invalid message text")
	}

	payload := map[string]any{"text": text}
	switch ch.Kind {
	case "dingtalk":
		payload["msgtype"] = "text"
		payload["text"] = map[string]string{"content": text}
	case "bark":
		payload = map[string]any{"body": text}
	case "telegram":
		payload["chat_id"] = ch.URL
		if msg.HTML != "" {
			payload["parse_mode"] = "HTML"
		}
		if len(msg.Buttons) > 0 {
			if err := validateButtons(msg.Buttons); err != nil {
				return err
			}
			payload["reply_markup"] = map[string]any{"inline_keyboard": msg.Buttons}
		}
	}
	return deliver(ctx, client, ch, "sendMessage", payload)
}

func validateButtons(rows [][]Button) error {
	const maxCallbackBytes = 64
	for _, row := range rows {
		if len(row) == 0 {
			return errors.New("notify: empty Telegram button row")
		}
		for _, b := range row {
			if b.Text == "" || !utf8.ValidString(b.Text) || (b.URL == "") == (b.Data == "") ||
				!utf8.ValidString(b.Data) || len(b.Data) > maxCallbackBytes {
				return errors.New("notify: invalid Telegram button")
			}
			if b.URL != "" {
				u, err := url.Parse(b.URL)
				if err != nil || !utf8.ValidString(b.URL) || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "tg") {
					return errors.New("notify: invalid Telegram button URL")
				}
			}
		}
	}
	return nil
}

func post(ctx context.Context, client *http.Client, ch Channel, method string, payload map[string]any) (*http.Response, error) {
	endpoint := ch.URL
	if ch.Kind == "telegram" {
		endpoint = "https://api.telegram.org/bot" + ch.Secret + "/" + method
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("notify: cannot encode message")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("notify: cannot create request")
	}
	req.Header.Set("Content-Type", "application/json")
	if ch.Kind == "dingtalk" && ch.Secret != "" {
		signDingTalk(req.URL, ch.Secret)
	}

	// A redirect can replay the message or turn the POST into a successful GET.
	c := *client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := c.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		// Transport errors can contain the full URL, including credentials.
		return nil, errors.New("notify: request failed")
	}
	return resp, nil
}

func deliver(ctx context.Context, client *http.Client, ch Channel, method string, payload map[string]any) error {
	resp, err := post(ctx, client, ch, method, payload)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("notify: HTTP status %d", resp.StatusCode)
	}
	if ch.Kind == "webhook" {
		return nil
	}
	return checkDelivery(ch.Kind, resp.Body)
}

func signDingTalk(u *url.URL, secret string) {
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + "\n" + secret))
	q := u.Query()
	q.Set("timestamp", ts)
	q.Set("sign", base64.StdEncoding.EncodeToString(mac.Sum(nil)))
	u.RawQuery = q.Encode()
}

func readResponse(body io.Reader) ([]byte, error) {
	const maxResponse = 1 << 20
	data, err := io.ReadAll(io.LimitReader(body, maxResponse+1))
	if err != nil || len(data) > maxResponse {
		return nil, errors.New("notify: cannot read provider response")
	}
	return data, nil
}

func checkDelivery(kind string, body io.Reader) error {
	data, err := readResponse(body)
	if err != nil {
		return err
	}
	var result struct {
		ErrCode *int `json:"errcode"` // Missing or null must not count as zero.
		Code    int  `json:"code"`
		OK      bool `json:"ok"`
	}
	if json.Unmarshal(data, &result) != nil {
		return errors.New("notify: invalid provider response")
	}
	switch kind {
	case "dingtalk":
		if result.ErrCode != nil && *result.ErrCode == 0 {
			return nil
		}
	case "bark":
		if result.Code == http.StatusOK {
			return nil
		}
	case "telegram":
		if result.OK {
			return nil
		}
	}
	return errors.New("notify: delivery not acknowledged")
}
