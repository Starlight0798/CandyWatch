package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/notify"
)

func (ch Channel) validateNotifications(bots map[string]bool) error {
	if ch.Bot {
		id, err := strconv.ParseInt(*ch.URL, 10, 64)
		if ch.Kind != "telegram" || err != nil || id <= 0 || strconv.FormatInt(id, 10) != *ch.URL {
			return errors.New("Bot 查询仅支持 Telegram 个人数字 Chat ID")
		}
		if bots[*ch.Secret] {
			return errors.New("同一个 Telegram Bot 只能启用一个查询渠道")
		}
		bots[*ch.Secret] = true
	}
	if ch.SiteURL != "" {
		u, err := url.Parse(ch.SiteURL)
		if ch.Kind != "telegram" || err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || strings.ContainsAny(ch.SiteURL, "?# ") || (u.Path != "" && u.Path != "/") || len(ch.SiteURL) > 512 {
			return errors.New("Telegram 详情地址须为 HTTP(S) 站点根地址，不含凭据、路径或参数")
		}
	}
	if ch.ReportTime != "" {
		t, err := time.Parse("15:04", ch.ReportTime)
		if err != nil || t.Format("15:04") != ch.ReportTime {
			return errors.New("日报时间须为 HH:MM")
		}
	}
	const yearMinutes = 365 * 24 * 60
	if (ch.RemindAfter == 0) != (ch.RemindEvery == 0) || ch.RemindAfter < 0 || ch.RemindAfter > yearMinutes || ch.RemindEvery < 0 || ch.RemindEvery > yearMinutes {
		return errors.New("提醒时间须同时关闭或均为 1–525600 分钟")
	}
	if ch.LatencyMS < 0 || ch.LatencyMS > 300000 {
		return errors.New("延迟阈值须为 1–300000 毫秒或 0 关闭")
	}
	return nil
}

// A committed result and its outgoing messages must survive a restart together.
type envelope struct {
	Event   Event
	Message notify.Message
}

func enqueue(tx *sql.Tx, ch Channel, topic string, e Event, msg notify.Message) error {
	if ch.SiteURL != "" && e.Monitor != "" {
		base := strings.TrimSuffix(ch.SiteURL, "/") + "/?monitor=" + e.Monitor
		msg.Buttons = [][]notify.Button{{{Text: "查看监控详情", URL: base}, {Text: "查看检测记录", URL: base + "&tab=history"}}}
	}
	if ch.Kind == "telegram" && ch.Bot && e.Monitor != "" {
		msg.Buttons = append(msg.Buttons, []notify.Button{
			{Text: "故障分析", Data: "/incidents"}, {Text: "健康概览", Data: "/health"}, {Text: "主菜单", Data: "/start"},
		})
	}
	_, err := tx.Exec(`INSERT INTO outbox(channel,monitor,topic,due,attempt,data) VALUES(?,?,?,?,0,?)`, ch.ID, e.Monitor, topic, e.At, encoded(envelope{e, msg}))
	return err
}

type delivery struct {
	id             int64
	channel, topic string
	attempt        int
	envelope
}

func (d *delivery) scan(rows *sql.Rows) error {
	var raw []byte
	if err := rows.Scan(&d.id, &d.channel, &d.topic, &d.attempt, &raw); err != nil {
		return err
	}
	return json.Unmarshal(raw, &d.envelope)
}

// Close the cursor before looking up companions: the store uses one connection.
func (a *App) deliveryHeads(now int64) ([]delivery, error) {
	rows, err := a.store.Query(`SELECT id,channel,topic,attempt,data FROM outbox WHERE id IN (SELECT min(id) FROM outbox WHERE due<=? GROUP BY channel)`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var heads []delivery
	for rows.Next() {
		var d delivery
		if err := d.scan(rows); err != nil {
			return nil, err
		}
		if !a.sending[d.channel] {
			heads = append(heads, d)
		}
	}
	return heads, rows.Err()
}

// Call under App.Lock. Never hold it during HTTP I/O. A failed destination
// doesn't block others, or newer alerts while an old one waits for retry.
func (a *App) pump(now int64) error {
	heads, err := a.deliveryHeads(now)
	if err != nil {
		return err
	}
	for _, head := range heads {
		ch := a.cfg.channel(head.channel)
		if ch.ID == "" {
			return fmt.Errorf("投递渠道不存在：%s", head.channel)
		}
		batch, msg, err := a.deliveryBatch(ch, head, now)
		if err != nil {
			return err
		}
		if len(batch) == 0 {
			continue
		}
		a.sending[ch.ID] = true
		a.wg.Go(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			sendErr := notify.SendMessage(ctx, a.client, ch.target(), msg)
			cancel()
			a.Lock()
			defer a.Unlock()
			delete(a.sending, ch.ID)
			if err := a.finishDelivery(batch, ch, time.Now().Unix(), sendErr); err != nil {
				log.Fatal("保存通知投递结果失败：", err)
			}
		})
	}
	return nil
}

