package main

import (
	"net"
	"syscall"
)

// Join on the Wi-Fi address supplied by Android even when another
// network is the system default. The socket may already be a member.
func init() {
	bindWifi = func(conn *net.UDPConn, ip net.IP, receive bool) {
		raw, err := conn.SyscallConn()
		if err != nil {
			return
		}
		raw.Control(func(fd uintptr) {
			iface := [4]byte(ip.To4())
			syscall.SetsockoptInet4Addr(int(fd), syscall.IPPROTO_IP, syscall.IP_MULTICAST_IF, iface)
			if receive {
				membership := syscall.IPMreq{Multiaddr: [4]byte(group.IP.To4()), Interface: iface}
				syscall.SetsockoptIPMreq(int(fd), syscall.IPPROTO_IP, syscall.IP_ADD_MEMBERSHIP, &membership)
			}
		})
	}
}
