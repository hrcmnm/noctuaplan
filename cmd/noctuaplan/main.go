// Command noctuaplan serves the NoctuaPlan planner.
package main

import (
	"cmp"
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"noctuaplan/internal/sample"
	"noctuaplan/internal/server"
	"noctuaplan/internal/store"
	"noctuaplan/internal/vault"
	"noctuaplan/internal/webui"
)

func env(name, fallback string) string { return cmp.Or(os.Getenv(name), fallback) }

func main() {
	port := env("PORT", "8080")
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		if err := healthcheck(port); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	st, err := store.Open(env("DATA_DIR", "./data"))
	if err != nil {
		log.Fatalf("cannot open data directory (is it writable by this user?): %v", err)
	}
	if os.Getenv("SEED_SAMPLE") == "1" {
		if err := sample.Seed(st); err != nil {
			log.Fatalf("cannot create the sample project: %v", err)
		}
	}
	dataDir := env("DATA_DIR", "./data")
	app := server.New(server.Config{Store: st, Web: webui.Files(), AllowedHosts: allowedHosts(), PluginDir: env("PLUGIN_DIR", "./plugins"), BuiltinPluginDir: env("BUILTIN_PLUGIN_DIR", "./builtin-plugins"), Vault: vault.Open(filepath.Join(dataDir, "vault", "vault.json"))})

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go store.NewWatcher(st).Run(ctx, time.Second, app.Publish)

	addr := net.JoinHostPort(env("LISTEN_ADDR", "127.0.0.1"), port)
	log.Printf("NoctuaPlan listening on %s", addr)
	if err := server.Serve(ctx, addr, app.Handler()); err != nil {
		log.Fatal(err)
	}
}

// allowedHosts defaults to loopback names while the service is only published
// on loopback, and to any name once it has been opened to a network.
func allowedHosts() []string {
	if v := os.Getenv("ALLOWED_HOSTS"); v != "" {
		return strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == ' ' })
	}
	switch env("BIND_ADDRESS", env("LISTEN_ADDR", "127.0.0.1")) {
	case "127.0.0.1", "::1", "localhost":
		return []string{"localhost", "127.0.0.1", "::1"}
	}
	return nil
}

func healthcheck(port string) error {
	client := http.Client{Timeout: 3 * time.Second}
	req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1:"+port+"/healthz", nil)
	if err != nil {
		return err
	}
	// Pass the host check even when ALLOWED_HOSTS only lists public names.
	if hosts := allowedHosts(); len(hosts) > 0 && hosts[0] != "*" {
		req.Host = hosts[0]
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("unhealthy: %s", res.Status)
	}
	return nil
}
