package main

import (
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestAllowedHosts(t *testing.T) {
	loopback := []string{"localhost", "127.0.0.1", "::1"}
	for _, c := range []struct {
		allowed, bind, listen string
		want                  []string
	}{
		{"", "", "", loopback},
		{"", "127.0.0.1", "0.0.0.0", loopback},
		{"", "0.0.0.0", "", nil},
		{"", "", "0.0.0.0", nil},
		{"a.example, b.example", "0.0.0.0", "", []string{"a.example", "b.example"}},
	} {
		t.Setenv("ALLOWED_HOSTS", c.allowed)
		t.Setenv("BIND_ADDRESS", c.bind)
		t.Setenv("LISTEN_ADDR", c.listen)
		if got := allowedHosts(); !slices.Equal(got, c.want) {
			t.Errorf("%+v: %v", c, got)
		}
	}
}

func TestHealthcheck(t *testing.T) {
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" || r.Host != "public.example" {
			t.Errorf("request = %s %s", r.Host, r.URL.Path)
		}
		w.WriteHeader(status)
	}))
	defer server.Close()
	t.Setenv("ALLOWED_HOSTS", "public.example")
	_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	if err := healthcheck(port); err != nil {
		t.Fatal(err)
	}
	status = http.StatusServiceUnavailable
	if healthcheck(port) == nil {
		t.Error("expected an unhealthy error")
	}
}
