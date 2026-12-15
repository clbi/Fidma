// Command fidma runs the Fidma server.
//
// The HTTP server, configuration and embedded frontend arrive in F-02; for
// now the binary only reports its version.
package main

import (
	"fmt"
	"io"
	"os"

	"github.com/clbi/fidma/internal/buildinfo"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	cmd := "serve"
	if len(args) > 0 {
		cmd = args[0]
	}
	switch cmd {
	case "version", "-version", "--version":
		fmt.Fprintln(stdout, buildinfo.Get())
		return 0
	case "serve":
		fmt.Fprintln(stderr, "fidma: the server is not built yet (ticket F-02)")
		return 1
	default:
		fmt.Fprintf(stderr, "fidma: unknown command %q\nusage: fidma [serve|version]\n", cmd)
		return 2
	}
}
