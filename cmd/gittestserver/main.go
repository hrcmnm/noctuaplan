// Command gittestserver runs the internal real-git test server used by e2e.
package main

import (
	"log"
	"os"
	"os/signal"
	"syscall"

	"noctuaplan/internal/gittest"
)

func main() {
	root := os.Getenv("GIT_ROOT")
	if root == "" {
		root = "/tmp/noctuaplan-git-repos"
	}
	httpAddr := os.Getenv("GITTEST_HTTP_ADDR")
	if httpAddr == "" {
		httpAddr = ":8081"
	}
	sshAddr := os.Getenv("GITTEST_SSH_ADDR")
	if sshAddr == "" {
		sshAddr = ":2222"
	}
	server, err := gittest.Start(root, httpAddr, sshAddr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("git test server http=%s ssh=%s root=%s", server.HTTPAddr, server.SSHAddr, root)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	server.Close()
}
