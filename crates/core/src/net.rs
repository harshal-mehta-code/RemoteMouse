//! Choosing which of this machine's addresses a phone can actually reach.

use local_ip_address::list_afinet_netifas;
use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Address {
    pub interface: String,
    pub ip: Ipv4Addr,
}

/// The address of the interface that carries the default route.
///
/// "Connecting" a UDP socket sends nothing; it only makes the OS pick a route.
/// This is what tells real Wi-Fi apart from Docker, WSL, and VirtualBox
/// adapters, which also hold private addresses.
fn default_route() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(1, 1, 1, 1), 80)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

/// Every usable IPv4 address, best guess first.
pub fn addresses() -> Vec<Address> {
    let found = list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(interface, ip)| match ip {
            IpAddr::V4(ip) => Some(Address { interface, ip }),
            IpAddr::V6(_) => None,
        })
        .collect();
    rank(found, default_route())
}

fn rank(mut addresses: Vec<Address>, default: Option<Ipv4Addr>) -> Vec<Address> {
    addresses.retain(|a| !a.ip.is_loopback() && !a.ip.is_link_local());
    // Stable, so the OS's own ordering breaks ties. A default route through a
    // VPN has a non-private or point-to-point address, so private wins first.
    addresses.sort_by_key(|a| (!a.ip.is_private(), Some(a.ip) != default));
    addresses.dedup();
    addresses
}

/// The address to advertise: the user's chosen interface if it is up.
pub fn select<'a>(addresses: &'a [Address], interface: Option<&str>) -> Option<&'a Address> {
    interface
        .and_then(|name| addresses.iter().find(|a| a.interface == name))
        .or_else(|| addresses.first())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(interface: &str, ip: [u8; 4]) -> Address {
        Address {
            interface: interface.into(),
            ip: ip.into(),
        }
    }

    #[test]
    fn prefers_the_default_route_over_virtual_adapters() {
        let docker = addr("docker0", [172, 17, 0, 1]);
        let wifi = addr("wlan0", [192, 168, 1, 20]);
        let ranked = rank(
            vec![
                addr("lo", [127, 0, 0, 1]),
                docker.clone(),
                addr("en5", [169, 254, 3, 4]),
                wifi.clone(),
            ],
            Some(wifi.ip),
        );
        assert_eq!(ranked, [wifi, docker]);
    }

    #[test]
    fn honours_the_chosen_interface_only_while_it_exists() {
        let list = [
            addr("wlan0", [192, 168, 1, 20]),
            addr("eth0", [10, 0, 0, 5]),
        ];
        assert_eq!(select(&list, Some("eth0")), Some(&list[1]));
        assert_eq!(select(&list, Some("gone")), Some(&list[0]));
        assert_eq!(select(&list, None), Some(&list[0]));
        assert_eq!(select(&[], Some("eth0")), None);
    }
}
