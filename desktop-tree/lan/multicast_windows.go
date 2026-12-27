package main

import (
	"net"
	"syscall"
)

// On Windows IP_MULTICAST_LOOP controls reception, including packets
// from other R-file instances on this host.
func init() {
	enableLoopback = func(conn *net.UDPConn) {
		raw, err := conn.SyscallConn()
		if err == nil {
			raw.Control(func(fd uintptr) {
				syscall.SetsockoptInt(syscall.Handle(fd), syscall.IPPROTO_IP, syscall.IP_MULTICAST_LOOP, 1)
			})
		}
	}
}