func (a *App) finishDelivery(batch []delivery, ch Channel, now int64, sendErr error) error {
	return a.store.transaction(func(tx *sql.Tx) error {
		for _, d := range batch {
			if err := d.record(tx, ch, now, sendErr); err != nil {
				return err
			}
		}
		return nil
	})
}

func (d delivery) record(tx *sql.Tx, ch Channel, now int64, sendErr error) error {
	delays := [...]int64{10, 60, 300}
	id, attempt, e := d.id, d.attempt, d.Event
	e.Channel = ch.Name
	e.At = now
	if sendErr != nil {
		e.Error = sendErr.Error()
	}
	if sendErr != nil && attempt < len(delays) {
		delay := delays[attempt]
		res, err := tx.Exec(`UPDATE outbox SET due=?,attempt=attempt+1 WHERE id=?`, now+delay, id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 1 {
			e.Error += fmt.Sprintf(" · 第 %d 次失败，%d 秒后重试", attempt+1, delay)
		} else {
			e.Error += " · 任务已取消"
		}
	} else {
		if _, err := tx.Exec(`DELETE FROM outbox WHERE id=?`, id); err != nil {
			return err
		}
		if sendErr != nil {
			e.Error += " · 重试已用完"
		}
	}
	_, err := tx.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(e))
	return err
}

// Discard pending private data when its destination or scope is revoked.
func (a *App) reconcileNotifications(tx *sql.Tx, c Config, states map[string]*State) error {
	if err := a.reconcileContext(tx, c); err != nil {
		return err
	}
	for _, old := range a.cfg.Channels {
		ch := c.channel(old.ID)
		changed := ch.ID == "" || old.target() != ch.target() || old.SiteURL != ch.SiteURL
		scopeChanged := false
		for _, m := range a.cfg.Monitors {
			if !slices.Contains(m.Channels, old.ID) {
				continue
			}
			next := c.monitor(m.ID)
			if !slices.Contains(next.Channels, old.ID) || !reflect.DeepEqual(a.cfg.connection(m.Connection).probe(m), c.connection(next.Connection).probe(next)) {
				scopeChanged = true
				if _, err := tx.Exec(`DELETE FROM outbox WHERE channel=? AND monitor=?`, old.ID, m.ID); err != nil {
					return err
				}
			}
		}
		if changed || scopeChanged || old.ReportTime != ch.ReportTime || old.Startup != ch.Startup {
			if _, err := tx.Exec(`DELETE FROM outbox WHERE channel=? AND (monitor='' OR ?)`, old.ID, changed); err != nil {
				return err
			}
		}
		if old.RemindAfter != ch.RemindAfter || old.RemindEvery != ch.RemindEvery {
			if _, err := tx.Exec(`DELETE FROM outbox WHERE channel=? AND topic LIKE 'reminder:%'`, old.ID); err != nil {
				return err
			}
		}
		if ch.ID == "" {
			if _, err := tx.Exec(`DELETE FROM reports WHERE channel=?`, old.ID); err != nil {
				return err
			}
		}
	}
	for _, m := range c.Monitors {
		st := states[m.ID]
		prior := a.cfg.monitor(m.ID)
		// A failed config transaction must not mutate the live incident map.
		copyState := *st
		copyState.Incidents = maps.Clone(st.Incidents)
		prune := func(topic string) error { return clearIncident(tx, m, &copyState, topic) }
		if !reflect.DeepEqual(prior.InputThreshold, m.InputThreshold) {
			if err := prune("input"); err != nil {
				return err
			}
		}
		if !reflect.DeepEqual(prior.PeerRatio, m.PeerRatio) {
			if err := prune("peer"); err != nil {
				return err
			}
		}
		if !reflect.DeepEqual(prior.DriftRatio, m.DriftRatio) {
			copyState.Inputs = nil
			if err := prune("drift"); err != nil {
				return err
			}
		}
		for _, id := range prior.Channels {
			old, ch := a.cfg.channel(id), c.channel(id)
			removed := !slices.Contains(m.Channels, id) || old.target() != ch.target()
			for prefix, disabled := range map[string]bool{
				"auth": !ch.AuthFailed, "slow": ch.LatencyMS != old.LatencyMS, "runs": !ch.RunsExhausted || !reflect.DeepEqual(prior.RunLimit, m.RunLimit),
				"warn监控": !ch.BudgetWarning, "warn供应商": !ch.BudgetWarning, "warn分组": !ch.BudgetWarning,
				"spent监控": !ch.BudgetExhausted, "spent供应商": !ch.BudgetExhausted, "spent分组": !ch.BudgetExhausted,
			} {
				if removed || disabled {
					if err := prune(prefix + ":" + id); err != nil {
						return err
					}
				}
			}
		}
		states[m.ID] = &copyState
	}
	return nil
}

