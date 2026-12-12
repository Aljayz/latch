//go:build cgo && (linux || android)

package tailnet

/*
#include <errno.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

// One wrapper per C call keeps the Go side free of C types it cannot name.

static int latch_getifaddrs(struct ifaddrs **out) {
	if (getifaddrs(out) != 0) {
		return errno;
	}
	return 0;
}

static struct ifaddrs *latch_next(struct ifaddrs *ifa) { return ifa->ifa_next; }

static unsigned int latch_flags(struct ifaddrs *ifa) { return ifa->ifa_flags; }

static int latch_family(struct ifaddrs *ifa) {
	if (ifa == NULL || ifa->ifa_addr == NULL) { return -1; }
	return ifa->ifa_addr->sa_family;
}

static void latch_addr(struct ifaddrs *ifa, unsigned char *out, int *n) {
	*n = 0;
	if (ifa == NULL || ifa->ifa_addr == NULL) { return; }
	if (ifa->ifa_addr->sa_family == AF_INET) {
		struct sockaddr_in *s = (struct sockaddr_in *)ifa->ifa_addr;
		memcpy(out, &s->sin_addr, 4);
		*n = 4;
	} else if (ifa->ifa_addr->sa_family == AF_INET6) {
		struct sockaddr_in6 *s = (struct sockaddr_in6 *)ifa->ifa_addr;
		memcpy(out, &s->sin6_addr, 16);
		*n = 16;
	}
}

static void latch_mask(struct ifaddrs *ifa, unsigned char *out, int *n) {
	*n = 0;
	if (ifa == NULL || ifa->ifa_netmask == NULL) { return; }
	if (ifa->ifa_netmask->sa_family == AF_INET) {
		struct sockaddr_in *s = (struct sockaddr_in *)ifa->ifa_netmask;
		memcpy(out, &s->sin_addr, 4);
		*n = 4;
	} else if (ifa->ifa_netmask->sa_family == AF_INET6) {
		struct sockaddr_in6 *s = (struct sockaddr_in6 *)ifa->ifa_netmask;
		memcpy(out, &s->sin6_addr, 16);
		*n = 16;
	}
}

static unsigned int latch_index(const char *name) { return if_nametoindex(name); }

static int latch_mtu(const char *name) {
	int fd = socket(AF_INET, SOCK_DGRAM, 0);
	if (fd < 0) { return 0; }
	struct ifreq ifr;
	memset(&ifr, 0, sizeof(ifr));
	strncpy(ifr.ifr_name, name, IFNAMSIZ - 1);
	int mtu = 0;
	if (ioctl(fd, SIOCGIFMTU, &ifr) == 0) { mtu = ifr.ifr_mtu; }
	close(fd);
	return mtu;
}
*/
import "C"

import (
	"fmt"
	"net"
	"net/netip"
	"syscall"
	"unsafe"

	"tailscale.com/net/netmon"
)

// getifaddrsInterfaces lists the phone interfaces with libc getifaddrs.
//
// Go's net.Interfaces opens a NETLINK_ROUTE socket. Android denies that to an
// app since API 30 ("netlinkrib: permission denied"), which stops tsnet at
// start. bionic builds getifaddrs on ioctl(SIOCGIFCONF), the same path
// java.net.NetworkInterface uses, so it is allowed.
func getifaddrsInterfaces() ([]netmon.Interface, error) {
	var head *C.struct_ifaddrs
	if code := C.latch_getifaddrs(&head); code != 0 {
		return nil, fmt.Errorf("getifaddrs: %w", syscall.Errno(code))
	}
	defer C.freeifaddrs(head)

	var order []string
	flags := make(map[string]net.Flags)
	addrs := make(map[string][]net.Addr)

	for ifa := head; ifa != nil; ifa = C.latch_next(ifa) {
		name := C.GoString(ifa.ifa_name)
		if name == "" {
			continue
		}
		if _, seen := flags[name]; !seen {
			order = append(order, name)
			flags[name] = goFlags(C.latch_flags(ifa))
		}
		if linkAddr := ifaAddr(ifa); linkAddr != nil {
			addrs[name] = append(addrs[name], linkAddr)
		}
	}

	out := make([]netmon.Interface, 0, len(order))
	for _, name := range order {
		cname := C.CString(name)
		index := int(C.latch_index(cname))
		mtu := int(C.latch_mtu(cname))
		C.free(unsafe.Pointer(cname))

		out = append(out, netmon.Interface{
			Interface: &net.Interface{
				Index: index,
				MTU:   mtu,
				Name:  name,
				Flags: flags[name],
			},
			AltAddrs: addrs[name],
		})
	}
	return out, nil
}

// ifaAddr reads one address and its mask, or returns nil.
func ifaAddr(ifa *C.struct_ifaddrs) net.Addr {
	family := C.latch_family(ifa)
	if family != C.AF_INET && family != C.AF_INET6 {
		return nil
	}

	var raw [16]C.uchar
	var size C.int
	C.latch_addr(ifa, &raw[0], &size)
	if size == 0 {
		return nil
	}
	ip := make(net.IP, int(size))
	for i := 0; i < int(size); i++ {
		ip[i] = byte(raw[i])
	}

	bits := 32
	if size == 16 {
		bits = 128
	}

	var maskRaw [16]C.uchar
	var maskSize C.int
	C.latch_mask(ifa, &maskRaw[0], &maskSize)
	mask := net.CIDRMask(bits, bits)
	if int(maskSize) == int(size) {
		mask = make(net.IPMask, int(maskSize))
		for i := 0; i < int(maskSize); i++ {
			mask[i] = byte(maskRaw[i])
		}
	}

	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return nil
	}
	return &net.IPNet{IP: addr.AsSlice(), Mask: mask}
}

// goFlags turns the C interface flags into the net package flags.
func goFlags(flags C.uint) net.Flags {
	var out net.Flags
	if flags&C.IFF_UP != 0 {
		out |= net.FlagUp
	}
	if flags&C.IFF_RUNNING != 0 {
		out |= net.FlagRunning
	}
	if flags&C.IFF_LOOPBACK != 0 {
		out |= net.FlagLoopback
	}
	if flags&C.IFF_BROADCAST != 0 {
		out |= net.FlagBroadcast
	}
	if flags&C.IFF_POINTOPOINT != 0 {
		out |= net.FlagPointToPoint
	}
	if flags&C.IFF_MULTICAST != 0 {
		out |= net.FlagMulticast
	}
	return out
}
