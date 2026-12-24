package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"

	"github.com/Starlight0798/CandyWatch/internal/app"
)

//go:embed web/dist
var assets embed.FS

func main() {
	dashboard, err := fs.Sub(assets, "web/dist")
	if err != nil {
		log.Fatal(err)
	}
	app.Main(http.FileServerFS(dashboard))
}
