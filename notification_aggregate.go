package main

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/notify"
)

// Only the opening transition has both the exact incident key and its start
// time. Recoveries reuse the key, but clear the incident before enqueueing.
func (a *App) openingAlert(d delivery) (Provider, incident) {
	st := a.states[d.Event.Monitor]
	if st == nil {
		return Provider{}, incident{}
	}
	item, ok := st.Incidents[d.topic]
	if !ok || item.Since != d.Event.At {
		return Provider{}, incident{}
	}
	m := a.cfg.monitor(d.Event.Monitor)
	if !slices.Contains(m.Channels, d.channel) {
		return Provider{}, incident{}
	}
	return a.cfg.provider(a.cfg.connection(m.Connection).Provider), item
}

// The one-second notification tick releases the head after a fixed two-second
// window, even if more alerts arrive. Retries never wait or run before due.
// Nothing is merged on disk: recovery can still cancel individual rows.
func (a *App) deliveryBatch(ch Channel, head delivery, now int64) ([]delivery, notify.Message, error) {
	batch := []delivery{head}
	if !ch.Aggregate {
		return batch, head.Message, nil
	}
	provider, item := a.openingAlert(head)
	if provider.ID == "" {
		return batch, head.Message, nil
	}
	const window = 2
	end := head.Event.At + window
	dueThrough := now
	if head.attempt == 0 {
		if now < end {
			return nil, notify.Message{}, nil
		}
		dueThrough = end // Before the first attempt, due is the original event time.
	}

	rows, err := a.store.Query(`SELECT id,channel,topic,attempt,data FROM outbox
		WHERE channel=? AND topic=? AND attempt=? AND id>? AND due BETWEEN ? AND ? ORDER BY id`,
		ch.ID, head.topic, head.attempt, head.id, head.Event.At, dueThrough)
	if err != nil {
		return nil, notify.Message{}, err
	}
	defer rows.Close()
	line := func(d delivery, alert incident) string {
		return fmt.Sprintf("\n• %s：%s", fieldText(d.Event.Name), fieldText(alert.Reason))
	}
	var body strings.Builder
	fmt.Fprintf(&body, "供应商：%s · %s", fieldText(provider.Name), time.Unix(head.Event.At, 0).Format("2006-01-02 15:04:05 -0700"))
	body.WriteString(line(head, item))
	seen := map[string]bool{head.Event.Monitor: true}
	for rows.Next() {
		var d delivery
		if err := d.scan(rows); err != nil {
			return nil, notify.Message{}, err
		}
		if seen[d.Event.Monitor] || d.Event.At < head.Event.At || d.Event.At > end {
			continue
		}
		p, alert := a.openingAlert(d)
		if p.ID != provider.ID {
			continue
		}
		// Leave overflow in the queue rather than acknowledging truncated alerts.
		entry := line(d, alert)
		if body.Len()+len(entry) > 3500 {
			break
		}
		body.WriteString(entry)
		seen[d.Event.Monitor] = true
		batch = append(batch, d)
	}
	if err := rows.Err(); err != nil {
		return nil, notify.Message{}, err
	}
	if len(batch) == 1 {
		return batch, head.Message, nil
	}
	text := fmt.Sprintf("CandyWatch · %s 🔴 · %d 个监控\n%s", item.Title, len(batch), body.String())
	return batch, notify.Message{Text: text}, nil
}