type botSession struct{ cancel context.CancelFunc }

func (a *App) stopChangedBots(c Config) {
	for id, b := range a.bots {
		ch := c.channel(id)
		if !ch.Bot || ch.target() != a.cfg.channel(id).target() {
			b.cancel()
			delete(a.bots, id)
		}
	}
}
func (a *App) startBot(ctx context.Context, ch Channel) {
	if _, ok := a.bots[ch.ID]; ok {
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	a.bots[ch.ID] = botSession{cancel}
	a.wg.Go(func() {
		notify.Poll(ctx, a.client, ch.target(), func(cmd string) (notify.Message, error) {
			a.Lock()
			defer a.Unlock()
			if ctx.Err() != nil {
				return notify.Message{}, ctx.Err()
			}
			return a.summary(a.cfg.channel(ch.ID), "/"+cmd, time.Now())
		}, func(err error) {
			if ctx.Err() != nil {
				return
			}
			e := Event{At: time.Now().Unix(), Channel: ch.Name, Message: "Telegram Bot 查询异常", Error: err.Error()}
			if _, dbErr := a.store.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(e)); dbErr != nil {
				log.Fatal(dbErr)
			}
		})
	})
}

func (a *App) notifications(ctx context.Context, now time.Time, startup bool) error {
	a.Lock()
	defer a.Unlock()
	if len(a.cfg.Channels) == 0 {
		return nil
	}
	if err := a.checkIncidents(now.Unix()); err != nil {
		return err
	}
	day := now.Format(time.DateOnly)
	for _, m := range a.cfg.Monitors {
		cfg := m.ContextNotify
		if cfg == nil || !cfg.Enabled || !cfg.DailySummary || len(m.Channels) == 0 {
			continue
		}
		key := "context:" + m.ID
		if a.reported[key] == day || a.states[m.ID].Running {
			continue
		}
		if err := a.store.transaction(func(tx *sql.Tx) error {
			return a.contextSummary(tx, m, now)
		}); err != nil {
			return err
		}
		a.reported[key] = day
	}
	for _, ch := range a.cfg.Channels {
		if ch.Bot {
			a.startBot(ctx, ch)
		}
		if !slices.ContainsFunc(a.cfg.Monitors, func(m Monitor) bool { return slices.Contains(m.Channels, ch.ID) }) {
			continue
		}
		if startup && ch.Startup {
			if err := a.queueSummary(ch, "/startup", now); err != nil {
				return err
			}
		}
		if ch.ReportTime == "" || now.Format("15:04") < ch.ReportTime || a.reported[ch.ID] == day {
			continue
		}
		var last string
		err := a.store.QueryRow(`SELECT day FROM reports WHERE channel=?`, ch.ID).Scan(&last)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if last != day {
			if err := a.queueSummary(ch, "/daily", now); err != nil {
				return err
			}
		}
		a.reported[ch.ID] = day
	}
	return a.pump(now.Unix())
}

func (a *App) queueSummary(ch Channel, cmd string, now time.Time) error {
	msg, err := a.summary(ch, cmd, now)
	if err != nil {
		return err
	}
	e := Event{At: now.Unix(), Message: msg.Text}
	return a.store.transaction(func(tx *sql.Tx) error {
		if cmd == "/daily" {
			if _, err := tx.Exec(`INSERT OR REPLACE INTO reports VALUES(?,?)`, ch.ID, now.Format(time.DateOnly)); err != nil {
				return err
			}
		}
		return enqueue(tx, ch, cmd, e, msg)
	})
}
