//go:build android && cgo

package tailnet

import "tailscale.com/net/netmon"

// Android denies NETLINK_ROUTE to an app, so tsnet gets its interface list
// from libc instead. Registering this before Start keeps netmon working.
func init() {
	netmon.RegisterInterfaceGetter(getifaddrsInterfaces)
}
