package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func fpRun(i int64, input int) Run {
	r := Run{ID: i, At: i, Round: i, Monitor: "m", Model: "test", Protocol: "chat", Stream: true}
	r.Status = "pass"
	r.Input = &input
	r.ReturnedModel = "one"
	r.Text = "private text"
	r.RequestID = "request"
	return r
}

func TestFingerprintComparison(t *testing.T) {
	var rows []Run
	for i, x := range []int{101, 99, 300, 100, 151, 149} {
		r := fpRun(int64(i+1), x)
		r.Output = new(12)
		r.Cached = new(0)
		r.Reasoning = new(0)
		r.TTFTMS = new(int64(200))
		r.TPS = new(5.0)
		if i >= 4 {
			r.Output = new(30)
			r.Reasoning = new(15)
			r.Cached = new(100)
			r.TTFTMS = new(int64(700))
			r.TPS = new(2.0)
			r.Status = "format"
			r.ReturnedModel = "two"
		}
		rows = append(rows, r)
	}
	c := compareFingerprint(rows, fingerprintSettings{4, 2, 1, false})
	if c.Metrics[0].Base != 100.5 || c.Metrics[0].Now != 150.0 || !slices.Equal(c.signals(), []string{"输入升高", "输出升高", "推理升高", "首字延迟升高", "吞吐量降低", "缓存命中率升高", "严格通过率降低", "格式错误率升高", "返回模型变更"}) {
		t.Fatalf("%+v", c)
	}
	rows[4].ReturnedModel = "one"
	rows[4].Cached = nil
	rows[5].Cached = nil
	c = compareFingerprint(rows, fingerprintSettings{4, 2, 1, false})
	if c.Metrics[5].Now != nil || c.Metrics[5].Change != "" || c.Metrics[8].Change != "" {
		t.Fatalf("unknown or tie: %+v", c)
	}
}

func TestFingerprintRouting(t *testing.T) {
	for _, tc := range []struct {
		inputs []int
		multi  bool
	}{
		{[]int{100, 200, 101, 201, 100, 202, 100, 200}, true},
		{[]int{100, 101, 100, 100, 200, 201, 202, 200}, false},
		{[]int{100, 101, 100, 500, 100, 101, 100, 500}, false},
	} {
		tr := fingerprintTracker{settings: fingerprintSettings{4, 2, 3, false}}
		for i, x := range tc.inputs {
			msg := tr.add(fpRun(int64(i), x))
			if strings.Contains(msg, "多路由") != (tc.multi && i == 7) {
				t.Fatalf("%v @%d: %s", tc, i, msg)
			}
		}
		next := fpRun(9, 100)
		next.Stream = false
		tr.add(next)
		if tr.current.Samples != 1 || tr.current.Multi {
			t.Fatal("mixed settings")
		}
	}
}

func TestFingerprintAPIAndDelivery(t *testing.T) {
	store, err := open(":memory:", make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	a, err := newApp(store)
	if err != nil {
		t.Fatal(err)
	}
	m := Monitor{ID: "m", Name: "示例"}
	a.cfg.Monitors = []Monitor{m}
	api := http.NewServeMux()
	a.fingerprintRoutes(api)
	call := func(method, url, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		req.Header.Set("X-CandyWatch", "1")
		w := httptest.NewRecorder()
		api.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	const path = "/api/fingerprint?monitor=m&from=1&to=9"
	const put = "/api/fingerprint/settings"
	var page fingerprintPage
	if err := json.Unmarshal([]byte(call("GET", path, "", 200)), &page); err != nil || page.Settings != (fingerprintSettings{30, 10, 3, false}) {
		t.Fatalf("%v %+v", err, page)
	}
	call("GET", path+"&from=2", "", 400)
	call("PUT", put, `{"history":3,"recent":2,"consecutive":2,"external":null}`, 400)
	call("PUT", put, `{"history":3,"recent":2,"consecutive":2,"external":false}`, 200)
	for i := int64(1); i <= 9; i++ {
		x := 100
		if i >= 4 {
			x = 200
		}
		r := fpRun(i, x)
		if i == 6 {
			call("PUT", put, `{"history":3,"recent":2,"consecutive":2,"external":true}`, 200)
			if err := store.initFingerprint(); err != nil {
				t.Fatal(err)
			}
		}
		err := store.transaction(func(tx *sql.Tx) error {
			question := `{"version":2}`
			if i == 6 { // A legacy run must neither trigger nor advance the change.
				question = `{"version":1}`
			}
			if _, err := tx.Exec(`INSERT INTO rounds(id,question) VALUES(?,?)`, i, question); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT INTO runs(id,round,monitor,at,data) VALUES(?,?,?,?,?)`, i, i, m.ID, i, encoded(r)); err != nil {
				return err
			}
			events, err := a.observeFingerprint(tx, m, r)
			if err != nil {
				return err
			}
			if (len(events) == 1) != (i == 7) || len(events) > 1 || i == 7 && !strings.Contains(events[0].Message, "输入升高") {
				t.Errorf("run %d: %+v", i, events)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	body := call("GET", path, "", 200)
	if err := json.Unmarshal([]byte(body), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Rows) != 7 || page.Rows[0].ID != 8 || page.Rows[0].RequestID != "request" || len(page.Changes) != 1 || page.Changes[0].ID != 7 || strings.Contains(body, "private text") {
		t.Fatal(body)
	}
}
