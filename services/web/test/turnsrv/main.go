// A local TURN server for the web client's browser walks (ov-1536), a copy of
// the one ov-1535 wrote for the runner's path tests.
//
// Not product code. It stands in for Cloudflare TURN so the runner's relayed
// paths can be shown without a key: UDP, TCP and TLS listeners, each
// optional, all on loopback, with one long-term credential.
//
//	turnsrv -udp 127.0.0.1:0 -tcp 127.0.0.1:0 -tls 127.0.0.1:0 -cert c.pem -key k.pem
//
// It prints one line per listener, `udp 127.0.0.1:NNNN`, then `ready`, and
// serves until stdin closes, so a test that dies takes it with it.
package main

import (
	"bufio"
	"crypto/tls"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"

	"github.com/pion/turn/v4"
)

func main() {
	udpAddr := flag.String("udp", "", "UDP listen address")
	tcpAddr := flag.String("tcp", "", "TCP listen address")
	tlsAddr := flag.String("tls", "", "TLS listen address")
	cert := flag.String("cert", "", "TLS certificate (PEM)")
	key := flag.String("key", "", "TLS key (PEM)")
	user := flag.String("user", "rtc", "username")
	pass := flag.String("pass", "rtc", "password")
	realm := flag.String("realm", "farcooler.test", "realm")
	flag.Parse()

	authKey := turn.GenerateAuthKey(*user, *realm, *pass)
	gen := &turn.RelayAddressGeneratorStatic{RelayAddress: net.ParseIP("127.0.0.1"), Address: "127.0.0.1"}
	cfg := turn.ServerConfig{
		Realm: *realm,
		AuthHandler: func(u, r string, src net.Addr) ([]byte, bool) {
			log.Printf("auth %s from %s", u, src)
			return authKey, u == *user
		},
	}
	out := bufio.NewWriter(os.Stdout)
	if *udpAddr != "" {
		pc, err := net.ListenPacket("udp4", *udpAddr)
		if err != nil {
			log.Fatal(err)
		}
		cfg.PacketConnConfigs = append(cfg.PacketConnConfigs, turn.PacketConnConfig{PacketConn: pc, RelayAddressGenerator: gen})
		fmt.Fprintf(out, "udp %s\n", pc.LocalAddr())
	}
	if *tcpAddr != "" {
		l, err := net.Listen("tcp4", *tcpAddr)
		if err != nil {
			log.Fatal(err)
		}
		cfg.ListenerConfigs = append(cfg.ListenerConfigs, turn.ListenerConfig{Listener: l, RelayAddressGenerator: gen})
		fmt.Fprintf(out, "tcp %s\n", l.Addr())
	}
	if *tlsAddr != "" {
		pair, err := tls.LoadX509KeyPair(*cert, *key)
		if err != nil {
			log.Fatal(err)
		}
		l, err := tls.Listen("tcp4", *tlsAddr, &tls.Config{Certificates: []tls.Certificate{pair}})
		if err != nil {
			log.Fatal(err)
		}
		cfg.ListenerConfigs = append(cfg.ListenerConfigs, turn.ListenerConfig{Listener: l, RelayAddressGenerator: gen})
		fmt.Fprintf(out, "tls %s\n", l.Addr())
	}
	s, err := turn.NewServer(cfg)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Fprintln(out, "ready")
	out.Flush()
	io.Copy(io.Discard, os.Stdin)
	s.Close()
}
