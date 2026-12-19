package notify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	pollTimeout    = 25 * time.Second
	requestTimeout = 10 * time.Second
	maxBackoff     = time.Minute
	pollBatchSize  = 20 // Keep batches of long messages below the response size limit.
)

type telegramUser struct {
	ID    int64 `json:"id"`
	IsBot bool  `json:"is_bot"`
}

type telegramMessage struct {
	Chat struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	} `json:"chat"`
	From telegramUser `json:"from"`
	Text string       `json:"text"`
}

type telegramUpdate struct {
	ID       int64            `json:"update_id"`
	Message  *telegramMessage `json:"message"`
	Callback *struct {
		ID      string           `json:"id"`
		From    telegramUser     `json:"from"`
		Message *telegramMessage `json:"message"`
		Data    string           `json:"data"`
	} `json:"callback_query"`
}

// TelegramMenu is also the allowlist for read-only bot queries. Scheduled
// messages such as /daily and /startup are deliberately not bot commands.
func TelegramMenu() [][]Button {
	return [][]Button{
		{{Text: "当前状态", Data: "/status"}, {Text: "持续告警", Data: "/alerts"}},
		{{Text: "今日费用", Data: "/cost"}, {Text: "今日报告", Data: "/report"}},
		{{Text: "性价比排行", Data: "/rank"}, {Text: "推荐线路", Data: "/best"}},
		{{Text: "健康概览", Data: "/health"}, {Text: "延迟分析", Data: "/latency"}},
		{{Text: "缓存变化", Data: "/cache"}, {Text: "故障分析", Data: "/incidents"}},
		{{Text: "同组对比", Data: "/compare"}, {Text: "每周报告", Data: "/weekly"}},
		{{Text: "主菜单", Data: "/start"}, {Text: "帮助", Data: "/help"}},
	}
}

func (u telegramUpdate) command(owner int64) string {
	msg := u.Message
	var from telegramUser
	var command string
	if cb := u.Callback; cb != nil {
		if msg != nil || cb.ID == "" || cb.Message == nil {
			return ""
		}
		// The original message was sent by the bot, not the button's user.
		msg, from, command = cb.Message, cb.From, cb.Data
	} else {
		if msg == nil || !strings.HasPrefix(msg.Text, "/") {
			return ""
		}
		from, command = msg.From, msg.Text
	}
	if msg.Chat.Type != "private" || msg.Chat.ID != owner || from.ID != owner || from.IsBot {
		return ""
	}
	for _, row := range TelegramMenu() {
		for _, button := range row {
			name := strings.TrimPrefix(button.Data, "/")
			if command == button.Data || command == name {
				return name
			}
		}
	}
	return ""
}

// Poll blocks until cancellation. Start it once per enabled Telegram token,
// with the owner's positive numeric private chat ID. respond receives the
// command name without a slash, for both messages and inline button presses.
func Poll(ctx context.Context, client *http.Client, ch Channel, respond func(command string) (Message, error), report func(error)) {
	owner, err := strconv.ParseInt(ch.URL, 10, 64)
	if ch.Kind != "telegram" || Validate(ch) != nil || err != nil || owner <= 0 {
		report(errors.New("notify: polling requires a Telegram token and positive private chat ID"))
		return
	}
	if client == nil || respond == nil {
		report(errors.New("notify: polling requires an HTTP client and responder"))
		return
	}

	// Peek at the last queued update without replying, then confirm it by offset.
	var offset int64 = -1
	backoff := time.Second
	for ctx.Err() == nil {
		updates, retryAfter, err := getUpdates(ctx, client, ch, offset)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			report(err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(max(backoff, retryAfter)):
			}
			backoff = min(2*backoff, maxBackoff)
			continue
		}
		backoff = time.Second
		draining := offset == -1
		if draining {
			offset = 0
		}
		for _, u := range updates {
			if ctx.Err() != nil {
				return
			}
			if u.ID < offset {
				continue
			}
			offset = u.ID + 1 // Also consume ignored updates and failed replies.
			if !draining {
				u.reply(ctx, client, ch, owner, respond, report)
			}
		}
	}
}

func (u telegramUpdate) reply(ctx context.Context, client *http.Client, ch Channel, owner int64, respond func(string) (Message, error), report func(error)) {
	command := u.command(owner)
	if command == "" {
		return
	}
	if cb := u.Callback; cb != nil {
		ackCtx, cancel := context.WithTimeout(ctx, requestTimeout)
		err := deliver(ackCtx, client, ch, "answerCallbackQuery", map[string]any{"callback_query_id": cb.ID})
		cancel()
		if err != nil && ctx.Err() == nil {
			report(fmt.Errorf("notify: callback acknowledgement failed: %w", err))
		}
	}
	if ctx.Err() != nil {
		return
	}
	msg, err := respond(command)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		report(errors.New("notify: cannot prepare Telegram reply"))
		return
	}
	sendCtx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	if err := SendMessage(sendCtx, client, ch, msg); err != nil && ctx.Err() == nil {
		report(err)
	}
}

func getUpdates(ctx context.Context, client *http.Client, ch Channel, offset int64) ([]telegramUpdate, time.Duration, error) {
	timeout := pollTimeout
	if offset == -1 {
		timeout = 0
	} else if client.Timeout > 0 {
		timeout = min(timeout, max(time.Second, client.Timeout/2))
	}
	ctx, cancel := context.WithTimeout(ctx, timeout+requestTimeout)
	defer cancel()
	resp, err := post(ctx, client, ch, "getUpdates", map[string]any{
		"offset":          offset,
		"limit":           pollBatchSize,
		"timeout":         int(timeout / time.Second),
		"allowed_updates": []string{"message", "callback_query"},
	})
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	data, err := readResponse(resp.Body)
	if err != nil {
		return nil, 0, err
	}
	var result struct {
		OK         bool             `json:"ok"`
		Updates    []telegramUpdate `json:"result"`
		Parameters struct {
			RetryAfter int32 `json:"retry_after"`
		} `json:"parameters"`
	}
	decodeErr := json.Unmarshal(data, &result)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || !result.OK {
		return nil, time.Duration(result.Parameters.RetryAfter) * time.Second, fmt.Errorf("notify: Telegram getUpdates failed (HTTP %d)", resp.StatusCode)
	}
	if decodeErr != nil || result.Updates == nil {
		return nil, 0, errors.New("notify: invalid Telegram updates")
	}
	for _, u := range result.Updates {
		if u.ID <= 0 {
			return nil, 0, errors.New("notify: invalid Telegram update ID")
		}
	}
	return result.Updates, 0, nil
}
