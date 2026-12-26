// Package webui embeds the built frontend. The Containerfile replaces the
// placeholder in dist/ with the Vite build before compiling.
package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var files embed.FS

// Files returns the frontend rooted at its index.html.
func Files() fs.FS {
	sub, err := fs.Sub(files, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
