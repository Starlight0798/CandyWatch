package app

import (
	"context"
	"encoding/hex"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// Main runs the command with the dashboard shared by the admin and public servers.
func Main(dashboard http.Handler) {
	addr := flag.String("listen", "127.0.0.1:8080", "HTTP listen address")
	public := flag.String("public-listen", "", "optional independent public board IPv4 listen address")
	path := flag.String("db", "candywatch.db", "SQLite path")
	restore := flag.String("restore", "", "restore offline SQLite backup and exit (stop server first)")
	skipStartup := flag.Bool("skip-startup-notice", false, "suppress startup summaries for this process during maintenance")
	flag.Parse()
	password := os.Getenv("CANDY_PASSWORD")
	key, err := hex.DecodeString(os.Getenv("CANDY_KEY"))
	if len(password) < 12 || err != nil || len(key) != 32 {
		log.Fatal("请设置 CANDY_PASSWORD（至少 12 字节）与 CANDY_KEY（64 位十六进制随机密钥）")
	}
	if *restore != "" {
		if err := restoreStorage(*path, *restore, key); err != nil {
			log.Fatal(err)
		}
		log.Print("已完成离线恢复")
		return
	}
	if *public != "" {
		if err := validateBoardListener(*addr, *public); err != nil {
			log.Fatal(err)
		}
	}
	s, err := open(*path, key)
	if err != nil {
		log.Fatal(err)
	}
	a, err := newApp(s)
	if err != nil {
		log.Fatal(err)
	}
	serve := func(network, address string, handler http.Handler) *http.Server {
		ln, err := net.Listen(network, address)
		if err != nil {
			log.Fatal(err)
		}
		srv := &http.Server{Handler: handler, ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute}
		go func() {
			log.Printf("CandyWatch listening on %s", ln.Addr())
			if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
				log.Fatal(err)
			}
		}()
		return srv
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err = s.recordRelease(buildRevision()); err != nil {
		log.Fatal(err)
	}
	if err = a.startStorage(ctx); err != nil {
		log.Fatal(err)
	}
	a.board.listen = *public != ""
	servers := []*http.Server{serve("tcp", *addr, a.routes(password, dashboard))}
	if *public != "" {
		servers = append(servers, serve("tcp4", *public, a.publicBoard(dashboard)))
	}
	if err := a.notifications(ctx, time.Now(), !*skipStartup); err != nil {
		log.Fatal(err)
	}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			for _, srv := range servers {
				if err = srv.Shutdown(context.Background()); err != nil {
					log.Fatal(err)
				}
			}
			a.Lock()
			a.stopDiagnostics("interrupted")
			a.Unlock()
			a.wg.Wait()
			if err = s.Close(); err != nil {
				log.Fatal(err)
			}
			return
		case now := <-tick.C:
			if err := a.notifications(ctx, now, false); err != nil {
				log.Fatal(err)
			}
			if err = a.dispatch(now.Unix(), ""); err != nil {
				if errors.Is(err, errQuestion) {
					log.Print(err)
					continue
				}
				log.Fatal(err)
			}
		}
	}
}
