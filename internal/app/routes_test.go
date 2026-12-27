package app

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDashboardRouting(t *testing.T) {
	a := &App{}
	dashboard := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	admin := a.routes("test", dashboard)
	public := a.publicBoard(dashboard)
	for _, tc := range []struct {
		server http.Handler
		path   string
		want   int
	}{
		{admin, "/", 204},
		{admin, "/assets/app.js", 204},
		{admin, "/api/snapshot", 401},
		{public, "/", 204},
		{public, "/assets/app.js", 204},
		{public, "/licenses.txt", 204},
		{public, "/api/access", 200},
		{public, "/api/snapshot", 404},
		{public, "/api/connections/g/headers?revision=0", 404},
		{public, "/api/connections/g/extraBody?revision=0", 404},
		{public, "/api/channels/c/url?revision=0", 404},
		{public, "/other.txt", 404},
	} {
		r := httptest.NewRequest(http.MethodGet, tc.path, nil)
		r.Header.Set("X-CandyWatch", "1")
		w := httptest.NewRecorder()
		tc.server.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("GET %s: got %d, want %d", tc.path, w.Code, tc.want)
		}
	}
}
