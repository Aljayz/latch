//go:build cgo && (linux || android)

package tailnet

import "testing"

// This test runs on the build machine with the same libc call the phone uses,
// so a broken C helper shows up before an AAR build.
func TestGetifaddrsInterfacesReadsLoopback(t *testing.T) {
	list, err := getifaddrsInterfaces()
	if err != nil {
		t.Fatalf("getifaddrsInterfaces: %v", err)
	}
	if len(list) == 0 {
		t.Fatal("no interfaces found")
	}

	var loopback bool
	for _, iface := range list {
		if iface.Interface == nil {
			t.Fatal("an entry has no net.Interface")
		}
		if iface.Interface.Name == "" || iface.Interface.MTU <= 0 || iface.Interface.Index <= 0 {
			t.Fatalf("entry is incomplete: %+v", iface.Interface)
		}
		if iface.Interface.Flags&1 == 0 && iface.Interface.Flags&2 == 0 {
			// FlagUp or FlagRunning should be set on a live interface.
			t.Fatalf("%s has no up or running flag", iface.Interface.Name)
		}
		if iface.Interface.Name == "lo" {
			loopback = true
			if len(iface.AltAddrs) == 0 {
				t.Fatal("loopback has no address")
			}
		}
	}
	if !loopback {
		t.Fatal("loopback is missing")
	}
}
